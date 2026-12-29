package com.taskforce.tf_api.modules.transfer.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.when;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.enums.WorkspaceRole;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.model.WorkspaceMember;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.security.DelegatedAgent;
import com.taskforce.tf_api.core.service.AuditService;
import com.taskforce.tf_api.core.service.ProjectService;
import com.taskforce.tf_api.core.service.ProjectVisibilityGuard;
import com.taskforce.tf_api.modules.ged.service.ObjectStorage;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Tests d'intégration — {@link ProjectBundleService} sur un vrai Postgres : un projet complet est exporté puis recréé
 * dans un autre espace, table par table, avec ses dates, ses liens et ses pièces jointes. Stockage en mémoire.
 */
@DisplayName("ProjectBundleService (intégration Postgres)")
@Import({ProjectBundleService.class, ServerImportedPeople.class, ProjectVisibilityGuard.class, AuditService.class,
    ProjectBundleServiceIntegrationTest.Cfg.class})
class ProjectBundleServiceIntegrationTest extends AbstractIntegrationTest {

    @TestConfiguration
    static class Cfg {
        @Bean ObjectMapper objectMapper() {
            return new ObjectMapper();
        }
    }

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final byte[] PDF = "%PDF-1.7 spec".getBytes(StandardCharsets.UTF_8);

    @Autowired private ProjectBundleService service;
    @Autowired private NamedParameterJdbcTemplate jdbc;
    @Autowired private UserRepository userRepository;
    @Autowired private WorkspaceRepository workspaceRepository;
    @Autowired private WorkspaceMemberRepository workspaceMemberRepository;

    @MockitoBean private ProjectService projectService;
    @MockitoBean private ObjectStorage objectStorage;

    @TempDir private Path tmp;

    private final Map<String, byte[]> stored = new HashMap<>();
    private User owner;
    private User mate;
    private Workspace source;
    private Workspace target;
    private long projectId;
    private long parentIssue;
    private long childIssue;

