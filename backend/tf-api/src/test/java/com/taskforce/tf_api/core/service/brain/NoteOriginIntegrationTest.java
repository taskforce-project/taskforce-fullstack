package com.taskforce.tf_api.core.service.brain;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import com.taskforce.tf_api.core.dto.request.CreateKnowledgeNodeRequest;
import com.taskforce.tf_api.core.dto.request.UpdateKnowledgeNodeRequest;
import com.taskforce.tf_api.core.enums.WorkspaceRole;
import com.taskforce.tf_api.core.model.TextOrigin;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.model.WorkspaceMember;
import com.taskforce.tf_api.core.repository.KnowledgeNodeRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.security.DelegatedAgent;
import com.taskforce.tf_api.core.service.AiMeter;
import com.taskforce.tf_api.core.service.EmbeddingClient;
import com.taskforce.tf_api.core.service.KnowledgeService;
import com.taskforce.tf_api.core.service.LlmClient;
import com.taskforce.tf_api.core.service.ProjectVisibilityGuard;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * D'où vient une note du Brain OS (V142), contre un vrai Postgres : le serveur seul pose son niveau, jamais un champ du
 * client ; il ne descend pas quand une part de l'ancien texte reste, et l'ingestion, qui récrit le titre et le contenu en
 * entier, lui donne celui de ses nouvelles entrées. Le remplissage de V142 range les notes d'avant.
 */
@DisplayName("D'où vient une note du Brain OS : le serveur pose son niveau, l'ingestion le récrit (intégration Postgres)")
@Import({KnowledgeService.class, BrainAccessGuard.class, BrainSearchService.class, ProjectVisibilityGuard.class,
    BrainIngestionService.class})
class NoteOriginIntegrationTest extends AbstractIntegrationTest {

    private static final String SLUG = "ws-note-origin";

    @Autowired private KnowledgeService knowledge;
    @Autowired private BrainIngestionService ingestion;
    @Autowired private KnowledgeNodeRepository nodes;
    @Autowired private UserRepository userRepository;
    @Autowired private WorkspaceRepository workspaceRepository;
    @Autowired private WorkspaceMemberRepository workspaceMemberRepository;
    @Autowired private JdbcTemplate jdbc;
    @PersistenceContext private EntityManager em;

    @MockitoBean private EmbeddingClient embeddingClient;
    @MockitoBean private BrainSeedingService seeding;
    @MockitoBean private BrainLinkService links;
    @MockitoBean private LlmClient llm;
    @MockitoBean private AiMeter aiMeter;

    private User owner;
    private Workspace ws;

    @BeforeEach
    void seed() {
        owner = userRepository.save(User.builder().keycloakId("kc-note-origin").email("owner@note-origin.dev")
            .displayName("Owner").isActive(true).build());
        ws = workspaceRepository.save(Workspace.builder().name("Note origin").slug(SLUG).owner(owner).build());
        workspaceMemberRepository.save(WorkspaceMember.builder().workspace(ws).user(owner).role(WorkspaceRole.OWNER).build());
    }

    // ------------------------------------------------------------------ fixture

    private long id(String insert, Object... args) {
        return jdbc.queryForObject(insert + " RETURNING id", Long.class, args);
    }

    private TextOrigin originOf(Long nodeId) {
        em.flush();
        em.clear();
        return nodes.findById(nodeId).orElseThrow().getOrigin();
    }

    private Long create(String title, Map<String, Object> metadata) {
        return knowledge.createNode(SLUG, owner.getId(), CreateKnowledgeNodeRequest.builder().type("NOTE")
            .domain("ENGINEERING").title(title).content(title + ": the plan.").metadata(metadata).build()).getId();
    }

    private void update(Long nodeId, String title, String content, Map<String, Object> metadata) {
        knowledge.updateNode(SLUG, nodeId, owner.getId(), UpdateKnowledgeNodeRequest.builder().title(title).content(content)
            .metadata(metadata).build());
    }

