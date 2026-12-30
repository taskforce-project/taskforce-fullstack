package com.taskforce.tf_api.core.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.taskforce.tf_api.core.dto.request.RunnerApprovalRequest;
import com.taskforce.tf_api.core.dto.response.DeliveryRunActivityResponse;
import com.taskforce.tf_api.core.dto.response.RunnerApprovalResponse;
import com.taskforce.tf_api.core.enums.DeliveryApprovalStatus;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.enums.RuleScope;
import com.taskforce.tf_api.core.enums.WorkspaceRole;
import com.taskforce.tf_api.core.harness.rules.HarnessRulesService;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.DeliveryRunApproval;
import com.taskforce.tf_api.core.model.HarnessRuleSet;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.model.WorkspaceMember;
import com.taskforce.tf_api.core.repository.DeliveryRunApprovalRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunApprovalSignatureRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunEventRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.HarnessRuleSetRepository;
import com.taskforce.tf_api.core.repository.ProjectMemberRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.service.NotificationService;
import com.taskforce.tf_api.core.service.ProjectVisibilityGuard;
import com.taskforce.tf_api.core.service.TestPersonIds;
import com.taskforce.tf_api.core.service.brain.BrainAccessGuard;
import com.taskforce.tf_api.core.service.rules.RuleApprovers;