    @BeforeEach
    void seed() {
        doAnswer(invocation -> {
            stored.put(invocation.getArgument(0), ((InputStream) invocation.getArgument(1)).readAllBytes());
            return null;
        }).when(objectStorage).upload(anyString(), any(), anyLong(), anyString());
        when(objectStorage.getObjectStream(anyString())).thenAnswer(invocation -> {
            byte[] content = stored.get(invocation.<String>getArgument(0));
            if (content == null) {
                throw new IllegalStateException("missing object");
            }
            return new ByteArrayInputStream(content);
        });
        // Comme ProjectService : un identifiant déjà pris dans l'espace est suffixé (APO → APO2).
        when(projectService.uniqueIdentifier(anyLong(), anyString())).thenAnswer(invocation -> {
            Long workspaceId = invocation.getArgument(0);
            String base = invocation.getArgument(1);
            Long taken = jdbc.queryForObject("SELECT count(*) FROM projects WHERE workspace_id = :w AND identifier = :i",
                Map.of("w", workspaceId, "i", base), Long.class);
            return taken != null && taken > 0 ? base + "2" : base;
        });

        owner = userRepository.save(User.builder().keycloakId("kc-owner").email("owner@bundle.dev").displayName("Owner")
            .isActive(true).build());
        mate = userRepository.save(User.builder().keycloakId("kc-mate").email("mate@bundle.dev").displayName("Mate")
            .isActive(true).build());
        source = workspace("bundle-source", owner, mate);
        target = workspace("bundle-target", owner);

        projectId = id("INSERT INTO projects (workspace_id, name, identifier, created_by, is_public, created_at, updated_at) "
            + "VALUES (:ws, 'Apollo', 'APO', :owner, true, '2026-01-02T03:04:05', '2026-01-03T03:04:05')",
            Map.of("ws", source.getId(), "owner", owner.getId()));
        long todo = id("INSERT INTO issue_statuses (project_id, name, category, position, is_default) "
            + "VALUES (:p, 'Todo', 'UNSTARTED', 0, true)", Map.of("p", projectId));
        long done = id("INSERT INTO issue_statuses (project_id, name, category, position) VALUES (:p, 'Done', 'COMPLETED', 1)",
            Map.of("p", projectId));
        long bug = id("INSERT INTO issue_types (project_id, name, is_default) VALUES (:p, 'Bug', true)", Map.of("p", projectId));
        long label = id("INSERT INTO project_labels (project_id, name) VALUES (:p, 'Backend')", Map.of("p", projectId));
        long cycle = id("INSERT INTO cycles (project_id, name, status, created_by) VALUES (:p, 'Sprint 1', 'ACTIVE', :u)",
            Map.of("p", projectId, "u", mate.getId()));
        id("INSERT INTO pages (project_id, title, content, created_by) VALUES (:p, 'Spec', '# Spec', :u)",
            Map.of("p", projectId, "u", owner.getId()));
        jdbc.update("INSERT INTO project_objectives (project_id, goal, target_date, criteria, updated_by, updated_at) "
            + "VALUES (:p, 'Ship the module', '2026-12-19', CAST(:c AS jsonb), :u, '2026-01-04T05:06:07')",
            Map.of("p", projectId, "c", "[\"Docs read\", \"Tests green\"]", "u", owner.getId()));

        parentIssue = issue(1, "Parent", todo, bug, null, "2025-12-01T10:00:00", null);
        childIssue = issue(2, "Child", done, null, parentIssue, "2025-12-02T10:00:00", null);
        long archived = issue(7, "Archived", done, null, null, "2025-12-03T10:00:00", "2026-01-01T00:00:00");

        jdbc.update("INSERT INTO issue_label_assignments (issue_id, label_id) VALUES (:i, :l)",
            Map.of("i", parentIssue, "l", label));
        id("INSERT INTO issue_comments (issue_id, author_id, content, created_at) "
            + "VALUES (:i, :u, 'Looks good', '2025-12-05T09:00:00')", Map.of("i", parentIssue, "u", mate.getId()));
        id("INSERT INTO issue_activity (issue_id, actor_id, action, new_value) VALUES (:i, :u, 'CREATED', 'Parent')",
            Map.of("i", parentIssue, "u", owner.getId()));
        id("INSERT INTO issue_checklist_items (issue_id, content, is_done) VALUES (:i, 'Write tests', true)",
            Map.of("i", parentIssue));
        id("INSERT INTO issue_worklogs (issue_id, user_id, minutes, logged_at) VALUES (:i, :u, 90, '2025-12-06')",
            Map.of("i", parentIssue, "u", mate.getId()));
        id("INSERT INTO issue_relations (source_id, target_id, relation_type, created_by) VALUES (:s, :t, 'BLOCKS', :u)",
            Map.of("s", parentIssue, "t", archived, "u", owner.getId()));
        id("INSERT INTO cycle_issues (cycle_id, issue_id, added_by) VALUES (:c, :i, :u)",
            Map.of("c", cycle, "i", childIssue, "u", owner.getId()));
        id("INSERT INTO issue_github_links (issue_id, link_type, repo_full_name, pr_number, status) "
            + "VALUES (:i, 'PR', 'acme/apollo', 12, 'MERGED')", Map.of("i", parentIssue));
        String key = "issues/" + parentIssue + "/spec.pdf";
        stored.put(key, PDF);
        id("INSERT INTO attachments (issue_id, uploaded_by, original_name, stored_key, content_type, file_size) "
            + "VALUES (:i, :u, 'spec.pdf', :k, 'application/pdf', :s)",
            Map.of("i", parentIssue, "u", owner.getId(), "k", key, "s", PDF.length));
    }

    private Workspace workspace(String slug, User... members) {
        Workspace workspace = workspaceRepository.save(Workspace.builder().name(slug).slug(slug).owner(owner).build());
        for (User member : members) {
            workspaceMemberRepository.save(WorkspaceMember.builder().workspace(workspace).user(member)
                .role(member == owner ? WorkspaceRole.OWNER : WorkspaceRole.MEMBER).build());
        }
        return workspace;
    }

    private long id(String sql, Map<String, ?> params) {
        return jdbc.queryForObject(sql + " RETURNING id", params, Long.class);
    }

    private long issue(int number, String title, long status, Long type, Long parent, String createdAt, String archivedAt) {
        Map<String, Object> params = new HashMap<>();
        params.put("p", projectId);
        params.put("n", number);
        params.put("t", title);
        params.put("s", status);
        params.put("type", type);
        params.put("parent", parent);
        params.put("owner", owner.getId());
        params.put("mate", mate.getId());
        params.put("created", createdAt);
        params.put("archived", archivedAt);
        return id("INSERT INTO issues (project_id, sequence_number, title, status_id, type_id, parent_id, reporter_id, "
            + "assignee_id, priority, created_at, updated_at, archived_at) VALUES (:p, :n, :t, :s, :type, :parent, :owner, "
            + ":mate, 'HIGH', CAST(:created AS timestamp), CAST(:created AS timestamp), CAST(:archived AS timestamp))", params);
    }