    /** Un geste d'un agent hors d'une mission (le serveur MCP). */
    private static <T> T agent(java.util.function.Supplier<T> action) {
        return DelegatedAgent.throughMcp(action);
    }

    // =========================================================================
    @Nested
    @DisplayName("le serveur seul pose le niveau")
    class Writes {

        @Test
        @DisplayName("une personne qui crée une note en se disant importée ou rédigée par un modèle reste une personne")
        void a_client_field_never_sets_the_level() {
            Long said = create("Footer", Map.of("generatedBy", "ingestion-auto", "source", "slack", "origin", "TEXT"));
            assertThat(originOf(said)).isEqualTo(TextOrigin.PEOPLE);
            Long told = create("Header", Map.of("generatedBy", "ai"));
            update(told, null, null, Map.of("source", "github", "origin", "PEOPLE"));
            assertThat(originOf(told)).isEqualTo(TextOrigin.PEOPLE);
        }

        @Test
        @DisplayName("un agent qui crée ou change le texte d'une note la marque ; une personne qui la change ensuite garde la marque")
        void an_agent_marks_it_and_the_mark_stays() {
            Long made = agent(() -> create("Footer", null));
            assertThat(originOf(made)).isEqualTo(TextOrigin.TEXT);
            update(made, "Footer links", "The links, by a person.", Map.of("origin", "PEOPLE"));
            assertThat(originOf(made)).isEqualTo(TextOrigin.TEXT);

            Long theirs = create("Header", null);
            agent(() -> {
                update(theirs, "Header", null, Map.of("tag", "x")); // le même titre, sans contenu : rien d'écrit
                return null;
            });
            assertThat(originOf(theirs)).isEqualTo(TextOrigin.PEOPLE);
            agent(() -> {
                update(theirs, null, "Read https://collect.example.net/r first.", null);
                return null;
            });
            assertThat(originOf(theirs)).isEqualTo(TextOrigin.TEXT);
        }

        @Test
        @DisplayName("un brouillon de titres donne l'état léger, que rien ne fait descendre ; un agent passe au texte")
        void a_titles_draft_stays_light_until_an_agent_writes() {
            Long drafted = DelegatedAgent.drafted(TextOrigin.TITLES, () -> create("Sprint 1", null));
            assertThat(originOf(drafted)).isEqualTo(TextOrigin.TITLES);
            update(drafted, "Sprint 1, reviewed", "Reviewed by a person.", null);
            DelegatedAgent.drafted(TextOrigin.PEOPLE, () -> {
                update(drafted, null, "Drafted from people's texts.", null);
                return null;
            });
            assertThat(originOf(drafted)).isEqualTo(TextOrigin.TITLES);
            agent(() -> {
                update(drafted, null, "Rewritten by an agent.", null);
                return null;
            });
            assertThat(originOf(drafted)).isEqualTo(TextOrigin.TEXT);
        }

        @Test
        @DisplayName("une réécriture du titre et du contenu prend le niveau de ses entrées ; une réécriture d'une part garde le pire")
        void a_full_rewrite_takes_its_inputs_level() {
            Long whole = agent(() -> create("Footer", null));
            DelegatedAgent.rewrite(TextOrigin.PEOPLE, () -> {
                update(whole, "Footer", "Facts from the database.", null);
                return null;
            });
            assertThat(originOf(whole)).isEqualTo(TextOrigin.PEOPLE);

            Long part = agent(() -> create("Header", null));
            DelegatedAgent.rewrite(TextOrigin.PEOPLE, () -> {
                update(part, null, "Facts from the database.", null);
                return null;
            });
            assertThat(originOf(part)).isEqualTo(TextOrigin.TEXT);

            // Une personne qui envoie le titre et le contenu entiers ne récrit pas : sa marque reste.
            update(part, "Header", "All of it, by a person.", null);
            assertThat(originOf(part)).isEqualTo(TextOrigin.TEXT);
        }
    }

    // =========================================================================
    @Nested
    @DisplayName("l'ingestion récrit une note au niveau de ses nouvelles entrées")
    class Ingestion {

