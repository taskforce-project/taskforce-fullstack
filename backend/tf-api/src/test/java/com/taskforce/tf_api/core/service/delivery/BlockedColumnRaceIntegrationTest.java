package com.taskforce.tf_api.core.service.delivery;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.enums.IssuePriority;
import com.taskforce.tf_api.core.enums.IssueStatusCategory;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.IssueStatus;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.repository.IssueStatusRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.IssueService;
import com.taskforce.tf_api.core.service.NotificationService;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Trois missions en attente du même projet, que personne n'a réclamées, expirent à la fois : chacune déplace son issue vers
 * « Blocked », que le projet n'a pas encore. Contre un vrai Postgres, chaque transaction validée ({@code NOT_SUPPORTED}),
 * comme quand la fiche de chaque issue relit son run ({@code DeliveryController.latestRun}). Chacune créait la colonne, les
 * deux dernières échouaient sur {@code uq_issue_status_name}, et la personne voyait « Server error 500 ».
 */
@DisplayName("Trois missions expirent à la fois : une seule colonne « Blocked », et aucune ne tombe")
@Import(DeliveryRunner.class)
@Transactional(propagation = Propagation.NOT_SUPPORTED)
// Trois transactions ouvertes à la fois : le pool de deux connexions du profil « it » ne suffit pas.
@TestPropertySource(properties = "spring.datasource.hikari.maximum-pool-size=4")
class BlockedColumnRaceIntegrationTest extends AbstractIntegrationTest {

    private static final String PROVIDER = "local-runner";
    private static final int MISSIONS = 3;

    @MockitoBean private DeliveryAgentProviderRegistry registry;
    @MockitoBean private NotificationService notificationService;
    @MockitoBean private MissionEvidenceService evidenceService;
    @MockitoBean private IssueService issueService;
    @MockitoBean private DeliveryActivityService activityService;
    @MockitoBean private ProjectDeliveryFeed feed;

    @Autowired private DeliveryRunner runner;
    @Autowired private UserRepository users;
    @Autowired private WorkspaceRepository workspaces;
    @Autowired private ProjectRepository projects;
    @Autowired private IssueStatusRepository statuses;
    @Autowired private IssueRepository issues;
    @Autowired private DeliveryRunRepository runs;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private Long userId;
    private Long workspaceId;
    private Long projectId;
    private final List<Long> runIds = new ArrayList<>();

    @BeforeEach
    void seed() {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            User ada = users.save(User.builder().keycloakId("kc-ada-blocked-race").email("ada@blocked-race.dev")
                .displayName("Ada").isActive(true).build());
            Workspace workspace = workspaces.save(Workspace.builder().name("Blocked race").slug("ws-blocked-race-it")
                .owner(ada).build());
            Project project = projects.save(Project.builder().workspace(workspace).name("Website").identifier("WEB")
                .createdBy(ada).build());
            IssueStatus backlog = statuses.save(IssueStatus.builder().project(project).name("Backlog")
                .category(IssueStatusCategory.BACKLOG).position((short) 0).build());
            for (int n = 1; n <= MISSIONS; n++) {
                Issue issue = issues.saveAndFlush(Issue.builder().project(project).status(backlog).reporter(ada)
                    .sequenceNumber(n).title("Task " + n).priority(IssuePriority.MEDIUM).build());
                DeliveryRun run = runs.saveAndFlush(DeliveryRun.builder().issue(issue).providerKey(PROVIDER)
                    .status(DeliveryRunStatus.QUEUED).startedBy(ada).build());
                runIds.add(run.getId());
            }
            userId = ada.getId();
            workspaceId = workspace.getId();
            projectId = project.getId();
        });
        // Déléguées il y a une heure : leur délai de réclamation, dix minutes, est passé. La base garde l'heure UTC
        // (hibernate.jdbc.time_zone), quel que soit le fuseau de la JVM.
        runIds.forEach(id -> jdbc.update(
            "UPDATE delivery_runs SET created_at = (now() AT TIME ZONE 'UTC') - interval '1 hour' WHERE id = ?", id));
    }

    @AfterEach
    void clean() {
        // Le projet, ses colonnes, ses issues et leurs runs partent avec l'espace ; puis le compte.
        jdbc.update("DELETE FROM workspaces WHERE id = ?", workspaceId);
        jdbc.update("DELETE FROM users WHERE id = ?", userId);
    }

    @Test
    @DisplayName("chacune déplace son issue vers « Blocked » : la colonne n'est créée qu'une fois, et aucune n'échoue")
    void three_missions_that_expire_at_once_share_one_blocked_column() throws Exception {
        DeliveryAgentProvider provider = mock(DeliveryAgentProvider.class);
        when(provider.pullBased()).thenReturn(true);
        when(provider.claimTimeout()).thenReturn(Duration.ofMinutes(10));
        // Les trois lisent leur provider ensemble, avant qu'aucune ne cherche la colonne ; chacune garde ensuite sa
        // transaction ouverte une seconde (l'annonce de la fin), assez pour que les trois l'aient cherchée avant qu'une ne
        // valide la sienne.
        CountDownLatch together = new CountDownLatch(MISSIONS);
        when(registry.get(PROVIDER)).thenAnswer(inv -> {
            together.countDown();
            together.await(10, SECONDS);
            return provider;
        });
        doAnswer(inv -> {
            Thread.sleep(1000);
            return null;
        }).when(feed).run(any(DeliveryRun.class));

        ExecutorService pool = Executors.newFixedThreadPool(MISSIONS);
        try {
            List<Future<?>> refreshed = new ArrayList<>();
            for (Long runId : runIds) refreshed.add(pool.submit(() -> runner.refresh(runId)));
            for (Future<?> one : refreshed) one.get(30, SECONDS); // aucune n'échoue : la fiche ne répond pas 500
        } finally {
            pool.shutdownNow();
        }

        assertThat(jdbc.queryForObject("SELECT count(*) FROM issue_statuses WHERE project_id = ? AND name = 'Blocked'",
            Integer.class, projectId)).isEqualTo(1);
        assertThat(jdbc.queryForList("SELECT s.name FROM issues i JOIN issue_statuses s ON s.id = i.status_id "
            + "WHERE i.project_id = ?", String.class, projectId)).containsExactly("Blocked", "Blocked", "Blocked");
        assertThat(runs.findAllById(runIds)).extracting(DeliveryRun::getStatus).containsOnly(DeliveryRunStatus.FAILED);
        // Ajoutée à la fin du board, après « Backlog », comme avant.
        assertThat(jdbc.queryForObject("SELECT position FROM issue_statuses WHERE project_id = ? AND name = 'Blocked'",
            Integer.class, projectId)).isEqualTo(1);
    }
}
