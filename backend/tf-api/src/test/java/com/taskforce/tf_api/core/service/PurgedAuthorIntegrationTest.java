package com.taskforce.tf_api.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.jpa.test.autoconfigure.TestEntityManager;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.enums.IssuePriority;
import com.taskforce.tf_api.core.enums.IssueStatusCategory;
import com.taskforce.tf_api.core.enums.RuleScope;
import com.taskforce.tf_api.core.enums.WorkspaceRole;
import com.taskforce.tf_api.core.harness.evidence.EvidenceSigner;
import com.taskforce.tf_api.core.harness.rules.HarnessRulesService;
import com.taskforce.tf_api.core.harness.rules.RulesBundle;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.HarnessRuleSet;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.IssueStatus;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.model.WorkspaceMember;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.HarnessRuleSetRepository;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.repository.IssueStatusRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.delivery.MissionEvidenceService;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Un compte purgé ne nomme plus personne (R159 de #555, E1), contre un vrai Postgres, avec la vraie purge
 * ({@link GdprService#deleteMyAccountImmediately}) : elle garde la ligne du compte, anonymisée, et efface son identifiant
 * opaque. Une règle qu'il a ajoutée entre le 11 novembre (son compte, {@code addedBy}) et le passage des propriétaires en
 * {@code who:} le nomme encore par son courriel : lue par son compte, elle retrouvait la ligne anonymisée, lui tirait un
 * identifiant neuf, et le dossier gardait « deleted-…@anonymized.invalid » comme son courriel.
 */
@Import({GdprService.class, MissionEvidenceService.class, EvidenceSigner.class, HarnessRulesService.class, PersonIds.class})
@DisplayName("R159 de #555, E1 : un compte purgé ne nomme plus personne (intégration Postgres, la vraie purge)")
class PurgedAuthorIntegrationTest extends AbstractIntegrationTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired private GdprService gdpr;
    @Autowired private HarnessRulesService rules;
    @Autowired private MissionEvidenceService evidence;
    @Autowired private UserRepository users;
    @Autowired private WorkspaceRepository workspaces;
    @Autowired private WorkspaceMemberRepository members;
    @Autowired private ProjectRepository projects;
    @Autowired private IssueStatusRepository statuses;
    @Autowired private IssueRepository issues;
    @Autowired private DeliveryRunRepository runs;
    @Autowired private HarnessRuleSetRepository ruleSets;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private TestEntityManager em;

    @MockitoBean private KeycloakService keycloak;
    @MockitoBean private AuditService audit;

    private User bob;
    private User ada;
    private Workspace workspace;
    private Project project;
    private DeliveryRun run;

    @BeforeEach
    void seed() {
        // Bob possède l'espace et délègue ; Ada en est membre, et a écrit une couche de règles de l'organisation.
        bob = users.save(User.builder().keycloakId("kc-bob-e1").email("bob@e1.dev").displayName("Bob").isActive(true).build());
        ada = users.save(User.builder().keycloakId("kc-ada-e1").email("ada@e1.dev").displayName("Ada").isActive(true).build());
        workspace = workspaces.save(Workspace.builder().name("E1").slug("ws-e1-it").owner(bob).build());
        members.save(WorkspaceMember.builder().workspace(workspace).user(bob).role(WorkspaceRole.OWNER).build());
        members.save(WorkspaceMember.builder().workspace(workspace).user(ada).role(WorkspaceRole.MEMBER).build());
        project = projects.save(Project.builder().workspace(workspace).name("Website").identifier("WEB").createdBy(bob).build());
        IssueStatus backlog = statuses.save(IssueStatus.builder().project(project).name("Backlog")
            .category(IssueStatusCategory.BACKLOG).position((short) 0).build());
        Issue issue = issues.saveAndFlush(Issue.builder().project(project).status(backlog).reporter(bob).sequenceNumber(1)
            .title("Fix the footer links").priority(IssuePriority.MEDIUM).build());
        run = runs.saveAndFlush(DeliveryRun.builder().issue(issue).providerKey("claude-code").model("sonnet")
            .status(DeliveryRunStatus.RUNNING).startedBy(bob).claimedBy("tf-runner-bob").origin("app").build());
        // Une règle qu'Ada a ajoutée après le 11 novembre : son courriel comme propriétaire, et son compte.
        Map<String, Object> rule = new LinkedHashMap<>();
        rule.put("id", "ws-ask-comments");
        rule.put("when", Map.of("action", "comment.create"));
        rule.put("class", "reversible-exit");
        rule.put("effect", "ask");
        rule.put("owner", "ada@e1.dev");
        rule.put("addedBy", ada.getId());
        rule.put("reason", "Ask before commenting.");
        rule.put("review", "2027-05-24");
        ruleSets.saveAndFlush(HarnessRuleSet.builder().workspace(workspace).version(2).scope(RuleScope.WORKSPACE).rules(List.of(rule))
            .digest(HarnessRulesService.digestOf(List.of(rule))).createdBy(ada).createdAt(LocalDateTime.now()).build());
    }

    private RulesBundle bundle() {
        return rules.bundleFor(workspace, new HarnessRulesService.Work(project.getId(), null, bob.getId()));
    }

    private static String ownerOf(RulesBundle bundle) {
        return bundle.rules().stream().filter(r -> "ws-ask-comments".equals(r.id())).findFirst().orElseThrow().owner();
    }

    private int idsOf(User user) {
        return jdbc.queryForObject("SELECT count(*) FROM mission_people WHERE user_id = ?", Integer.class, user.getId());
    }

    @Test
    @DisplayName("après la purge de son auteur, la règle ne nomme plus personne : who:unknown, aucune ligne mission_people neuve, "
        + "et aucun courriel de remplacement dans le dossier, ni pour la règle, ni pour l'auteur de la couche")
    void a_purged_author_names_no_one() throws Exception {
        // Avant la purge, le paquet nomme Ada par son identifiant.
        String before = ownerOf(bundle());
        assertThat(before).matches("who:[0-9a-f]{32}");
        assertThat(jdbc.queryForObject("SELECT person FROM mission_people WHERE user_id = ?", String.class, ada.getId())).isEqualTo(before);

        gdpr.deleteMyAccountImmediately(ada.getId());
        em.flush();
        em.clear();
        // La purge garde la ligne, anonymisée, et efface l'identifiant : la base rend toujours le compte.
        assertThat(users.findById(ada.getId())).get().matches(User::isPurged);
        assertThat(idsOf(ada)).isZero();

        RulesBundle after = bundle();
        assertThat(ownerOf(after)).isEqualTo(PersonIds.UNKNOWN);
        assertThat(idsOf(ada)).isZero();
        assertThat(JSON.writeValueAsString(after)).doesNotContain(User.PURGED_DOMAIN);

        // Un dossier ouvert avec ce paquet : ni la règle, ni la couche qu'Ada a écrite ne la présentent.
        evidence.open(run, after, "tf-runner-bob", Map.of());
        em.flush();
        em.clear();
        String file = evidence.dossierJson(run.getId()).orElseThrow();
        assertThat(file).doesNotContain(User.PURGED_DOMAIN);
        JsonNode started = JSON.readTree(file).get("events").get(0).get("data");
        assertThat(started.get("rules").get("layers")).extracting(layer -> layer.get("author").asText()).contains(PersonIds.UNKNOWN);
        assertThat(idsOf(ada)).isZero();
    }
}