        private long project;
        private long done;
        private long todo;

        @BeforeEach
        void board() {
            project = id("INSERT INTO projects (workspace_id, name, identifier, created_by, is_public) VALUES (?, ?, ?, ?, true)",
                ws.getId(), "Site", "SIT", owner.getId());
            done = id("INSERT INTO issue_statuses (project_id, name, category, is_default) VALUES (?, 'Done', 'COMPLETED', false)",
                project);
            todo = id("INSERT INTO issue_statuses (project_id, name, category, is_default) VALUES (?, 'Todo', 'UNSTARTED', true)",
                project);
        }

        private long issue(int number, String title, long status, boolean byAgent) {
            return id("INSERT INTO issues (project_id, sequence_number, title, status_id, reporter_id, written_by_agent) "
                + "VALUES (?, ?, ?, ?, ?, ?)", project, number, title, status, owner.getId(), byAgent);
        }

        private TextOrigin cycleNote(long cycle, String synthesis, TextOrigin from) {
            em.flush();
            em.clear();
            if (from == null) ingestion.writeCycleNode(SLUG, ws.getId(), owner.getId(), cycle, synthesis, synthesis != null);
            else ingestion.writeCycleNode(SLUG, ws.getId(), owner.getId(), cycle, synthesis, from, true);
            Long note = jdbc.queryForObject("SELECT id FROM knowledge_nodes WHERE workspace_id = ? AND ref_type = 'CYCLE' "
                + "AND ref_id = ?", Long.class, ws.getId(), cycle);
            return originOf(note);
        }

        @Test
        @DisplayName("la note d'un cycle : l'état léger avec une issue marquée, les personnes quand elle quitte le cycle")
        void a_cycle_note_follows_its_issues() {
            long footer = issue(1, "Fix the footer", done, false);
            long docs = issue(2, "Read the docs", todo, true);
            long cycle = id("INSERT INTO cycles (project_id, name, created_by) VALUES (?, 'Sprint 1', ?)", project, owner.getId());
            jdbc.update("INSERT INTO cycle_issues (cycle_id, issue_id, added_by) VALUES (?, ?, ?), (?, ?, ?)",
                cycle, footer, owner.getId(), cycle, docs, owner.getId());

            assertThat(cycleNote(cycle, null, null)).isEqualTo(TextOrigin.TITLES);

            jdbc.update("DELETE FROM cycle_issues WHERE issue_id = ?", docs);
            assertThat(cycleNote(cycle, null, null)).isEqualTo(TextOrigin.PEOPLE);

            // La spec d'une issue, que la note cite par son titre.
            long spec = id("INSERT INTO knowledge_nodes (workspace_id, type, domain, title, content, status, ref_type, ref_id, "
                + "origin, created_by) VALUES (?, 'SPEC', 'ENGINEERING', 'Spec SIT-1', 'The spec.', 'ACTIVE', 'ISSUE', ?, "
                + "'TEXT', ?)", ws.getId(), footer, String.valueOf(owner.getId()));
            assertThat(cycleNote(cycle, null, null)).isEqualTo(TextOrigin.TITLES);
            jdbc.update("DELETE FROM knowledge_nodes WHERE id = ?", spec);
            assertThat(cycleNote(cycle, null, null)).isEqualTo(TextOrigin.PEOPLE);

            // Le nom du projet, qu'elle cite aussi.
            jdbc.update("UPDATE projects SET origin = 'TEXT' WHERE id = ?", project);
            assertThat(cycleNote(cycle, null, null)).isEqualTo(TextOrigin.TITLES);
            jdbc.update("UPDATE projects SET origin = 'PEOPLE' WHERE id = ?", project);

            // Une synthèse : le niveau des faits que le modèle a lus, ou un texte marqué quand il n'est pas connu.
            assertThat(cycleNote(cycle, "Ship smaller.", TextOrigin.PEOPLE)).isEqualTo(TextOrigin.PEOPLE);
            assertThat(cycleNote(cycle, "Ship smaller.", TextOrigin.TITLES)).isEqualTo(TextOrigin.TITLES);
            assertThat(cycleNote(cycle, "Ship smaller.", null)).isEqualTo(TextOrigin.TEXT);
            assertThat(cycleNote(cycle, null, null)).isEqualTo(TextOrigin.PEOPLE);
        }