    /** Fichier du projet, écrit comme le contrôleur l'écrit. */
    private Path exported() throws IOException {
        ProjectBundleService.Export export = service.export("bundle-source", projectId, owner.getId());
        Path file = tmp.resolve(export.fileName());
        try (var out = Files.newOutputStream(file)) {
            service.write(export, out);
        }
        return file;
    }

    private static Map<String, byte[]> entries(Path zip) throws IOException {
        Map<String, byte[]> entries = new HashMap<>();
        try (ZipInputStream in = new ZipInputStream(Files.newInputStream(zip))) {
            for (ZipEntry entry = in.getNextEntry(); entry != null; entry = in.getNextEntry()) {
                entries.put(entry.getName(), in.readAllBytes());
            }
        }
        return entries;
    }

    private Path zip(String manifest, Map<String, byte[]> files) throws IOException {
        Path file = Files.createTempFile(tmp, "bundle-", ".zip");
        try (ZipOutputStream out = new ZipOutputStream(Files.newOutputStream(file))) {
            if (manifest != null) {
                out.putNextEntry(new ZipEntry("project.json"));
                out.write(manifest.getBytes(StandardCharsets.UTF_8));
                out.closeEntry();
            }
            for (Map.Entry<String, byte[]> entry : files.entrySet()) {
                out.putNextEntry(new ZipEntry(entry.getKey()));
                out.write(entry.getValue());
                out.closeEntry();
            }
        }
        return file;
    }

    private long count(String sql, long project) {
        return jdbc.queryForObject(sql, Map.of("p", project), Long.class);
    }

    @Test
    @DisplayName("export : tout le projet, sous-tickets et archivés compris, les personnes citées, et chaque pièce jointe")
    void exports_the_whole_project() throws IOException {
        Path file = exported();

        assertThat(file.getFileName().toString()).matches("APO-\\d{4}-\\d{2}-\\d{2}\\.taskforce\\.zip");
        Map<String, byte[]> entries = entries(file);
        JsonNode manifest = JSON.readTree(entries.get("project.json"));
        assertThat(manifest.path("format").asText()).isEqualTo("taskforce-project");
        assertThat(manifest.path("version").asInt()).isEqualTo(1);
        assertThat(manifest.path("tables").path("issues")).hasSize(3);
        assertThat(manifest.path("tables").path("issue_statuses")).hasSize(2);
        assertThat(manifest.path("tables").path("project_objectives")).hasSize(1);
        assertThat(manifest.path("people").findValuesAsText("email"))
            .containsExactlyInAnyOrder("owner@bundle.dev", "mate@bundle.dev");
        long attachmentId = manifest.path("tables").path("attachments").get(0).path("id").asLong();
        assertThat(entries.get("files/" + attachmentId)).isEqualTo(PDF);
    }

