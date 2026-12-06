package com.taskforce.tf_api.core.service.delivery;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestTemplate;

import com.fasterxml.jackson.databind.JsonNode;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.enums.IssuePriority;
import com.taskforce.tf_api.core.enums.IssueStatusCategory;
import com.taskforce.tf_api.core.harness.evidence.EvidenceSigner;
import com.taskforce.tf_api.core.harness.rules.HarnessRulesService;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.IssueStatus;
import com.taskforce.tf_api.core.model.MissionDossierSeal;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.DeliveryRunEvidenceRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.repository.IssueStatusRepository;
import com.taskforce.tf_api.core.repository.MissionDossierSealRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.GitHubPullRequests;
import com.taskforce.tf_api.core.service.GitHubPullRequestsOver;
import com.taskforce.tf_api.core.service.GitHubTokenSource;
import com.taskforce.tf_api.core.service.PersonIds;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * La course du témoin, contre un vrai Postgres, chaque transaction validée (R159 de #552, relecture du neuvième tour, B). La
 * tâche de fin passe par l'exécuteur {@code @Async} partagé : retardée dans sa file au-delà des cinq minutes du passage
 * régulier, elle cherche après lui, trouve le commentaire qu'il a écrit, et ajoutait une seconde note écrite, que la page
 * prenait pour un dossier changé. Le dossier n'en garde qu'une, même quand les deux écrivent à la fois. Et la note nomme la
 * tête que montre le commentaire trouvé, pas celle du passage qui le trouve (C).
 */
@DisplayName("Le témoin contre Postgres : une seule note écrite, sur la tête que montre son commentaire (R159 de #552, B et C)")
@Import({MissionEvidenceService.class, EvidenceSigner.class, HarnessRulesService.class, PersonIds.class})
@Transactional(propagation = Propagation.NOT_SUPPORTED)
// Deux écritures du témoin à la fois, chacune dans ses transactions : le pool de deux connexions du profil « it » ne suffit pas.
@TestPropertySource(properties = "spring.datasource.hikari.maximum-pool-size=4")
class MissionWitnessIntegrationTest extends AbstractIntegrationTest {

    private static final String PR = "https://github.com/acme/website/pull/212";
    private static final String COMMENT = PR + "#issuecomment-1";

    @Autowired private UserRepository users;
    @Autowired private WorkspaceRepository workspaces;
    @Autowired private ProjectRepository projects;
    @Autowired private IssueStatusRepository statuses;
    @Autowired private IssueRepository issues;
    @Autowired private DeliveryRunRepository runs;
    @Autowired private DeliveryRunEvidenceRepository events;
    @Autowired private MissionDossierSealRepository seals;
    @Autowired private MissionEvidenceService evidence;
    @Autowired private HarnessRulesService rules;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private Long runId;
    private Long workspaceId;
    private Long userId;

    /**
     * GitHub tel que le témoin le voit : le compte du jeton, et son commentaire, que chaque recherche trouve une fois écrit.
     * {@code met} : les deux écritures ont cherché avant que l'une d'elles n'écrive au dossier.
     */
    private static final class GitHub extends GitHubPullRequests {
        private final boolean written;
        private final CountDownLatch met;
        private final AtomicInteger posted = new AtomicInteger();

        GitHub(boolean written, CountDownLatch met) {
            super(null);
            this.written = written;
            this.met = met;
        }

        @Override
        public String login(Long workspaceId) {
            return "acme-taskforce";
        }

        @Override
        public Optional<Found> findComment(Long workspaceId, String repo, int number, List<String> texts, String author) {
            if (met != null) {
                met.countDown();
                try {
                    met.await(10, SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            // Le commentaire montre la première tête scellée, celle de la fin.
            return written || posted.get() > 0 ? Optional.of(new Found(COMMENT, texts.getFirst())) : Optional.empty();
        }

        @Override
        public Optional<String> comment(Long workspaceId, String repo, int number, String body) {
            posted.incrementAndGet();
            return Optional.of(COMMENT);
        }
    }

    @BeforeEach
    void seed() {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            User ada = users.save(User.builder().keycloakId("kc-ada-witness-race").email("ada@witness-race.dev").displayName("Ada")
                .isActive(true).build());
            Workspace workspace = workspaces.save(Workspace.builder().name("Witness race").slug("ws-witness-race-it").owner(ada).build());
            Project project = projects.save(Project.builder().workspace(workspace).name("Website").identifier("WEB").createdBy(ada).build());
            IssueStatus backlog = statuses.save(IssueStatus.builder().project(project).name("Backlog")
                .category(IssueStatusCategory.BACKLOG).position((short) 0).build());
            Issue issue = issues.saveAndFlush(Issue.builder().project(project).status(backlog).reporter(ada).sequenceNumber(1)
                .title("Fix the footer links").description("They point to the old site.").priority(IssuePriority.MEDIUM).build());
            DeliveryRun run = runs.saveAndFlush(DeliveryRun.builder().issue(issue).providerKey("claude-code").model("sonnet")
                .status(DeliveryRunStatus.RUNNING).startedBy(ada).claimedBy("tf-runner-ada").origin("app").build());
            evidence.open(run, rules.bundleFor(workspace, new HarnessRulesService.Work(project.getId(), null, ada.getId())),
                "tf-runner-ada", Map.of());
            // La fin, comme le serveur l'écrit, il y a dix minutes : le passage régulier la reprend, ses cinq minutes passées.
            run.setStatus(DeliveryRunStatus.DONE);
            run.setResultUrl(PR);
            run.setEndedAt(LocalDateTime.now().minusMinutes(10));
            evidence.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "The footer links.", PR, null));
            runs.save(run);
            runId = run.getId();
            workspaceId = workspace.getId();
            userId = ada.getId();
        });
    }

    @AfterEach
    void clean() {
        // Le dossier ne part qu'avec son espace, et tout ce qui pend à lui avec ; puis le compte.
        jdbc.update("DELETE FROM workspaces WHERE id = ?", workspaceId);
        jdbc.update("DELETE FROM users WHERE id = ?", userId);
    }

    private MissionWitness witness(GitHub github) {
        return new MissionWitness(runs, events, seals, github, evidence, transactionManager, "https://app.taskforce.dev", false,
            List.of(Duration.ZERO));
    }

    /** Ce que la fin a annoncé au témoin : le sceau de la fin. */
    private MissionSealed endSeal() {
        MissionDossierSeal seal = seals.findTopByRunIdOrderBySeqDesc(runId).orElseThrow();
        return new MissionSealed(runId, seal.getRoot(), seal.getSeq(), seal.getKeyId());
    }

    private int writtenNotes() {
        Integer count = jdbc.queryForObject("SELECT count(*) FROM delivery_run_evidence WHERE run_id = ? AND type = 'note' "
            + "AND CAST(data AS jsonb) ->> 'kind' = 'witness' AND CAST(data AS jsonb) ->> 'written' = 'true'", Integer.class, runId);
        return count == null ? 0 : count;
    }

    @Test
    @DisplayName("RACE1 : le passage écrit le commentaire et sa note, puis la tâche de fin retardée le trouve : une seule note écrite")
    void the_delayed_end_task_adds_no_second_written_note() {
        MissionSealed atEnd = endSeal();
        GitHub github = new GitHub(false, null);
        MissionWitness witness = witness(github);

        witness.pass();
        witness.write(atEnd);

        assertThat(github.posted.get()).isEqualTo(1);
        assertThat(writtenNotes()).isEqualTo(1);
    }

    @Test
    @DisplayName("la tâche de fin et le passage trouvent tous deux le commentaire, puis écrivent au dossier à la fois : une seule note écrite")
    void two_witnesses_writing_at_once_keep_one_written_note() throws Exception {
        MissionSealed atEnd = endSeal();
        CountDownLatch met = new CountDownLatch(2);
        GitHub github = new GitHub(true, met);
        MissionWitness witness = witness(github);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> endTask = pool.submit(() -> witness.write(atEnd));
            Future<?> sweep = pool.submit(witness::pass);
            endTask.get(60, SECONDS);
            sweep.get(60, SECONDS);
        } finally {
            pool.shutdownNow();
        }

        // Les deux ont cherché, et trouvé, avant que l'une n'écrive au dossier : c'est la course.
        assertThat(met.getCount()).isZero();
        assertThat(github.posted.get()).isZero();
        assertThat(writtenNotes()).isEqualTo(1);
    }

    @Test
    @DisplayName("C : un envoi resté sans réponse que GitHub a écrit, un geste scellé, puis le passage : la note nomme la tête que montre le commentaire")
    void the_note_names_the_head_its_comment_shows() throws Exception {
        MissionSealed atEnd = endSeal();
        RestTemplate http = new RestTemplate();
        MockRestServiceServer github = MockRestServiceServer.bindTo(http).build();
        GitHubTokenSource tokens = mock(GitHubTokenSource.class);
        when(tokens.token(workspaceId)).thenReturn(Optional.of("gho_test"));
        String comments = "https://api.github.com/repos/acme/website/issues/212/comments";
        String account = "{\"login\":\"acme-taskforce\"}";
        // À la fin : pas encore de commentaire ; l'envoi part, et GitHub ne dit pas s'il l'a écrit (il l'a écrit).
        github.expect(requestTo("https://api.github.com/user")).andRespond(withSuccess(account, MediaType.APPLICATION_JSON));
        github.expect(requestTo(comments + "?per_page=100&page=1")).andExpect(method(HttpMethod.GET))
            .andRespond(withSuccess("[]", MediaType.APPLICATION_JSON));
        github.expect(requestTo(comments)).andExpect(method(HttpMethod.POST)).andRespond(withStatus(HttpStatus.BAD_GATEWAY));
        // Au passage, après le geste : le commentaire est là, sur la tête de la fin.
        github.expect(requestTo("https://api.github.com/user")).andRespond(withSuccess(account, MediaType.APPLICATION_JSON));
        github.expect(requestTo(comments + "?per_page=100&page=1")).andExpect(method(HttpMethod.GET))
            .andRespond(withSuccess("[{\"body\":\"TaskForce evidence of this pull request: `" + atEnd.root() + "` (event " + atEnd.seq()
                + " of its record), sealed with the key `" + atEnd.keyId() + "`.\",\"user\":{\"login\":\"acme-taskforce\"},"
                + "\"html_url\":\"" + COMMENT + "\"}]", MediaType.APPLICATION_JSON));
        MissionWitness witness = new MissionWitness(runs, events, seals, GitHubPullRequestsOver.of(tokens, http), evidence,
            transactionManager, "https://app.taskforce.dev", false, List.of(Duration.ZERO));

        witness.write(atEnd);
        // La personne applique le résultat : ce geste est scellé, et le dernier sceau est le sien.
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            DeliveryRun run = runs.findById(runId).orElseThrow();
            evidence.appendAfterEnd(run, "human.decision", evidence.person(run, run.getStartedBy()),
                Map.of("decision", "APPLY", "where", "taskforce"));
        });
        assertThat(seals.findTopByRunIdOrderBySeqDesc(runId).orElseThrow().getSeq()).isGreaterThan(atEnd.seq());
        witness.pass();

        github.verify();
        JsonNode note = evidence.events(runId).stream().map(e -> e.get("data"))
            .filter(d -> "witness".equals(d.path("kind").asText()) && d.path("written").asBoolean()).findFirst().orElseThrow();
        assertThat(note.get("comment").asText()).isEqualTo(COMMENT);
        assertThat(note.get("root").asText()).isEqualTo(atEnd.root());
        assertThat(note.get("seq").asInt()).isEqualTo(atEnd.seq());
        assertThat(note.get("key").asText()).isEqualTo(atEnd.keyId());
    }
}