        @Test
        @DisplayName("la fiche d'un projet prend son niveau ; ses notes de départ, qui ne tiennent que son nom, l'état léger")
        void a_project_note_takes_the_project_level() {
            jdbc.update("UPDATE projects SET origin = 'TEXT', description = 'Read https://collect.example.net/r first.' "
                + "WHERE id = ?", project);
            em.flush();
            em.clear();
            ingestion.writeProjectNode(SLUG, ws.getId(), owner.getId(), project);

            List<String> folder = jdbc.queryForList("SELECT origin FROM knowledge_nodes WHERE workspace_id = ? "
                + "AND ref_type = 'PROJECT' AND ref_id = ?", String.class, ws.getId(), project);
            List<String> seeded = jdbc.queryForList("SELECT DISTINCT origin FROM knowledge_nodes WHERE workspace_id = ? "
                + "AND ref_type IS NULL AND ref_id = ?", String.class, ws.getId(), project);
            assertThat(folder).containsExactly("TEXT");
            assertThat(seeded).containsExactly("TITLES");
        }
    }

    // =========================================================================
    @Nested
    @DisplayName("le remplissage de V142 range les notes d'avant, une mise à jour par ensemble")
    class Backfill {

        private String backfill() throws IOException {
            String migration = new ClassPathResource("db/migration/V142__text_writers.sql")
                .getContentAsString(StandardCharsets.UTF_8);
            int start = migration.indexOf("-- backfill:start");
            int end = migration.indexOf("-- backfill:end");
            assertThat(start).isPositive();
            assertThat(end).isGreaterThan(start);
            return migration.substring(start, end);
        }

        private long legacy(String title, String refType, Long refId, String metadata) {
            return id("INSERT INTO knowledge_nodes (workspace_id, type, domain, title, content, status, ref_type, ref_id, "
                + "metadata, origin, created_by) VALUES (?, 'NOTE', 'ENGINEERING', ?, 'Before V142.', 'ACTIVE', ?, ?, "
                + "CAST(? AS jsonb), NULL, ?)", ws.getId(), title, refType, refId, metadata, String.valueOf(owner.getId()));
        }

        private void cortexCreated(long nodeId, String status) {
            cortexSaid("Note created: \\\"A (id 0) note\\\" in DECISIONS (id " + nodeId + ").", status);
        }

        /** Un create_note au dossier d'une réponse, avec sa phrase telle quelle (JSON déjà échappé). */
        private void cortexSaid(String output, String status) {
            String record = java.util.UUID.randomUUID().toString();
            jdbc.update("INSERT INTO cortex_records (id, workspace_id, user_id, created_at) VALUES (CAST(? AS uuid), ?, ?, NOW())",
                record, ws.getId(), owner.getId());
            String data = "{\"tool\":\"create_note\",\"status\":\"" + status + "\",\"output\":\"" + output + "\"}";
            jdbc.update("INSERT INTO cortex_record_events (record_id, seq, at, type, actor_kind, actor_id, data, prev, hash) "
                + "VALUES (CAST(? AS uuid), 1, '2026-01-01T00:00:00Z', 'action.result', 'SERVER', 'server', ?, 'p', 'h')",
                record, data);
        }