    @Test
    @DisplayName("export : un projet privé reste invisible à qui n'en est pas membre")
    void a_private_project_is_not_exported_to_a_stranger() {
        jdbc.update("UPDATE projects SET is_public = false WHERE id = :p", Map.of("p", projectId));

        assertThatThrownBy(() -> service.export("bundle-source", projectId, mate.getId()))
            .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("import : le projet est recréé avec ses dates, ses numéros, ses liens et ses pièces jointes")
    void imports_the_project_in_another_workspace() throws IOException {
        Path file = exported();

        long imported = service.importBundle("bundle-target", owner.getId(), file, BundleSource.SOMEONE_ELSE);

        assertThat(imported).isNotEqualTo(projectId);
        Map<String, Object> project = jdbc.queryForMap("SELECT workspace_id, name, identifier, created_at::text AS created "
            + "FROM projects WHERE id = :p", Map.of("p", imported));
        assertThat(project).containsEntry("workspace_id", target.getId()).containsEntry("name", "Apollo")
            .containsEntry("identifier", "APO").containsEntry("created", "2026-01-02 03:04:05");
        assertThat(jdbc.queryForList("SELECT sequence_number FROM issues WHERE project_id = :p ORDER BY 1",
            Map.of("p", imported), Integer.class)).containsExactly(1, 2, 7);
        assertThat(count("SELECT count(*) FROM issues WHERE project_id = :p AND archived_at IS NOT NULL", imported)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT created_at::text FROM issues WHERE project_id = :p AND sequence_number = 1",
            Map.of("p", imported), String.class)).isEqualTo("2025-12-01 10:00:00");
        // Le sous-ticket pointe sur le nouveau parent, le statut et le type sur ceux du nouveau projet.
        assertThat(count("SELECT count(*) FROM issues c JOIN issues p ON p.id = c.parent_id WHERE c.project_id = :p "
            + "AND p.project_id = :p AND p.sequence_number = 1", imported)).isEqualTo(1);
        assertThat(count("SELECT count(*) FROM issues i JOIN issue_statuses s ON s.id = i.status_id "
            + "WHERE i.project_id = :p AND s.project_id = :p", imported)).isEqualTo(3);
        assertThat(count("SELECT count(*) FROM issue_label_assignments a JOIN project_labels l ON l.id = a.label_id "
            + "WHERE l.project_id = :p", imported)).isEqualTo(1);
        assertThat(count("SELECT count(*) FROM issue_relations r JOIN issues s ON s.id = r.source_id "
            + "JOIN issues t ON t.id = r.target_id WHERE s.project_id = :p AND t.project_id = :p", imported)).isEqualTo(1);
        assertThat(count("SELECT count(*) FROM cycle_issues ci JOIN cycles c ON c.id = ci.cycle_id WHERE c.project_id = :p",
            imported)).isEqualTo(1);
        for (String table : List.of("issue_comments", "issue_activity", "issue_checklist_items", "issue_worklogs",
                "issue_github_links", "attachments")) {
            assertThat(count("SELECT count(*) FROM " + table + " WHERE issue_id IN (SELECT id FROM issues WHERE project_id = :p)",
                imported)).as(table).isEqualTo(1);
        }
        assertThat(count("SELECT count(*) FROM pages WHERE project_id = :p", imported)).isEqualTo(1);
        // L'objectif suit le projet : son but, sa date, ses critères dans l'ordre, et qui l'a posé.
        Map<String, Object> objective = jdbc.queryForMap("SELECT goal, target_date::text AS target, criteria::text AS criteria, "
            + "updated_by FROM project_objectives WHERE project_id = :p", Map.of("p", imported));
        assertThat(objective).containsEntry("goal", "Ship the module").containsEntry("target", "2026-12-19")
            .containsEntry("criteria", "[\"Docs read\", \"Tests green\"]").containsEntry("updated_by", owner.getId());
        // La pièce jointe est rangée sous le nouveau ticket, avec son contenu.
        String key = jdbc.queryForObject("SELECT stored_key FROM attachments WHERE issue_id IN "
            + "(SELECT id FROM issues WHERE project_id = :p)", Map.of("p", imported), String.class);
        assertThat(key).startsWith("issues/").endsWith(".pdf").doesNotContain("/" + parentIssue + "/");
        assertThat(stored.get(key)).isEqualTo(PDF);
        // Le prochain ticket prend le numéro 8, et la personne qui importe mène le projet.
        assertThat(count("SELECT last_number FROM issue_sequence_counters WHERE project_id = :p", imported)).isEqualTo(7);
        assertThat(jdbc.queryForObject("SELECT role::text FROM project_members WHERE project_id = :p AND user_id = :u",
            Map.of("p", imported, "u", owner.getId()), String.class)).isEqualTo("LEAD");
    }

    @Test
    @DisplayName("import sur le serveur : une personne qui n'est pas membre de l'espace cède sa place à qui importe")
    void people_outside_the_workspace_become_the_importer() throws IOException {
        long imported = service.importBundle("bundle-target", owner.getId(), exported(), BundleSource.SOMEONE_ELSE);

        assertThat(jdbc.queryForObject("SELECT author_id FROM issue_comments WHERE issue_id IN "
            + "(SELECT id FROM issues WHERE project_id = :p)", Map.of("p", imported), Long.class)).isEqualTo(owner.getId());
        assertThat(count("SELECT count(*) FROM issues WHERE project_id = :p AND assignee_id = " + owner.getId(), imported))
            .isEqualTo(3);
    }