/**
 * Une livraison, un accord (B2) : la poussée qu'une pull request suivra s'accorde avec elle, telle qu'elle partira. Le
 * serveur garde la pull request montrée et son empreinte ; la demande de la pull request qui cite l'accord passe sans carte
 * quand tout ce que la personne a accordé tient, une fois, pour ce run, tant qu'il tourne ; sinon elle s'ouvre comme une
 * autre demande.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("Une livraison, un accord")
class DeliveryAgreementTest {

    static final String BRANCH = "tf/web-12-fix-r42";
    static final String HEAD = "a".repeat(40);

    @Mock private DeliveryRunRepository runRepository;
    @Mock private DeliveryRunEventRepository eventRepository;
    @Mock private DeliveryRunApprovalRepository approvalRepository;
    @Mock private UserRepository userRepository;
    @Mock private ProjectVisibilityGuard visibilityGuard;
    @Mock private BrainAccessGuard access;
    @Mock private NotificationService notificationService;
    @Mock private MissionEvidenceService evidenceService;
    @Mock private HarnessRuleSetRepository ruleSets;
    @Mock private WorkspaceMemberRepository members;
    @Mock private ProjectMemberRepository projectMembers;
    @Mock private DeliveryRunApprovalSignatureRepository signatures;
    @Mock private ProjectDeliveryFeed feed;

    private DeliveryActivityService service;
    private DeliveryRun run;
    private User delegator;
    private Workspace workspace;
    private final List<DeliveryRunApproval> saved = new ArrayList<>();

    @BeforeEach
    void setUp() {
        LocalRunnerSettings settings = new LocalRunnerSettings(true, "delivery-runner", "tf-runner-", "tf_runner_owner", 120, 10, 15, 10);
        service = new DeliveryActivityService(runRepository, eventRepository, approvalRepository, userRepository,
            visibilityGuard, access, notificationService, settings, evidenceService, new HarnessRulesService(ruleSets, members, TestPersonIds.inMemory()),
            new RuleApprovers(members, projectMembers), signatures, members, feed);
        delegator = User.builder().id(7L).email("ada@example.com").displayName("Ada").build();
        workspace = Workspace.builder().id(3L).slug("acme").owner(delegator).build();
        Project project = Project.builder().id(12L).identifier("WEB").workspace(workspace).repoFullName("acme/web").build();
        Issue issue = Issue.builder().id(55L).sequenceNumber(12).title("Fix").project(project).build();
        run = DeliveryRun.builder().id(100L).issue(issue).providerKey("claude-code").status(DeliveryRunStatus.RUNNING)
            .startedBy(delegator).build();
        lenient().when(runRepository.findById(100L)).thenReturn(Optional.of(run));
        lenient().when(approvalRepository.save(any())).thenAnswer(inv -> {
            DeliveryRunApproval approval = inv.getArgument(0);
            if (approval.getId() == null) approval.setId(30L + saved.size() + 1);
            if (approval.getCreatedAt() == null) approval.setCreatedAt(LocalDateTime.now());
            if (!saved.contains(approval)) saved.add(approval);
            return approval;
        });
        WorkspaceMember member = WorkspaceMember.builder().workspace(workspace).user(delegator).role(WorkspaceRole.OWNER).build();
        lenient().when(members.findByWorkspaceId(3L)).thenReturn(List.of(member));
        lenient().when(members.findByWorkspaceIdAndUserId(3L, 7L)).thenReturn(Optional.of(member));
        lenient().when(userRepository.getReferenceById(7L)).thenReturn(delegator);
        lenient().when(evidenceService.person(any(), any())).thenAnswer(inv -> {
            User user = inv.getArgument(1);
            return new MissionEvidenceService.Actor("person", user == null ? "unknown" : "person:" + user.getId());
        });
        lenient().when(evidenceService.ref(anyLong(), anyString(), any()))
            .thenAnswer(inv -> Map.of("ref", inv.getArgument(1)));
        // L'espace demande la poussée et la pull request, sur un dépôt privé aussi.
        workspaceRules(rule("ask-push", Map.of("action", "git.push"), null), rule("ask-pr", Map.of("action", "pr.open"), null));
    }

    private static Map<String, Object> rule(String id, Map<String, Object> when, Map<String, Object> require) {
        Map<String, Object> rule = new LinkedHashMap<>();
        rule.put("id", id);
        rule.put("when", when);
        rule.put("class", "irreversible");
        rule.put("effect", "ask");
        rule.put("owner", "ada@example.com");
        rule.put("reason", "We read what leaves.");
        rule.put("review", "2027-05-11");
        if (require != null) rule.put("require", require);
        return rule;
    }

    @SafeVarargs
    private void workspaceRules(Map<String, Object>... rules) {
        lenient().when(ruleSets.findByWorkspaceIdOrderByVersionDesc(3L)).thenReturn(List.of(HarnessRuleSet.builder().workspace(workspace)
            .version(2).scope(RuleScope.WORKSPACE).rules(List.of(rules)).digest("sha256:" + "c".repeat(64))
            .createdAt(LocalDateTime.now()).build()));
    }

    private static Map<String, String> facts(String action, String visibility) {
        Map<String, String> facts = new LinkedHashMap<>();
        facts.put("action", action);
        facts.put("branch", BRANCH);
        if (visibility != null) facts.put("repoVisibility", visibility);
        return facts;
    }

    private static RunnerApprovalRequest.Delivery delivery(String body) {
        return delivery(body, "acme/web");
    }

    /** Les commits de la pull request : celui de l'agent, puis celui de TaskForce au même message. */
    static final List<RunnerApprovalRequest.Commit> COMMITS = List.of(new RunnerApprovalRequest.Commit("b".repeat(40), "WEB-12: Fix\n\nThe footer links."),
        new RunnerApprovalRequest.Commit(HEAD, "WEB-12: Fix\n\nThe footer links."));

    private static RunnerApprovalRequest.Delivery delivery(String body, String repo) {
        return new RunnerApprovalRequest.Delivery("WEB-12: Fix", body, HEAD, "main", repo, COMMITS);
    }

    private RunnerApprovalRequest push(RunnerApprovalRequest.Delivery delivery) {
        return push(delivery, "private");
    }

    private RunnerApprovalRequest push(RunnerApprovalRequest.Delivery delivery, String visibility) {
        return new RunnerApprovalRequest("git push", "Push the branch and open a pull request", "runner", "git.push", "ask-push",
            "We read what leaves.", List.of(facts("git.push", visibility)), null, null,
            delivery == null ? null : List.of("pr.open"), delivery, null);
    }

    private RunnerApprovalRequest pullRequest(Long coveredBy, Map<String, String> facts, String body) {
        return pullRequest(coveredBy, facts, delivery(body));
    }

    private RunnerApprovalRequest pullRequest(Long coveredBy, Map<String, String> facts, RunnerApprovalRequest.Delivery delivery) {
        return new RunnerApprovalRequest("gh pr create", "Open a pull request", "runner", "pr.open", "ask-pr", "We read what leaves.",
            List.of(facts), null, null, null, delivery, coveredBy);
    }

    /** La poussée demandée, puis accordée avec le choix de la personne. */
    private DeliveryRunApproval agreed(String choice) {
        return agreed(choice, "private");
    }

    private DeliveryRunApproval agreed(String choice, String visibility) {
        service.openApproval(run, "git push", "Push the branch and open a pull request", true, push(delivery("Done."), visibility));
        DeliveryRunApproval agreement = saved.getLast();
        when(approvalRepository.findByIdAndRunIdForUpdate(agreement.getId(), 100L)).thenReturn(Optional.of(agreement));
        service.decide("acme", 100L, agreement.getId(), true, true, null, choice, 7L);
        return agreement;
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> evidence(String type) {
        ArgumentCaptor<Map<String, Object>> data = ArgumentCaptor.forClass(Map.class);
        verify(evidenceService, org.mockito.Mockito.atLeastOnce()).append(eq(run), eq(type), any(), data.capture());
        return data.getAllValues();
    }

    @Test
    @DisplayName("la poussée garde la pull request montrée, son empreinte calculée sur ce que le serveur garde")
    void the_push_keeps_the_pull_request_it_shows() {
        RunnerApprovalResponse response = service.openApproval(run, "git push", "Push the branch and open a pull request", true,
            push(delivery("Done.\u0000")));

        DeliveryRunApproval approval = saved.getLast();
        assertThat(response.status()).isEqualTo("PENDING");
        assertThat(approval.coversPullRequest()).isTrue();
        DeliveryRunApproval.Delivery kept = approval.getDelivery();
        assertThat(kept.title()).isEqualTo("WEB-12: Fix");
        assertThat(kept.visibility()).isEqualTo("private");
        assertThat(kept.facts()).containsEntry("action", "git.push").containsEntry("actor", "agent");
        assertThat(kept.commits()).extracting(DeliveryRunApproval.Commit::sha).containsExactly("b".repeat(40), HEAD);
        assertThat(kept.digest()).isEqualTo(DeliveryAgreements.digest(kept.title(), kept.body(), HEAD, "main", "acme/web", kept.commits(), null))
            .startsWith("sha256:").isNotEqualTo(DeliveryAgreements.digest(kept.title(), kept.body(), HEAD, "main", "acme/web", null, null))
            .isNotEqualTo(DeliveryAgreements.digest(kept.title(), kept.body(), HEAD, "main", "acme/web", kept.commits(), 3));
        Map<String, Object> asked = evidence("action.decided").getLast();
        assertThat(asked).containsEntry("covers", List.of("pr.open"));
        assertThat((Map<String, Object>) asked.get("delivery")).containsEntry("head", HEAD).containsEntry("base", "main")
            .containsEntry("repo", "acme/web").containsEntry("visibility", "private")
            .containsEntry("title", Map.of("ref", "pr.title")).containsEntry("body", Map.of("ref", "pr.body"))
            .containsEntry("commits", List.of("b".repeat(40), HEAD)).containsEntry("messages", Map.of("ref", "pr.commits"))
            .doesNotContainKey("files");
        // Un seul texte pour les messages : deux commits au même message gardent chacun le sien.
        verify(evidenceService).ref(100L, "pr.commits", "commit " + "b".repeat(40) + "\n\nWEB-12: Fix\n\nThe footer links.\n\ncommit " + HEAD
            + "\n\nWEB-12: Fix\n\nThe footer links.");
        verify(notificationService).notifyAgentApproval(run.getIssue(), delegator, "git push", "Push the branch and open a pull request", true);

        when(approvalRepository.findByRunIdOrderByCreatedAtAsc(100L)).thenReturn(List.copyOf(saved));
        DeliveryRunActivityResponse.Approval view = service.activity("acme", 100L, 0, 7L).approvals().getLast();
        assertThat(view.coversPullRequest()).isTrue();
        assertThat(view.delivery().body()).isEqualTo(kept.body());
        assertThat(view.delivery().head()).isEqualTo(HEAD);
        assertThat(view.delivery().commits()).extracting(DeliveryRunActivityResponse.Commit::message)
            .containsExactly("WEB-12: Fix\n\nThe footer links.", "WEB-12: Fix\n\nThe footer links.");
        // La branche que la poussée envoie, telle que ses faits la disent : la carte dit d'où vers où.
        assertThat(view.delivery().branch()).isEqualTo(BRANCH);
    }

    @Test
    @SuppressWarnings("unchecked")
    @DisplayName("le nombre de fichiers que la carte dit en tête est couvert : un autre, et la pull request se demande")
    void the_number_of_files_is_covered() {
        RunnerApprovalRequest.Delivery three = new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", COMMITS, 3);
        service.openApproval(run, "git push", "Push the branch and open a pull request", true, push(three));
        DeliveryRunApproval agreement = saved.getLast();
        // Le dossier garde le nombre que la carte a dit : le vérificateur le compare comme le reste de la pull request.
        assertThat((Map<String, Object>) evidence("action.decided").getLast().get("delivery")).containsEntry("files", 3);
        when(approvalRepository.findByIdAndRunIdForUpdate(agreement.getId(), 100L)).thenReturn(Optional.of(agreement));
        service.decide("acme", 100L, agreement.getId(), true, true, null, DeliveryRunApproval.PUSH_AND_OPEN, 7L);

        RunnerApprovalRequest.Delivery four = new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", COMMITS, 4);
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), four)).status()).isEqualTo("PENDING");
        assertThat(card(saved.getLast()).notCovered().reason()).isEqualTo("changed");
        assertThat(agreement.getUsedAt()).isNull();

        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), three)).status()).isEqualTo("ALLOWED");
    }

    @Test
    @SuppressWarnings("unchecked")
    @DisplayName("des fichiers que le runner n'a pas pu compter : la carte et le dossier le disent, et l'accord le couvre")
    void files_the_runner_could_not_count_are_said_and_covered() {
        RunnerApprovalRequest.Delivery uncounted = new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", COMMITS,
            null, true);
        service.openApproval(run, "git push", "Push the branch and open a pull request", true, push(uncounted));
        DeliveryRunApproval agreement = saved.getLast();
        assertThat(card(agreement).delivery().filesUnknown()).isTrue();
        assertThat(card(agreement).delivery().files()).isNull();
        Map<String, Object> said = (Map<String, Object>) evidence("action.decided").getLast().get("delivery");
        assertThat(said).containsEntry("filesUnknown", true).doesNotContainKey("files");
        when(approvalRepository.findByIdAndRunIdForUpdate(agreement.getId(), 100L)).thenReturn(Optional.of(agreement));
        service.decide("acme", 100L, agreement.getId(), true, true, null, DeliveryRunApproval.PUSH_AND_OPEN, 7L);

        // Une carte qui dit un nombre n'est plus celle que la personne a lue : la pull request se demande.
        RunnerApprovalRequest.Delivery counted = new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", COMMITS, 3);
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), counted)).status()).isEqualTo("PENDING");
        assertThat(card(saved.getLast()).notCovered().reason()).isEqualTo("changed");
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), uncounted)).status()).isEqualTo("ALLOWED");
    }

    @Test
    @DisplayName("l'empreinte d'une pull request ne change pas pour un runner qui ne dit rien de ses fichiers non comptés")
    void the_digest_of_an_older_card_stays() {
        List<DeliveryRunApproval.Commit> commits = List.of(new DeliveryRunApproval.Commit(HEAD, "WEB-12: Fix"));
        String older = DeliveryAgreements.digest("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", commits, 3);
        assertThat(DeliveryAgreements.digest("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", commits, 3, false)).isEqualTo(older);
        assertThat(DeliveryAgreements.digest("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", commits, null, true)).isNotEqualTo(
            DeliveryAgreements.digest("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", commits, null, null));
    }

    @Test
    @DisplayName("une pull request qui se demande seule garde le titre et le corps qu'elle montre, sans commits")
    void a_pull_request_asked_alone_shows_its_text() {
        RunnerApprovalRequest.Delivery alone = new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", List.of());
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(null, facts("pr.open", "private"), alone)).status()).isEqualTo("PENDING");
        DeliveryRunActivityResponse.Approval view = card(saved.getLast());
        assertThat(view.delivery().title()).isEqualTo("WEB-12: Fix");
        assertThat(view.delivery().body()).isEqualTo("Done.");
        assertThat(view.delivery().commits()).isEmpty();
        assertThat(view.coversPullRequest()).isFalse();
        assertThat(view.unshownCommits()).isNull();

        // Après une poussée dont les commits ne tenaient pas sur la carte, elle dit combien partent ; avec ses commits, non.
        service.openApproval(run, "gh pr create", "Open a pull request", true, new RunnerApprovalRequest("gh pr create",
            "Open a pull request", "runner", "pr.open", "ask-pr", "We read what leaves.", List.of(facts("pr.open", "private")), null, null,
            null, alone, null, 140));
        assertThat(card(saved.getLast()).unshownCommits()).isEqualTo(140);
        service.openApproval(run, "gh pr create", "Open a pull request", true, new RunnerApprovalRequest("gh pr create",
            "Open a pull request", "runner", "pr.open", "ask-pr", "We read what leaves.", List.of(facts("pr.open", "private")), null, null,
            null, new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", COMMITS), null, 140));
        assertThat(card(saved.getLast()).unshownCommits()).isNull();
    }

    @Test
    @DisplayName("une poussée qui ne dit pas ses commits, ou trop long à lire, ne donne pas d'accord unique")
    void a_push_without_its_commits_offers_no_agreement() {
        service.openApproval(run, "git push", "Push the branch and open a pull request", true,
            push(new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web")));
        assertThat(saved.getLast().coversPullRequest()).isFalse();

        String long1 = "x".repeat(DeliveryAgreements.MAX_COMMIT_TEXT / 2);
        service.openApproval(run, "git push", "Push the branch and open a pull request", true,
            push(new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", List.of(
                new RunnerApprovalRequest.Commit("b".repeat(40), long1), new RunnerApprovalRequest.Commit(HEAD, long1 + "y")))));
        assertThat(saved.getLast().coversPullRequest()).isFalse();
    }

    @Test
    @DisplayName("une poussée dont les commits ne tiennent pas sur la carte dit combien partent, et le nombre de fichiers se lit")
    void a_push_says_how_many_commits_the_card_does_not_show() {
        service.openApproval(run, "git push", "Push the branch", true, new RunnerApprovalRequest("git push", "Push the branch",
            "runner", "git.push", "ask-push", "We read what leaves.", List.of(facts("git.push", "private")), null, null, null,
            null, null, 140));
        assertThat(card(saved.getLast()).unshownCommits()).isEqualTo(140);

        // Une demande d'une autre action ne le garde pas.
        service.openApproval(run, "Bash", "ls", false, new RunnerApprovalRequest("Bash", "ls", "agent", "shell", null, null,
            List.of(Map.of("action", "shell", "command", "ls")), null, null, null, null, null, 140));
        assertThat(card(saved.getLast()).unshownCommits()).isNull();

        service.openApproval(run, "git push", "Push the branch and open a pull request", true,
            push(new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web", COMMITS, 3)));
        assertThat(card(saved.getLast()).delivery().files()).isEqualTo(3);
    }

    @Test
    @DisplayName("d'autres commits que ceux que la personne a lus : la pull request se demande")
    void other_commits_are_not_covered() {
        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN);

        RunnerApprovalRequest.Delivery other = new RunnerApprovalRequest.Delivery("WEB-12: Fix", "Done.", HEAD, "main", "acme/web",
            List.of(new RunnerApprovalRequest.Commit(HEAD, "WEB-12: Fix\n\nFixes #3")));
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), other)).status()).isEqualTo("PENDING");
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("the pull request is not the one the person approved");
        assertThat(card(saved.getLast()).notCovered().reason()).isEqualTo("changed");
    }

    @Test
    @DisplayName("un accord donné il y a plus de quinze minutes ne couvre plus la pull request")
    void an_old_approval_no_longer_covers() {
        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN);
        RunnerApprovalRequest opening = pullRequest(agreement.getId(), facts("pr.open", "private"), "Done.");
        LocalDateTime decided = agreement.getDecidedAt();

        assertThat(DeliveryAgreements.refused(run, agreement, opening, List.of(facts("pr.open", "private")), null,
            decided.plus(DeliveryAgreements.WINDOW).plusSeconds(1))).isEqualTo("the person approved it more than 15 minutes ago");
        assertThat(DeliveryAgreements.refused(run, agreement, opening, List.of(facts("pr.open", "private")), null,
            decided.plus(DeliveryAgreements.WINDOW))).isNotEqualTo("the person approved it more than 15 minutes ago");

        agreement.setDecidedAt(LocalDateTime.now().minusMinutes(16));
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true, opening).status()).isEqualTo("PENDING");
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("the person approved it more than 15 minutes ago");
        assertThat(agreement.getUsedAt()).isNull();

        // La carte qui se redemande dit pourquoi : la raison, l'heure de l'accord, la visibilité que la personne a vue.
        DeliveryRunActivityResponse.Approval card = card(saved.getLast());
        assertThat(card.notCovered()).isEqualTo(new DeliveryRunActivityResponse.NotCovered("late", agreement.getDecidedAt(), "private"));
        assertThat(card(agreement).notCovered()).isNull();
    }

    /** La demande telle que la vue de la mission la lit. */
    private DeliveryRunActivityResponse.Approval card(DeliveryRunApproval approval) {
        lenient().when(approvalRepository.findByRunIdOrderByCreatedAtAsc(100L)).thenReturn(List.copyOf(saved));
        for (DeliveryRunApproval one : saved) {
            lenient().when(approvalRepository.findByIdAndRunId(one.getId(), 100L)).thenReturn(Optional.of(one));
        }
        return service.activity("acme", 100L, 0, 7L).approvals().stream().filter(a -> a.id().equals(approval.getId()))
            .findFirst().orElseThrow();
    }

    @Test
    @DisplayName("« Push and open » : le choix entre au dossier, l'accord vaut une fois, et le runner le lit")
    void push_and_open_is_kept() {
        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN);

        assertThat(agreement.getStatus()).isEqualTo(DeliveryApprovalStatus.ALLOWED);
        assertThat(agreement.getChoice()).isEqualTo("PUSH_AND_OPEN");
        assertThat(agreement.getScope()).isEqualTo("ONCE");
        assertThat(evidence("human.decision").getLast()).containsEntry("choice", "PUSH_AND_OPEN");
        when(approvalRepository.findByIdAndRunId(agreement.getId(), 100L)).thenReturn(Optional.of(agreement));
        assertThat(service.approvalStatus(run, agreement.getId()).choice()).isEqualTo("PUSH_AND_OPEN");
    }

    @Test
    @DisplayName("un accord sans choix, donné là où la pull request ne se lit pas en entier, vaut la poussée seule")
    void an_allow_without_a_choice_pushes_only() {
        DeliveryRunApproval agreement = agreed(null);

        assertThat(agreement.getChoice()).isEqualTo("PUSH_ONLY");
        assertThat(evidence("human.decision").getLast()).containsEntry("choice", "PUSH_ONLY");
        when(approvalRepository.findByIdAndRunId(agreement.getId(), 100L)).thenReturn(Optional.of(agreement));
        assertThat(service.approvalStatus(run, agreement.getId()).choice()).isEqualTo("PUSH_ONLY");
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), "Done.")).status()).isEqualTo("PENDING");
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("the person did not approve the pull request with the push");
    }

    @Test
    @DisplayName("la pull request que l'accord couvre passe sans carte, au nom de la personne, et l'accord ne sert qu'une fois")
    void the_covered_pull_request_needs_no_card() {
        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN);
        org.mockito.Mockito.clearInvocations(notificationService);

        RunnerApprovalResponse response = service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), "Done."));

        assertThat(response.status()).isEqualTo("ALLOWED");
        DeliveryRunApproval covered = saved.getLast();
        assertThat(covered.getCoveredBy()).isEqualTo(agreement.getId());
        assertThat(covered.getDecidedBy()).isEqualTo(delegator);
        assertThat(covered.getAction()).isEqualTo("pr.open");
        assertThat(agreement.getUsedAt()).isNotNull();
        verify(notificationService, never()).notifyAgentApproval(any(), any(), anyString(), anyString(), anyBoolean());
        Map<String, Object> decided = evidence("action.decided").getLast();
        assertThat(decided).containsEntry("coveredBy", agreement.getId()).containsEntry("effect", "allow");

        // Une seconde fois : l'accord a servi, la demande s'ouvre comme une autre, et le dossier dit pourquoi.
        RunnerApprovalResponse again = service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), "Done."));
        assertThat(again.status()).isEqualTo("PENDING");
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("the approval already covered a pull request");
    }

    @Test
    @DisplayName("une autre pull request que celle accordée s'ouvre comme une autre demande")
    void another_pull_request_is_not_covered() {
        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN);

        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), "Done, and more.")).status()).isEqualTo("PENDING");
        assertThat(agreement.getUsedAt()).isNull();
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("the pull request is not the one the person approved");
        DeliveryRunApproval asked = saved.getLast();
        assertThat(asked.getDelivery().body()).isEqualTo("Done, and more.");
        assertThat(asked.coversPullRequest()).isFalse();
    }

    @Test
    @DisplayName("des faits qui ont changé (la visibilité relue) ne sont plus ceux que la personne a accordés")
    void changed_facts_are_not_covered() {
        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN);

        Map<String, String> other = facts("pr.open", "private");
        other.put("branch", "tf/web-12-other");
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), other, "Done.")).status()).isEqualTo("PENDING");
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("the pull request is not judged on the facts of the push");
    }

    @Test
    @DisplayName("un dépôt public est couvert à la visibilité que la personne a vue")
    void a_public_repository_is_covered_at_the_visibility_shown() {
        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN, "public");
        assertThat(agreement.coversPullRequest()).isTrue();
        assertThat(agreement.getDelivery().visibility()).isEqualTo("public");

        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "public"), "Done.")).status()).isEqualTo("ALLOWED");
    }

    @Test
    @DisplayName("une visibilité qui change entre l'accord et la pull request redemande")
    void a_changed_visibility_asks_again() {
        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN, "private");

        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "public"), "Done.")).status()).isEqualTo("PENDING");
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("the visibility of the repository is not the one the person saw");
        assertThat(card(saved.getLast()).notCovered()).extracting(DeliveryRunActivityResponse.NotCovered::reason,
            DeliveryRunActivityResponse.NotCovered::allowedVisibility).containsExactly("visibility", "private");
    }

    @Test
    @DisplayName("une visibilité inconnue, interne ou autre, ne donne pas d'accord unique")
    void an_unknown_visibility_never_covers() {
        for (String visibility : java.util.Arrays.asList(null, "internal", "unknown")) {
            service.openApproval(run, "git push", "Push the branch and open a pull request", true, push(delivery("Done."), visibility));
            assertThat(saved.getLast().coversPullRequest()).as(String.valueOf(visibility)).isFalse();
        }
    }

    @Test
    @DisplayName("une pull request sur un autre dépôt que celui du projet n'est jamais couverte")
    void another_repository_never_covers() {
        service.openApproval(run, "git push", "Push the branch and open a pull request", true, push(delivery("Done.", "acme/other")));
        assertThat(saved.getLast().coversPullRequest()).isFalse();

        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN);
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(agreement.getId(), facts("pr.open", "private"), delivery("Done.", "acme/other"))).status()).isEqualTo("PENDING");
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("the pull request is not on the repository of the project");
    }

    @Test
    @DisplayName("une pull request que les règles demandent à d'autres personnes, ou à deux signatures, ne donne pas d'accord unique")
    void a_pull_request_asked_of_others_offers_no_agreement() {
        for (Map<String, Object> require : List.<Map<String, Object>>of(Map.of("signatures", 2), Map.of("approvers", List.of("role:admin")))) {
            workspaceRules(rule("ask-push", Map.of("action", "git.push"), null), rule("ask-pr", Map.of("action", "pr.open"), require));
            service.openApproval(run, "git push", "Push the branch and open a pull request", true, push(delivery("Done.")));
            assertThat(saved.getLast().coversPullRequest()).as(require.toString()).isFalse();
        }
    }

    @Test
    @DisplayName("des règles qui refusent la pull request sur ce dépôt ne donnent pas d'accord unique")
    void rules_that_refuse_the_pull_request_offer_no_agreement() {
        Map<String, Object> deny = rule("deny-pr", Map.of("action", "pr.open"), null);
        deny.put("effect", "deny");
        workspaceRules(rule("ask-push", Map.of("action", "git.push"), null), deny);

        service.openApproval(run, "git push", "Push the branch and open a pull request", true, push(delivery("Done.")));
        assertThat(saved.getLast().coversPullRequest()).isFalse();
    }

    @Test
    @DisplayName("« Push only », une mission finie, un accord d'un autre run : rien n'est couvert")
    void nothing_else_covers() {
        DeliveryRunApproval pushOnly = agreed(DeliveryRunApproval.PUSH_ONLY);
        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(pushOnly.getId(), facts("pr.open", "private"), "Done.")).status()).isEqualTo("PENDING");
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("the person did not approve the pull request with the push");
        // « Push only » : la personne attend cette carte, elle n'a rien à se faire redire.
        assertThat(card(saved.getLast()).notCovered()).isNull();

        assertThat(service.openApproval(run, "gh pr create", "Open a pull request", true,
            pullRequest(999L, facts("pr.open", "private"), "Done.")).status()).isEqualTo("PENDING");
        assertThat(evidence("action.decided").getLast().get("notCovered").toString())
            .contains("no such approval in this mission");
    }

    @Test
    @DisplayName("une mission qui ne tourne plus ne couvre plus sa pull request")
    void an_ended_mission_covers_nothing() {
        DeliveryRunApproval agreement = agreed(DeliveryRunApproval.PUSH_AND_OPEN);
        run.setStatus(DeliveryRunStatus.DONE);

        assertThat(DeliveryAgreements.refused(run, agreement, pullRequest(agreement.getId(), facts("pr.open", "private"), "Done."),
            List.of(facts("pr.open", "private")), null, LocalDateTime.now())).isEqualTo("the mission has ended");
    }

    @Test
    @DisplayName("une poussée que d'autres personnes accordent ne couvre pas la pull request")
    void a_push_with_obligations_does_not_cover() {
        workspaceRules(rule("ask-push", Map.of("action", "git.push"), Map.of("approvers", List.of("role:admin"))),
            rule("ask-pr", Map.of("action", "pr.open"), null));

        service.openApproval(run, "git push", "Push the branch and open a pull request", true, push(delivery("Done.")));

        assertThat(saved.getLast().coversPullRequest()).isFalse();
        assertThat(evidence("action.decided").getLast()).doesNotContainKey("covers");
    }

    @Test
    @DisplayName("une demande d'un runner d'avant ne porte ni pull request ni accord")
    void an_older_runner_asks_as_before() {
        service.openApproval(run, "git push", "Push the branch", true, push(null));

        DeliveryRunApproval approval = saved.getLast();
        assertThat(approval.coversPullRequest()).isFalse();
        assertThat(approval.getDelivery()).isNull();
        when(approvalRepository.findByIdAndRunIdForUpdate(approval.getId(), 100L)).thenReturn(Optional.of(approval));
        service.decide("acme", 100L, approval.getId(), true, false, null, "PUSH_AND_OPEN", 7L);
        assertThat(approval.getChoice()).isNull();
    }
}