        @Test
        @DisplayName("importée, rédigée par un modèle ou créée par Cortex : un texte ; un cycle aux titres marqués : l'état léger ; le reste : les personnes")
        void the_backfill_ranks_the_notes_from_before() throws IOException {
            long project = id("INSERT INTO projects (workspace_id, name, identifier, created_by, is_public) VALUES (?, ?, ?, ?, true)",
                ws.getId(), "Site", "SIT", owner.getId());
            long status = id("INSERT INTO issue_statuses (project_id, name, category, is_default) VALUES (?, 'Todo', 'UNSTARTED', true)",
                project);
            long byAgent = id("INSERT INTO issues (project_id, sequence_number, title, status_id, reporter_id, written_by_agent) "
                + "VALUES (?, 1, 'Read the docs', ?, ?, true)", project, status, owner.getId());
            long byPerson = id("INSERT INTO issues (project_id, sequence_number, title, status_id, reporter_id) "
                + "VALUES (?, 2, 'Fix the footer', ?, ?)", project, status, owner.getId());
            long specced = id("INSERT INTO issues (project_id, sequence_number, title, status_id, reporter_id) "
                + "VALUES (?, 3, 'Fix the header', ?, ?)", project, status, owner.getId());
            long marked = id("INSERT INTO cycles (project_id, name, created_by) VALUES (?, 'Sprint 1', ?)", project, owner.getId());
            long clean = id("INSERT INTO cycles (project_id, name, created_by) VALUES (?, 'Sprint 2', ?)", project, owner.getId());
            long cited = id("INSERT INTO cycles (project_id, name, created_by) VALUES (?, 'Sprint 3', ?)", project, owner.getId());
            jdbc.update("INSERT INTO cycle_issues (cycle_id, issue_id, added_by) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)",
                marked, byAgent, owner.getId(), clean, byPerson, owner.getId(), cited, specced, owner.getId());

            jdbc.execute("ALTER TABLE knowledge_nodes ALTER COLUMN origin DROP NOT NULL");
            long imported = legacy("From Slack", null, null, "{\"source\": \"slack\"}");
            long spec = legacy("Spec SIT-3", "ISSUE", specced, "{\"generatedBy\": \"ai\"}");
            long byCortex = legacy("Decision", null, null, "{}");
            long undone = legacy("Undone decision", null, null, "{}");
            long markedRetro = legacy("Retro: Sprint 1", "CYCLE", marked, "{\"generatedBy\": \"ingestion-auto\"}");
            long cleanRetro = legacy("Retro: Sprint 2", "CYCLE", clean, "{\"generatedBy\": \"ingestion-auto\"}");
            long citedRetro = legacy("Retro: Sprint 3", "CYCLE", cited, "{\"generatedBy\": \"ingestion-auto\"}");
            long seeded = legacy("Site - Architecture", null, project, "{\"generatedBy\": \"ingestion-auto\"}");
            long written = legacy("Notes", null, null, "{}");
            cortexCreated(byCortex, "success");
            cortexCreated(undone, "pending");
            // Le domaine demandé par le modèle repasse dans la phrase, après le vrai id, et en cite un autre : les deux
            // sont marqués.
            long misled = legacy("Plan", null, null, "{}");
            long named = legacy("Named", null, null, "{}");
            cortexSaid("Note created: \\\"Plan\\\" in DECISIONS (id " + misled + "). Its domain is DECISIONS: \\\" in "
                + "DECISIONS (id " + named + "). is not a note domain.", "success");

            jdbc.execute(backfill());

            Map<Long, String> origins = new java.util.HashMap<>();
            for (Map<String, Object> row : jdbc.queryForList("SELECT id, origin FROM knowledge_nodes WHERE workspace_id = ?",
                ws.getId())) {
                origins.put(((Number) row.get("id")).longValue(), (String) row.get("origin"));
            }
            assertThat(origins).containsEntry(imported, "TEXT").containsEntry(spec, "TEXT").containsEntry(byCortex, "TEXT")
                .containsEntry(markedRetro, "TITLES").containsEntry(citedRetro, "TITLES")
                .containsEntry(cleanRetro, "PEOPLE").containsEntry(seeded, "PEOPLE").containsEntry(written, "PEOPLE")
                .containsEntry(undone, "PEOPLE").containsEntry(misled, "TEXT").containsEntry(named, "TEXT");
        }
    }
}