    @Test
    @DisplayName("import sur le serveur : un membre de l'espace garde ses commentaires et entre dans le projet")
    void members_of_the_workspace_keep_their_work() throws IOException {
        long imported = service.importBundle("bundle-source", owner.getId(), exported(), BundleSource.SOMEONE_ELSE);

        assertThat(jdbc.queryForObject("SELECT author_id FROM issue_comments WHERE issue_id IN "
            + "(SELECT id FROM issues WHERE project_id = :p)", Map.of("p", imported), Long.class)).isEqualTo(mate.getId());
        assertThat(jdbc.queryForObject("SELECT role::text FROM project_members WHERE project_id = :p AND user_id = :u",
            Map.of("p", imported, "u", mate.getId()), String.class)).isEqualTo("MEMBER");
    }

    @Test
    @DisplayName("import : une ligne qui cite ce qui n'est pas dans le fichier reste de côté, une colonne inconnue est ignorée")
    void the_file_is_never_taken_at_its_word() throws IOException {
        ObjectNode manifest = (ObjectNode) JSON.readTree(entries(exported()).get("project.json"));
        ObjectNode comment = (ObjectNode) manifest.path("tables").path("issue_comments").get(0);
        comment.put("issue_id", 999_999_999L);
        ObjectNode page = (ObjectNode) manifest.path("tables").path("pages").get(0);
        page.put("id", 1);
        page.put("title\" text); DROP TABLE pages; --", "x");

        long imported = service.importBundle("bundle-target", owner.getId(), zip(manifest.toString(), Map.of()),
            BundleSource.SOMEONE_ELSE);

        assertThat(count("SELECT count(*) FROM issue_comments WHERE issue_id IN (SELECT id FROM issues WHERE project_id = :p)",
            imported)).isZero();
        assertThat(count("SELECT count(*) FROM pages WHERE project_id = :p", imported)).isEqualTo(1);
        // Sans son contenu dans le fichier, la pièce jointe n'est pas recréée.
        assertThat(count("SELECT count(*) FROM attachments WHERE issue_id IN (SELECT id FROM issues WHERE project_id = :p)",
            imported)).isZero();
    }

    private String one(String sql, long project) {
        return jdbc.queryForObject(sql, Map.of("p", project), String.class);
    }

    private List<String> importedFrom(long project) {
        return jdbc.queryForList("SELECT imported_from FROM issues WHERE project_id = :p ORDER BY sequence_number",
            Map.of("p", project), String.class);
    }

    private static final String CHECKLIST_ORIGIN = "SELECT origin FROM issue_checklist_items WHERE issue_id IN "
        + "(SELECT id FROM issues WHERE project_id = :p)";

    @Test
    @DisplayName("import d'un fichier de quelqu'un d'autre, ou sans réponse : tout compte comme du dehors, même s'il dit PEOPLE")
    void a_file_from_someone_else_is_outside_whatever_it_says() throws IOException {
        jdbc.update("UPDATE issues SET imported_from = 'jira' WHERE id = :i", Map.of("i", childIssue));
        Path file = exported();
        JsonNode tables = JSON.readTree(entries(file).get("project.json")).path("tables");
        assertThat(tables.path("projects").get(0).path("origin").asText()).isEqualTo("PEOPLE");
        assertThat(tables.path("issue_checklist_items").get(0).path("origin").asText()).isEqualTo("PEOPLE");

        long imported = service.importBundle("bundle-target", owner.getId(), file, BundleSource.SOMEONE_ELSE);

        // Chaque issue porte la marque d'un import : celle du fichier quand il en a une.
        assertThat(importedFrom(imported)).containsExactly(ImportedLevels.FROM_A_FILE, "jira", ImportedLevels.FROM_A_FILE);
        assertThat(one("SELECT origin FROM projects WHERE id = :p", imported)).isEqualTo("TEXT");
        assertThat(one(CHECKLIST_ORIGIN, imported)).isEqualTo("TEXT");
        // Rien ne dit à tort qu'un agent a écrit un texte.
        assertThat(count("SELECT count(*) FROM issues WHERE project_id = :p AND written_by_agent", imported)).isZero();
        assertThat(count("SELECT count(*) FROM issue_comments WHERE written_by_agent AND issue_id IN "
            + "(SELECT id FROM issues WHERE project_id = :p)", imported)).isZero();
    }

    @Test
    @DisplayName("import d'un fichier que la personne dit sien : ses niveaux sont gardés")
    void a_file_the_person_says_is_hers_keeps_its_levels() throws IOException {
        jdbc.update("UPDATE issues SET written_by_agent = true WHERE id = :i", Map.of("i", childIssue));
        jdbc.update("UPDATE issue_checklist_items SET origin = 'TITLES' WHERE issue_id = :i", Map.of("i", parentIssue));

        long imported = service.importBundle("bundle-target", owner.getId(), exported(), BundleSource.MINE);

        assertThat(importedFrom(imported)).containsExactly(null, null, null);
        assertThat(jdbc.queryForList("SELECT written_by_agent FROM issues WHERE project_id = :p ORDER BY sequence_number",
            Map.of("p", imported), Boolean.class)).containsExactly(false, true, false);
        assertThat(one("SELECT origin FROM projects WHERE id = :p", imported)).isEqualTo("PEOPLE");
        assertThat(one(CHECKLIST_ORIGIN, imported)).isEqualTo("TITLES");
    }

    @Test
    @DisplayName("import d'un fichier que la personne dit sien : un niveau absent ou illisible compte comme du dehors")
    void a_level_the_file_does_not_say_counts_as_outside() throws IOException {
        ObjectNode manifest = (ObjectNode) JSON.readTree(entries(exported()).get("project.json"));
        JsonNode tables = manifest.path("tables");
        ((ObjectNode) tables.path("projects").get(0)).remove("origin");
        ((ObjectNode) tables.path("issue_checklist_items").get(0)).put("origin", "SAFE");
        for (JsonNode issue : tables.path("issues")) {
            if (issue.path("id").asLong() == childIssue) {
                ((ObjectNode) issue).remove("text_from_titles");
            }
        }
        ((ObjectNode) tables.path("issue_comments").get(0)).remove("written_by_agent");

        long imported = service.importBundle("bundle-target", owner.getId(), zip(manifest.toString(), Map.of()),
            BundleSource.MINE);

        assertThat(one("SELECT origin FROM projects WHERE id = :p", imported)).isEqualTo("TEXT");
        assertThat(one(CHECKLIST_ORIGIN, imported)).isEqualTo("TEXT");
        // Le texte de l'issue enfant ne dit pas son niveau, ni le fil de l'issue parente : elles comptent comme importées.
        assertThat(importedFrom(imported)).containsExactly(ImportedLevels.FROM_A_FILE, ImportedLevels.FROM_A_FILE, null);
        assertThat(count("SELECT count(*) FROM issue_comments WHERE written_by_agent AND issue_id IN "
            + "(SELECT id FROM issues WHERE project_id = :p)", imported)).isZero();
    }

    @Test
    @DisplayName("import : l'id du run qui a écrit un texte ne voyage pas, la marque reste")
    void run_ids_never_travel() throws IOException {
        jdbc.update("UPDATE issues SET written_by_agent = true, text_written_by_run_id = 4242 WHERE id = :i",
            Map.of("i", parentIssue));
        jdbc.update("UPDATE issue_comments SET written_by_agent = true, written_by_run_id = 4242 WHERE issue_id = :i",
            Map.of("i", parentIssue));
        jdbc.update("UPDATE issue_checklist_items SET origin = 'TEXT', written_by_run_id = 4242, is_done = true, "
            + "checked_by_run_id = 4242 WHERE issue_id = :i", Map.of("i", parentIssue));
        Path file = exported();

        for (Map.Entry<String, BundleSource> answer
                : Map.of("bundle-target", BundleSource.MINE, "bundle-source", BundleSource.SOMEONE_ELSE).entrySet()) {
            long imported = service.importBundle(answer.getKey(), owner.getId(), file, answer.getValue());

            String scope = " AND issue_id IN (SELECT id FROM issues WHERE project_id = :p)";
            assertThat(count("SELECT count(*) FROM issues WHERE project_id = :p AND text_written_by_run_id IS NOT NULL", imported))
                .as(answer.getValue().name()).isZero();
            assertThat(count("SELECT count(*) FROM issue_comments WHERE written_by_run_id IS NOT NULL" + scope, imported)).isZero();
            assertThat(count("SELECT count(*) FROM issue_checklist_items WHERE written_by_run_id IS NOT NULL" + scope, imported))
                .isZero();
            // La mission qui a coché une ligne non plus (V143) ; la coche reste celle d'un agent (V144), jamais d'une personne.
            assertThat(count("SELECT count(*) FROM issue_checklist_items WHERE checked_by_run_id IS NOT NULL" + scope, imported))
                .isZero();
            assertThat(count("SELECT count(*) FROM issue_checklist_items WHERE is_done" + scope, imported)).isPositive();
            assertThat(count("SELECT count(*) FROM issue_checklist_items WHERE is_done AND NOT checked_by_agent" + scope, imported))
                .isZero();
            assertThat(count("SELECT count(*) FROM issues WHERE project_id = :p AND written_by_agent", imported)).isEqualTo(1);
            assertThat(count("SELECT count(*) FROM issue_comments WHERE written_by_agent" + scope, imported)).isEqualTo(1);
            assertThat(one(CHECKLIST_ORIGIN, imported)).isEqualTo("TEXT");
        }
    }

    @Test
    @DisplayName("import : la réponse de la personne se garde avec l'import, qui, quand et laquelle")
    void the_answer_is_kept_with_the_import() throws IOException {
        Path file = exported();
        long mine = service.importBundle("bundle-target", owner.getId(), file, BundleSource.MINE);
        long other = service.importBundle("bundle-source", owner.getId(), file, BundleSource.SOMEONE_ELSE);

        for (Map.Entry<Long, String> answer : Map.of(mine, "mine", other, "someone-else").entrySet()) {
            Map<String, Object> entry = jdbc.queryForMap("SELECT actor_user_id, created_at, details FROM audit_logs "
                + "WHERE action = 'PROJECT_IMPORTED' AND entity_id = :p", Map.of("p", String.valueOf(answer.getKey())));
            assertThat(entry.get("actor_user_id")).isEqualTo(owner.getId());
            assertThat(entry.get("created_at")).isNotNull();
            assertThat(JSON.readTree((String) entry.get("details")).path("from").asText()).isEqualTo(answer.getValue());
        }
    }

    @Test
    @DisplayName("import par un agent (serveur MCP, mission) : il ne peut pas dire que le fichier vient de son TaskForce")
    void an_agent_cannot_say_the_file_is_its_own() throws IOException {
        Path file = exported();

        assertThatThrownBy(() -> DelegatedAgent.throughMcp(
                () -> service.importBundle("bundle-target", owner.getId(), file, BundleSource.MINE)))
            .isInstanceOf(BusinessException.class).hasMessage(BundleSource.NO_PERSON);
        assertThat(count("SELECT count(*) FROM projects WHERE workspace_id = :p", target.getId())).isZero();
    }

    @Test
    @DisplayName("import : refusé à qui n'est pas membre de l'espace")
    void only_members_import() throws IOException {
        Path file = exported();

        assertThatThrownBy(() -> service.importBundle("bundle-target", mate.getId(), file, BundleSource.SOMEONE_ELSE))
            .isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("import : un fichier qui n'est pas un fichier de projet est refusé avec un message clair")
    void refuses_other_files() throws IOException {
        Path text = Files.writeString(tmp.resolve("notes.zip"), "not a zip");
        Path empty = zip(null, Map.of("readme.txt", new byte[] {1}));
        Path other = zip("{\"format\":\"something-else\"}", Map.of());
        Path newer = zip("{\"format\":\"taskforce-project\",\"version\":99,\"tables\":{}}", Map.of());

        for (Path file : List.of(text, empty, other)) {
            assertThatThrownBy(() -> service.importBundle("bundle-target", owner.getId(), file, BundleSource.SOMEONE_ELSE))
                .isInstanceOf(BusinessException.class).hasMessage(ProjectBundleService.NOT_A_BUNDLE);
        }
        assertThatThrownBy(() -> service.importBundle("bundle-target", owner.getId(), newer, BundleSource.SOMEONE_ELSE))
            .isInstanceOf(BusinessException.class).hasMessage(ProjectBundleService.NEWER_VERSION);
    }

    @Test
    @DisplayName("lecture bornée : au-delà de la limite, le fichier est refusé")
    void reading_is_bounded() {
        assertThatThrownBy(() -> ProjectBundleService.readAtMost(new ByteArrayInputStream(new byte[11]), 10))
            .isInstanceOf(BusinessException.class).hasMessage(ProjectBundleService.TOO_LARGE);
        assertThatThrownBy(() -> ProjectBundleService.copyAtMost(new ByteArrayInputStream(new byte[11]),
            new ByteArrayOutputStream(), 10)).isInstanceOf(BusinessException.class);
    }
}
