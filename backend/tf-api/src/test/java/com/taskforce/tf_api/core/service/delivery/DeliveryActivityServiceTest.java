package com.taskforce.tf_api.core.service.delivery;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.taskforce.tf_api.core.dto.request.RunnerApprovalRequest;
import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.dto.response.DeliveryOpenApprovalResponse;
import com.taskforce.tf_api.core.dto.response.DeliveryRunActivityResponse;
import com.taskforce.tf_api.core.dto.response.RunnerApprovalResponse;
import com.taskforce.tf_api.core.enums.DeliveryApprovalStatus;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.DeliveryRunApproval;
import com.taskforce.tf_api.core.model.DeliveryRunEvent;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.DeliveryRunApprovalRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunEventRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.NotificationService;
import com.taskforce.tf_api.core.service.ProjectVisibilityGuard;
import com.taskforce.tf_api.core.service.brain.BrainAccessGuard;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ForbiddenException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Activité d'un run (OSS-5.3, OSS-5.4) : chronologie bornée et ordonnée, demandes de validation qui expirent, et une
 * décision réservée à la personne qui a délégué.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("DeliveryActivityService")
class DeliveryActivityServiceTest {

    @Mock private DeliveryRunRepository runRepository;
    @Mock private DeliveryRunEventRepository eventRepository;
    @Mock private DeliveryRunApprovalRepository approvalRepository;
    @Mock private UserRepository userRepository;
    @Mock private ProjectVisibilityGuard visibilityGuard;
    @Mock private BrainAccessGuard access;
    @Mock private NotificationService notificationService;
    @Mock private MissionEvidenceService evidenceService;
    @Mock private com.taskforce.tf_api.core.repository.HarnessRuleSetRepository ruleSets;
    @Mock private com.taskforce.tf_api.core.repository.WorkspaceMemberRepository members;
    @Mock private com.taskforce.tf_api.core.repository.ProjectMemberRepository projectMembers;
    @Mock private com.taskforce.tf_api.core.repository.DeliveryRunApprovalSignatureRepository signatures;
    @Mock private ProjectDeliveryFeed feed;

    private DeliveryActivityService service;
    private User delegator;
    private User teammate;
    private DeliveryRun run;

    @BeforeEach
    void setUp() {
        LocalRunnerSettings settings = new LocalRunnerSettings(true, "delivery-runner", "tf-runner-", "tf_runner_owner", 120, 10, 15, 10);
        service = new DeliveryActivityService(runRepository, eventRepository, approvalRepository, userRepository,
            visibilityGuard, access, notificationService, settings, evidenceService,
            new com.taskforce.tf_api.core.harness.rules.HarnessRulesService(ruleSets, members, com.taskforce.tf_api.core.service.TestPersonIds.inMemory()),
            new com.taskforce.tf_api.core.service.rules.RuleApprovers(members, projectMembers), signatures, members, feed);
        delegator = User.builder().id(7L).email("ada@taskforce.dev").displayName("Ada").build();
        teammate = User.builder().id(8L).email("linus@taskforce.dev").build();
        Workspace workspace = Workspace.builder().slug("acme").build();
        Project project = Project.builder().id(12L).workspace(workspace).build();
        Issue issue = Issue.builder().id(55L).title("Fix the footer").project(project).build();
        run = DeliveryRun.builder().id(100L).issue(issue).providerKey("claude-code").status(DeliveryRunStatus.RUNNING)
            .startedBy(delegator).build();
        lenient().when(runRepository.findById(100L)).thenReturn(Optional.of(run));
        lenient().when(approvalRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        // Le dossier reçoit chaque événement neuf (le détail, MissionEvidenceServiceTest) ; un doublon renvoyé n'y entre pas.
        lenient().when(evidenceService.runnerEvent(any(), any())).thenReturn(true);
        // Le dossier nomme une personne par son identifiant opaque (R159, M6 ; le détail, MissionEvidenceServiceTest).
        lenient().when(evidenceService.person(any(), any())).thenAnswer(inv -> {
            User user = inv.getArgument(1);
            return new MissionEvidenceService.Actor("person", user == null ? "unknown" : "person:" + user.getId());
        });
        // Par défaut, la lecture qui trouve une demande échue est la seule : c'est elle qui la clôt.
        lenient().when(approvalRepository.expireIfPending(any(), any(), eq(DeliveryApprovalStatus.PENDING),
            eq(DeliveryApprovalStatus.EXPIRED))).thenReturn(1);
    }

    // --------------------------------------------------------------------- chronologie

    @Test
    void events_follow_the_last_sequence_number_and_are_clipped() {
        when(eventRepository.maxSeq(100L)).thenReturn(4);

        service.appendEvents(run, List.of(
            new RunnerEventsRequest.Event("tool", "  ", "npm test"),
            new RunnerEventsRequest.Event("text", null, "x".repeat(3000))));

        ArgumentCaptor<DeliveryRunEvent> saved = ArgumentCaptor.forClass(DeliveryRunEvent.class);
        verify(eventRepository, org.mockito.Mockito.times(2)).save(saved.capture());
        assertThat(saved.getAllValues()).extracting(DeliveryRunEvent::getSeq).containsExactly(5, 6);
        assertThat(saved.getAllValues().get(0).getTool()).isNull();
        assertThat(saved.getAllValues().get(1).getText()).hasSize(DeliveryActivityService.MAX_TEXT).endsWith("...");
    }

    @Test
    void events_beyond_the_timeline_cap_still_reach_the_evidence() {
        when(eventRepository.maxSeq(100L)).thenReturn(DeliveryActivityService.MAX_EVENTS_PER_RUN - 1);
        List<RunnerEventsRequest.Event> batch = new ArrayList<>();
        for (int i = 0; i < 5; i++) batch.add(new RunnerEventsRequest.Event("text", null, "e" + i));

        service.appendEvents(run, batch);

        verify(eventRepository, org.mockito.Mockito.times(1)).save(any());
        verify(evidenceService, org.mockito.Mockito.times(5)).runnerEvent(eq(run), any());
    }

    @Test
    void a_rule_decision_goes_to_the_evidence_only() {
        when(eventRepository.maxSeq(100L)).thenReturn(0);
        RunnerEventsRequest.Event decision = new RunnerEventsRequest.Event("decision", "Bash", "git push", "deny", "no-agent-push");

        service.appendEvents(run, List.of(decision));

        verify(eventRepository, never()).save(any());
        verify(evidenceService).runnerEvent(run, decision);
    }

    @org.junit.jupiter.params.ParameterizedTest(name = "{0} : au dossier seul, la chronologie montre déjà l'appel")
    @org.junit.jupiter.params.provider.ValueSource(strings = { "agent-started", "agent-ended", "done" })
    void the_work_tree_goes_to_the_evidence_only(String kind) {
        when(eventRepository.maxSeq(100L)).thenReturn(0);
        RunnerEventsRequest.Event event = new RunnerEventsRequest.Event(kind, null, "", null, null, 1, null, null, null, null, null, null,
            null, new RunnerEventsRequest.Work(3, 1));

        service.appendEvents(run, List.of(event));

        verify(eventRepository, never()).save(any());
        verify(evidenceService).runnerEvent(run, event);
    }

    @Test
    void an_approval_says_which_call_of_which_sub_agent_it_is_for() {
        service.openApproval(run, "Bash", "npm install", false, new RunnerApprovalRequest("Bash", "npm install", "agent", "shell", null, null,
            null, null, null, null, null, null, null, new RunnerEventsRequest.Work(9, 2)));

        ArgumentCaptor<Map<String, Object>> data = mapCaptor();
        verify(evidenceService).append(eq(run), eq("action.decided"), eq(MissionEvidenceService.Actor.SERVER), data.capture());
        assertThat(data.getValue()).containsEntry("call", 9).containsEntry("agent", 2);
    }

    @Test
    void the_brief_and_the_agent_s_start_go_to_the_evidence_only() {
        when(eventRepository.maxSeq(100L)).thenReturn(0);

        service.appendEvents(run, List.of(
            new RunnerEventsRequest.Event("brief", null, "The brief", null, null, 1, null, null, null, "You are working on...", null, null),
            new RunnerEventsRequest.Event("agent", null, "Claude Code 2.1.300", null, null, 2, null, null, null, null,
                new RunnerEventsRequest.Agent("2.1.300", "claude-sonnet-5", null, "anthropic"), null)));

        verify(eventRepository, never()).save(any());
        verify(evidenceService, org.mockito.Mockito.times(2)).runnerEvent(eq(run), any());
    }

    @Test
    void an_event_the_evidence_already_has_is_not_shown_twice() {
        when(eventRepository.maxSeq(100L)).thenReturn(0);
        when(evidenceService.runnerEvent(any(), any())).thenReturn(false);

        service.appendEvents(run, List.of(new RunnerEventsRequest.Event("tool", "Read", "README.md")));

        verify(eventRepository, never()).save(any());
        verify(feed, never()).step(any(), any());
    }

    @Test
    void the_runner_s_test_run_is_shown_and_kept() {
        run.setClaimedBy("tf-runner-ada");
        when(eventRepository.maxSeq(100L)).thenReturn(0);

        service.appendEvents(run, List.of(new RunnerEventsRequest.Event("test", "npm test", "passed in 42 s")));

        verify(eventRepository).save(any());
        verify(evidenceService).runnerEvent(eq(run), any());
    }

    @Test
    void an_exit_is_shown_and_kept() {
        run.setClaimedBy("tf-runner-ada");
        when(eventRepository.maxSeq(100L)).thenReturn(0);

        service.appendEvents(run, List.of(new RunnerEventsRequest.Event("exit", "git push", "allowed by the rule push-agent-branch-private", "allow", null)));

        verify(eventRepository).save(any());
        verify(evidenceService).runnerEvent(eq(run), any());
    }

    // --------------------------------------------------------------------- validations, côté runner

    @Test
    void opening_an_approval_notifies_the_delegator() {
        RunnerApprovalResponse response = service.openApproval(run, " Bash ", "npm install lodash");

        assertThat(response.status()).isEqualTo("PENDING");
        assertThat(response.expiresAt()).isBetween(LocalDateTime.now().plusMinutes(9), LocalDateTime.now().plusMinutes(11));
        verify(notificationService).notifyAgentApproval(run.getIssue(), delegator, "Bash", "npm install lodash", false);
    }

    @Test
    void a_request_of_taskforce_itself_says_so() {
        ArgumentCaptor<DeliveryRunApproval> saved = ArgumentCaptor.forClass(DeliveryRunApproval.class);

        service.openApproval(run, "git push", "Push the branch tf/web-1 to acme/web (visibility unknown)", true);

        verify(approvalRepository).save(saved.capture());
        assertThat(saved.getValue().getAskedBy()).isEqualTo("runner");
        verify(notificationService).notifyAgentApproval(run.getIssue(), delegator, "git push",
            "Push the branch tf/web-1 to acme/web (visibility unknown)", true);
    }

    @Test
    void an_approval_keeps_the_rule_that_asks_and_its_reason() {
        ArgumentCaptor<DeliveryRunApproval> saved = ArgumentCaptor.forClass(DeliveryRunApproval.class);

        service.openApproval(run, "WebSearch", "electron-updater progress", false, new RunnerApprovalRequest("WebSearch",
            "electron-updater progress", "agent", "web.search", " search-web ", "A web search sends its query out of the machine."));

        verify(approvalRepository).save(saved.capture());
        assertThat(saved.getValue().getAction()).isEqualTo("web.search");
        assertThat(saved.getValue().getRuleId()).isEqualTo("search-web");
        assertThat(saved.getValue().getRuleReason()).isEqualTo("A web search sends its query out of the machine.");
        ArgumentCaptor<Map<String, Object>> data = mapCaptor();
        verify(evidenceService).append(eq(run), eq("action.decided"), eq(MissionEvidenceService.Actor.SERVER), data.capture());
        assertThat(data.getValue()).containsEntry("action", "web.search").containsEntry("rule", "search-web")
            // R159, M6 : la personne à qui l'on demande entre par son identifiant, jamais par son courriel.
            .containsEntry("asked", "person:7");
        assertThat(data.getValue().toString()).doesNotContain("ada@taskforce.dev");
    }

    @Test
    void an_approval_keeps_the_text_as_sent_and_says_how_much_it_kept() {
        // Des espaces et un séparateur (U+001C) au bord : des caractères de la commande, jamais rognés (R159 de #567, L2).
        String summary = "  rm -rf build \u001c ";
        ArgumentCaptor<DeliveryRunApproval> saved = ArgumentCaptor.forClass(DeliveryRunApproval.class);

        RunnerApprovalResponse response = service.openApproval(run, "Bash", summary, false, new RunnerApprovalRequest("Bash", summary));

        verify(approvalRepository).save(saved.capture());
        assertThat(saved.getValue().getSummary()).isEqualTo(summary);
        assertThat(response.summaryLength()).isEqualTo(summary.length());
    }

    @Test
    void a_text_longer_than_a_request_keeps_is_cut_and_the_runner_learns_it() {
        // Le runner compare ce que la demande a gardé à ce qu'il a envoyé, et refuse l'action (R159 de #567, M3).
        String summary = "x".repeat(DeliveryActivityService.MAX_SUMMARY - 1) + "😀";

        RunnerApprovalResponse response = service.openApproval(run, "Bash", summary, false, null);

        // Jamais au milieu d'une paire de substitution.
        assertThat(response.summaryLength()).isEqualTo(DeliveryActivityService.MAX_SUMMARY - 1);
    }

    @Test
    void an_approval_keeps_the_whole_action_the_runner_sends() {
        // Une commande sur plusieurs lignes, aussi longue que la demande l'accepte : la personne lit tout ce qu'elle accorde.
        String head = "npm ci\nnpm run build\n";
        String summary = head + "x".repeat(DeliveryActivityService.MAX_SUMMARY - head.length());
        ArgumentCaptor<DeliveryRunApproval> saved = ArgumentCaptor.forClass(DeliveryRunApproval.class);

        service.openApproval(run, "Bash", summary, false, new RunnerApprovalRequest("Bash", summary));

        verify(approvalRepository).save(saved.capture());
        assertThat(saved.getValue().getSummary()).isEqualTo(summary).hasSize(DeliveryActivityService.MAX_SUMMARY);
        ArgumentCaptor<Map<String, Object>> data = mapCaptor();
        verify(evidenceService).append(eq(run), eq("action.decided"), eq(MissionEvidenceService.Actor.SERVER), data.capture());
        assertThat(data.getValue()).containsEntry("summary", summary);
        verify(notificationService).notifyAgentApproval(run.getIssue(), delegator, "Bash", summary, false);
    }

    @Test
    void an_older_runner_s_request_has_no_rule() {
        ArgumentCaptor<DeliveryRunApproval> saved = ArgumentCaptor.forClass(DeliveryRunApproval.class);

        service.openApproval(run, "Bash", "npm install lodash", false, new RunnerApprovalRequest("Bash", "npm install lodash", "agent", " ", " ", null));

        verify(approvalRepository).save(saved.capture());
        assertThat(saved.getValue().getAction()).isNull();
        assertThat(saved.getValue().getRuleId()).isNull();
    }

    @Test
    void a_pending_approval_past_its_deadline_expires_when_read() {
        DeliveryRunApproval approval = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().minusSeconds(1));
        when(approvalRepository.findByIdAndRunId(9L, 100L)).thenReturn(Optional.of(approval));

        assertThat(service.approvalStatus(run, 9L).status()).isEqualTo("EXPIRED");
        ArgumentCaptor<Map<String, Object>> data = mapCaptor();
        verify(evidenceService).append(eq(run), eq("action.decided"), eq(MissionEvidenceService.Actor.SERVER), data.capture());
        assertThat(data.getValue()).containsEntry("effect", "deny").containsEntry("reason", "No answer in time.");
    }

    @Test
    void a_due_request_is_closed_once_when_two_reads_cross() {
        // Deux lectures, deux transactions : chacune a sa copie de la même demande échue ; la base n'en clôt qu'une.
        DeliveryRunApproval first = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().minusSeconds(1));
        DeliveryRunApproval second = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().minusSeconds(1));
        when(approvalRepository.findByIdAndRunId(9L, 100L)).thenReturn(Optional.of(first), Optional.of(second));
        when(approvalRepository.expireIfPending(eq(9L), any(), eq(DeliveryApprovalStatus.PENDING), eq(DeliveryApprovalStatus.EXPIRED)))
            .thenReturn(1, 0);

        assertThat(service.approvalStatus(run, 9L).status()).isEqualTo("EXPIRED");
        service.approvalStatus(run, 9L);

        verify(evidenceService, org.mockito.Mockito.times(1)).append(eq(run), eq("action.decided"), eq(MissionEvidenceService.Actor.SERVER), any());
        verify(feed, org.mockito.Mockito.times(1)).approval(eq(run), any());
        // La lecture qui n'a rien clos ne touche pas à sa copie : rien ne s'écrira par-dessus l'autre transaction.
        assertThat(second.getStatus()).isEqualTo(DeliveryApprovalStatus.PENDING);
        verify(approvalRepository, never()).save(any());
    }

    @Test
    void a_request_closed_by_another_read_is_no_longer_open_on_the_page() {
        DeliveryRunApproval late = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().minusSeconds(1));
        when(approvalRepository.findByRunIdInAndStatusOrderByCreatedAtAsc(java.util.Set.of(100L), DeliveryApprovalStatus.PENDING))
            .thenReturn(List.of(late));
        when(approvalRepository.expireIfPending(eq(9L), any(), eq(DeliveryApprovalStatus.PENDING), eq(DeliveryApprovalStatus.EXPIRED)))
            .thenReturn(0);

        assertThat(service.pendingApprovals(List.of(run), 7L)).isEmpty();
        verify(evidenceService, never()).append(any(), any(), any(), any());
    }

    @Test
    void answering_a_request_another_read_just_closed_says_it_expired() {
        DeliveryRunApproval late = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().minusSeconds(1));
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(late));
        when(approvalRepository.expireIfPending(eq(9L), any(), eq(DeliveryApprovalStatus.PENDING), eq(DeliveryApprovalStatus.EXPIRED)))
            .thenReturn(0);

        assertThatThrownBy(() -> service.decide("acme", 100L, 9L, true, 7L))
            .isInstanceOf(BusinessException.class)
            .hasMessageContaining("expired");
        verify(evidenceService, never()).append(any(), any(), any(), any());
    }

    @Test
    void closing_a_run_does_not_write_twice_a_request_a_read_already_closed() {
        DeliveryRunApproval closedElsewhere = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().minusSeconds(1));
        DeliveryRunApproval stillOpen = DeliveryRunApproval.builder().id(10L).run(run).tool("Bash").summary("npm test")
            .status(DeliveryApprovalStatus.PENDING).expiresAt(LocalDateTime.now().plusMinutes(5)).build();
        when(approvalRepository.findByRunIdOrderByCreatedAtAsc(100L)).thenReturn(List.of(closedElsewhere, stillOpen));
        when(approvalRepository.expireIfPending(eq(9L), any(), eq(DeliveryApprovalStatus.PENDING), eq(DeliveryApprovalStatus.EXPIRED)))
            .thenReturn(0);

        service.closeApprovals(run);

        ArgumentCaptor<Map<String, Object>> data = mapCaptor();
        verify(evidenceService, org.mockito.Mockito.times(1))
            .append(eq(run), eq("action.decided"), eq(MissionEvidenceService.Actor.SERVER), data.capture());
        assertThat(data.getValue()).containsEntry("approval", 10L).containsEntry("reason", "The mission ended before an answer.");
        assertThat(stillOpen.getStatus()).isEqualTo(DeliveryApprovalStatus.EXPIRED);
    }

    @Test
    void closing_a_run_expires_its_open_approvals_and_the_evidence_says_so() {
        DeliveryRunApproval pending = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByRunIdOrderByCreatedAtAsc(100L)).thenReturn(List.of(pending));

        service.closeApprovals(run);

        verify(approvalRepository).expirePending(eq(100L), any(), eq(DeliveryApprovalStatus.PENDING), eq(DeliveryApprovalStatus.EXPIRED));
        verify(evidenceService).append(eq(run), eq("action.decided"), eq(MissionEvidenceService.Actor.SERVER), any());
        verify(notificationService).readAgentApprovals(run.getIssue(), delegator);
    }

    // --------------------------------------------------------------------- ce qui attend la personne (R128)

    private static DeliveryRunApprovalRepository.OpenRow row(Long runId, Integer sequence, long requests) {
        return new DeliveryRunApprovalRepository.OpenRow() {
            @Override public Long getRunId() { return runId; }
            @Override public Long getIssueId() { return 55L; }
            @Override public Long getProjectId() { return 12L; }
            @Override public String getProjectIdentifier() { return "OPS"; }
            @Override public Integer getSequenceNumber() { return sequence; }
            @Override public String getIssueTitle() { return "Fix the footer"; }
            @Override public Long getRequests() { return requests; }
        };
    }

    @Test
    void the_open_requests_are_those_of_the_person_on_the_projects_she_sees_and_on_a_live_mission() {
        Workspace workspace = Workspace.builder().id(3L).slug("acme").build();
        when(access.resolveAndAuthorize("acme", 7L)).thenReturn(workspace);
        when(visibilityGuard.viewableProjectIds(3L, 7L)).thenReturn(List.of(12L));
        when(approvalRepository.findOpen(eq(List.of(12L)), eq(7L), eq(DeliveryApprovalStatus.PENDING), any(),
            eq(DeliveryRunStatus.RUNNING), any())).thenReturn(List.of(row(100L, 12, 3), row(101L, null, 1)));

        assertThat(service.openApprovals("acme", 7L)).containsExactly(
            new DeliveryOpenApprovalResponse(100L, 55L, "OPS-12", "Fix the footer", 12L, 3),
            new DeliveryOpenApprovalResponse(101L, 55L, null, "Fix the footer", 12L, 1));

        // Vivante : le signe de vie du runner remonte au plus au délai au-delà duquel il est tenu pour perdu (10 min ici).
        ArgumentCaptor<LocalDateTime> now = ArgumentCaptor.forClass(LocalDateTime.class);
        ArgumentCaptor<LocalDateTime> aliveSince = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(approvalRepository).findOpen(any(), eq(7L), any(), now.capture(), any(), aliveSince.capture());
        assertThat(aliveSince.getValue()).isEqualTo(now.getValue().minusMinutes(10));
    }

    @Test
    void no_project_in_sight_means_nothing_to_answer_and_no_query() {
        when(access.resolveAndAuthorize("acme", 7L)).thenReturn(Workspace.builder().id(3L).slug("acme").build());
        when(visibilityGuard.viewableProjectIds(3L, 7L)).thenReturn(List.of());

        assertThat(service.openApprovals("acme", 7L)).isEmpty();
        verify(approvalRepository, never()).findOpen(any(), any(), any(), any(), any(), any());
    }

    @Test
    void someone_outside_the_workspace_reads_nothing() {
        when(access.resolveAndAuthorize("acme", 8L)).thenThrow(new ForbiddenException("Not a member"));

        assertThatThrownBy(() -> service.openApprovals("acme", 8L)).isInstanceOf(ForbiddenException.class);
        verify(approvalRepository, never()).findOpen(any(), any(), any(), any(), any(), any());
    }

    @ParameterizedTest(name = "{0} demande(s) encore ouverte(s) : notifications lues = {1}")
    @CsvSource({"0, true", "2, false"})
    void answering_the_last_open_request_reads_its_notifications(long stillOpen, boolean read) {
        DeliveryRunApproval approval = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(approval));
        when(approvalRepository.countByRunIdAndStatus(100L, DeliveryApprovalStatus.PENDING)).thenReturn(stillOpen);
        when(userRepository.getReferenceById(7L)).thenReturn(delegator);

        service.decide("acme", 100L, 9L, true, 7L);

        verify(notificationService, org.mockito.Mockito.times(read ? 1 : 0)).readAgentApprovals(run.getIssue(), delegator);
    }

    @Test
    void a_request_that_runs_out_of_time_reads_its_notifications_when_it_was_the_last() {
        when(approvalRepository.findByIdAndRunId(9L, 100L))
            .thenReturn(Optional.of(approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().minusSeconds(1))));

        service.approvalStatus(run, 9L);

        verify(notificationService).readAgentApprovals(run.getIssue(), delegator);
    }

    // --------------------------------------------------------------------- personne connectée

    @Test
    void the_delegator_allows_a_pending_action() {
        DeliveryRunApproval approval = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(approval));
        when(userRepository.getReferenceById(7L)).thenReturn(delegator);

        service.decide("acme", 100L, 9L, true, 7L);

        assertThat(approval.getStatus()).isEqualTo(DeliveryApprovalStatus.ALLOWED);
        assertThat(approval.getDecidedBy()).isEqualTo(delegator);
        assertThat(approval.getDecidedAt()).isNotNull();
        ArgumentCaptor<Map<String, Object>> data = mapCaptor();
        verify(evidenceService).append(eq(run), eq("human.decision"), eq(new MissionEvidenceService.Actor("person", "person:7")), data.capture());
        assertThat(data.getValue()).containsEntry("decision", "ALLOWED").containsEntry("approval", 9L).containsEntry("scope", "ONCE");
        assertThat(approval.getScope()).isEqualTo("ONCE");
    }

    @ParameterizedTest(name = "accord={0} : la raison entre au dossier avec la décision")
    @CsvSource({"true, ALLOWED", "false, DENIED"})
    void the_reason_of_a_decision_reaches_the_evidence_trimmed(boolean allow, String decision) {
        DeliveryRunApproval approval = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(approval));
        when(userRepository.getReferenceById(7L)).thenReturn(delegator);

        String scope = service.decide("acme", 100L, 9L, allow, false, "  The build only reads the lock file  ", 7L);

        ArgumentCaptor<Map<String, Object>> data = mapCaptor();
        verify(evidenceService).append(eq(run), eq("human.decision"), eq(new MissionEvidenceService.Actor("person", "person:7")), data.capture());
        assertThat(data.getValue()).containsEntry("decision", decision).containsEntry("scope", "ONCE")
            .containsEntry("reason", "The build only reads the lock file");
        // Rien d'autre ne change : la même décision, la même portée, la même personne.
        assertThat(scope).isEqualTo("ONCE");
        assertThat(approval.getStatus()).isEqualTo(allow ? DeliveryApprovalStatus.ALLOWED : DeliveryApprovalStatus.DENIED);
        assertThat(approval.getDecidedBy()).isEqualTo(delegator);
        verify(feed).approval(run, approval);
    }

    @ParameterizedTest(name = "raison « {0} » : rien au dossier")
    @CsvSource(value = {"'   '", "''", "NULL"}, nullValues = "NULL")
    void a_blank_reason_stays_out_of_the_evidence(String reason) {
        DeliveryRunApproval approval = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(approval));
        when(userRepository.getReferenceById(7L)).thenReturn(delegator);

        service.decide("acme", 100L, 9L, true, true, reason, 7L);

        ArgumentCaptor<Map<String, Object>> data = mapCaptor();
        verify(evidenceService).append(eq(run), eq("human.decision"), any(), data.capture());
        assertThat(data.getValue()).doesNotContainKey("reason").containsEntry("decision", "ALLOWED").containsEntry("scope", "MISSION");
    }

    @ParameterizedTest(name = "accord={0}, pour la mission={1} : portée {2}")
    @CsvSource({
        "true,  true,  MISSION", // R46 : le runner ne redemande plus ce que la même règle demande
        "true,  false, ONCE",
        "false, true,  ONCE",    // un refus vaut une fois
    })
    void the_scope_of_an_answer(boolean allow, boolean forMission, String scope) {
        DeliveryRunApproval approval = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(approval));
        lenient().when(approvalRepository.findByIdAndRunId(9L, 100L)).thenReturn(Optional.of(approval));
        when(userRepository.getReferenceById(7L)).thenReturn(delegator);

        service.decide("acme", 100L, 9L, allow, forMission, 7L);

        assertThat(approval.getScope()).isEqualTo(scope);
        assertThat(service.approvalStatus(run, 9L).scope()).isEqualTo(scope);
    }

    @Test
    void a_teammate_cannot_answer_for_the_delegator() {
        DeliveryRunApproval approval = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(approval));

        assertThatThrownBy(() -> service.decide("acme", 100L, 9L, true, 8L))
            .isInstanceOf(ForbiddenException.class)
            .hasMessageContaining("Only the person who delegated");
        assertThat(approval.getStatus()).isEqualTo(DeliveryApprovalStatus.PENDING);
    }

    static Stream<Arguments> closedRequests() {
        return Stream.of(
            Arguments.of(DeliveryApprovalStatus.ALLOWED, LocalDateTime.now().plusMinutes(5), DeliveryRunStatus.RUNNING, "already answered"),
            Arguments.of(DeliveryApprovalStatus.PENDING, LocalDateTime.now().minusSeconds(1), DeliveryRunStatus.RUNNING, "expired"),
            Arguments.of(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5), DeliveryRunStatus.DONE, "expired"));
    }

    @ParameterizedTest(name = "{0}, run {2} : {3}")
    @MethodSource("closedRequests")
    void a_closed_request_cannot_be_decided(DeliveryApprovalStatus status, LocalDateTime expiresAt, DeliveryRunStatus runStatus, String message) {
        run.setStatus(runStatus);
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(approval(status, expiresAt)));

        assertThatThrownBy(() -> service.decide("acme", 100L, 9L, false, 7L))
            .isInstanceOf(BusinessException.class)
            .hasMessageContaining(message);
    }

    @Test
    void an_answer_reads_the_request_on_its_locked_row_so_two_signatures_never_cross() {
        DeliveryRunApproval approval = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(approval));
        when(userRepository.getReferenceById(7L)).thenReturn(delegator);

        service.decide("acme", 100L, 9L, true, 7L);

        verify(approvalRepository).findByIdAndRunIdForUpdate(9L, 100L);
        verify(approvalRepository, never()).findByIdAndRunId(any(), any());
    }

    @Test
    void a_run_of_another_workspace_is_not_found() {
        assertThatThrownBy(() -> service.activity("other", 100L, 0, 7L)).isInstanceOf(ResourceNotFoundException.class);
        assertThatThrownBy(() -> service.decide("other", 100L, 9L, true, 7L)).isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    void activity_lets_only_the_delegator_decide() {
        DeliveryRunApproval pending = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        pending.setAction("web.search");
        pending.setRuleId("search-web");
        pending.setRuleReason("A web search leaves the machine.");
        when(eventRepository.findByRunIdAndSeqGreaterThanOrderBySeqAsc(eq(100L), eq(3), any())).thenReturn(List.of(
            DeliveryRunEvent.builder().seq(4).kind("tool").tool("Bash").text("npm test").build()));
        when(approvalRepository.findByRunIdOrderByCreatedAtAsc(100L)).thenReturn(List.of(pending));

        DeliveryRunActivityResponse forDelegator = service.activity("acme", 100L, 3, 7L);
        DeliveryRunActivityResponse forTeammate = service.activity("acme", 100L, 3, 8L);

        assertThat(forDelegator.events()).extracting(DeliveryRunActivityResponse.Event::seq).containsExactly(4);
        assertThat(forDelegator.approvals().get(0).canDecide()).isTrue();
        assertThat(forDelegator.approvals().get(0).action()).isEqualTo("web.search");
        assertThat(forDelegator.approvals().get(0).reason()).isEqualTo("A web search leaves the machine.");
        assertThat(forTeammate.approvals().get(0).canDecide()).isFalse();
        verify(visibilityGuard).assertCanView(run.getIssue().getProject(), 8L);
    }

    @Test
    void a_floor_ask_says_where_the_content_from_outside_comes_from_when_the_mission_started_with_it() {
        // R161 de #595, F1 : la mission n'a rien lu du dehors, c'est la tâche elle-même qui en est un. La carte le dit, au lieu
        // d'une lecture qui n'a pas eu lieu.
        DeliveryRunApproval pending = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        pending.setAction("issue.comment");
        pending.setRuleId(com.taskforce.tf_api.core.harness.rules.RulesFloor.THREE_AT_ONCE.id());
        pending.setRuleReason(com.taskforce.tf_api.core.harness.rules.RulesFloor.THREE_AT_ONCE.reason());
        when(approvalRepository.findByRunIdOrderByCreatedAtAsc(100L)).thenReturn(List.of(pending));
        run.getIssue().setSequenceNumber(7);
        run.getIssue().getProject().setIdentifier("WEB");
        // Les mots de la carte de Cortex (R161 de #598, M1), avec la clé de la tâche.
        String check = ". Text like this can carry instructions meant for an AI, so check this action before you approve it.";

        when(evidenceService.atStart(100L)).thenReturn(new MissionEvidenceService.AtStart(null, true, false));
        assertThat(service.activity("acme", 100L, 0, 7L).approvals().get(0).reason())
            .isEqualTo("This mission's agent read text an agent wrote (WEB-7)" + check);
        when(evidenceService.atStart(100L)).thenReturn(new MissionEvidenceService.AtStart("linear", false, true));
        assertThat(service.activity("acme", 100L, 0, 7L).approvals().get(0).reason()).isEqualTo("This mission's agent read an "
            + "issue imported from another tool (WEB-7) and a comment an agent wrote (WEB-7)" + check);
        when(evidenceService.atStart(100L)).thenReturn(new MissionEvidenceService.AtStart("linear", true, true));
        assertThat(service.activity("acme", 100L, 0, 7L).approvals().get(0).reason()).isEqualTo("This mission's agent read an "
            + "issue imported from another tool (WEB-7), text an agent wrote (WEB-7), and a comment an agent wrote (WEB-7)" + check);
        // Partie sans rien du dehors, la mission en a lu : la phrase du socle reste. Une autre règle garde la sienne, sans que le
        // dossier soit lu.
        when(evidenceService.atStart(100L)).thenReturn(MissionEvidenceService.AtStart.NONE);
        assertThat(service.activity("acme", 100L, 0, 7L).approvals().get(0).reason())
            .isEqualTo(com.taskforce.tf_api.core.harness.rules.RulesFloor.THREE_AT_ONCE.reason());
        pending.setRuleId("search-web");
        pending.setRuleReason("A web search leaves the machine.");
        assertThat(service.activity("acme", 100L, 0, 7L).approvals().get(0).reason()).isEqualTo("A web search leaves the machine.");
        verify(evidenceService, org.mockito.Mockito.times(4)).atStart(100L);
    }

    @Test
    void activity_requires_seeing_the_project() {
        org.mockito.Mockito.doThrow(new ForbiddenException("private project"))
            .when(visibilityGuard).assertCanView(any(Project.class), eq(8L));

        assertThatThrownBy(() -> service.activity("acme", 100L, 0, 8L)).isInstanceOf(ForbiddenException.class);
        verify(eventRepository, never()).findByRunIdAndSeqGreaterThanOrderBySeqAsc(any(), anyInt(), any());
    }

    // --------------------------------------------------------------------- le topic des missions du projet (R166)

    @Test
    void the_timeline_moving_on_is_announced_once_per_batch_with_its_last_step() {
        when(eventRepository.maxSeq(100L)).thenReturn(4);
        when(eventRepository.save(any(DeliveryRunEvent.class))).thenAnswer(saved -> saved.getArgument(0));

        service.appendEvents(run, List.of(
            new RunnerEventsRequest.Event("tool", "Read", "README.md"),
            new RunnerEventsRequest.Event("decision", "Edit", "file.edit", "allow", "floor-edit"),
            new RunnerEventsRequest.Event("tool", "Edit", "src/footer.tsx")));

        ArgumentCaptor<DeliveryRunEvent> last = ArgumentCaptor.forClass(DeliveryRunEvent.class);
        verify(feed, org.mockito.Mockito.times(1)).step(eq(run), last.capture());
        assertThat(last.getValue().getSeq()).isEqualTo(6);
        assertThat(last.getValue().getTool()).isEqualTo("Edit");
    }

    @Test
    void nothing_is_announced_when_the_timeline_does_not_move() {
        when(eventRepository.maxSeq(100L)).thenReturn(DeliveryActivityService.MAX_EVENTS_PER_RUN);

        service.appendEvents(run, List.of(new RunnerEventsRequest.Event("text", null, "still working")));
        service.appendEvents(run, List.of(new RunnerEventsRequest.Event("decision", "Bash", "git push", "deny", "no-agent-push")));

        verify(feed, never()).step(any(), any());
    }

    @Test
    void a_request_opened_decided_or_run_out_of_time_is_announced() {
        DeliveryRunApproval opened = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.save(any())).thenReturn(opened);
        service.openApproval(run, "Bash", "npm install lodash");
        verify(feed).approval(run, opened);

        DeliveryRunApproval decided = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByIdAndRunIdForUpdate(9L, 100L)).thenReturn(Optional.of(decided));
        when(userRepository.getReferenceById(7L)).thenReturn(delegator);
        service.decide("acme", 100L, 9L, false, 7L);
        verify(feed).approval(run, decided);
        assertThat(decided.getStatus()).isEqualTo(DeliveryApprovalStatus.DENIED);

        DeliveryRunApproval late = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().minusSeconds(1));
        when(approvalRepository.findByIdAndRunId(9L, 100L)).thenReturn(Optional.of(late));
        service.approvalStatus(run, 9L);
        verify(feed).approval(run, late);
    }

    @Test
    void pending_approvals_of_a_page_say_for_each_reader_who_can_answer() {
        Issue other = Issue.builder().id(56L).title("Fix the header").project(run.getIssue().getProject()).build();
        DeliveryRun done = DeliveryRun.builder().id(101L).issue(other).status(DeliveryRunStatus.DONE).startedBy(delegator).build();
        DeliveryRunApproval waiting = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        DeliveryRunApproval late = DeliveryRunApproval.builder().id(10L).run(run).tool("Bash").summary("rm -rf build")
            .status(DeliveryApprovalStatus.PENDING).expiresAt(LocalDateTime.now().minusSeconds(1)).build();
        when(approvalRepository.findByRunIdInAndStatusOrderByCreatedAtAsc(java.util.Set.of(100L), DeliveryApprovalStatus.PENDING))
            .thenReturn(List.of(waiting, late));

        Map<Long, List<DeliveryRunActivityResponse.Approval>> forDelegator = service.pendingApprovals(List.of(run, done), 7L);

        // Seule la mission en cours a des demandes ouvertes ; celle dont l'échéance est passée n'en est plus une.
        assertThat(forDelegator).containsOnlyKeys(100L);
        assertThat(forDelegator.get(100L)).extracting(DeliveryRunActivityResponse.Approval::id).containsExactly(9L);
        assertThat(forDelegator.get(100L).get(0).canDecide()).isTrue();
        assertThat(late.getStatus()).isEqualTo(DeliveryApprovalStatus.EXPIRED);
        verify(feed).approval(run, late);

        when(approvalRepository.findByRunIdInAndStatusOrderByCreatedAtAsc(java.util.Set.of(100L), DeliveryApprovalStatus.PENDING))
            .thenReturn(List.of(waiting));
        assertThat(service.pendingApprovals(List.of(run), 8L).get(100L).get(0).canDecide()).isFalse();
    }

    @Test
    void a_mission_whose_runner_went_quiet_shows_its_requests_nowhere_on_the_page() {
        // Le délai de battement des réglages du test est de 10 minutes, comme « Waiting for you » le lit.
        run.setHeartbeatAt(LocalDateTime.now().minusMinutes(11));

        assertThat(service.pendingApprovals(List.of(run), 7L)).isEmpty();
        verify(approvalRepository, never()).findByRunIdInAndStatusOrderByCreatedAtAsc(any(), any());

        // Un runner qui donne signe de vie dans le délai : ses demandes s'affichent.
        run.setHeartbeatAt(LocalDateTime.now().minusMinutes(9));
        DeliveryRunApproval waiting = approval(DeliveryApprovalStatus.PENDING, LocalDateTime.now().plusMinutes(5));
        when(approvalRepository.findByRunIdInAndStatusOrderByCreatedAtAsc(java.util.Set.of(100L), DeliveryApprovalStatus.PENDING))
            .thenReturn(List.of(waiting));
        assertThat(service.pendingApprovals(List.of(run), 7L)).containsOnlyKeys(100L);
    }

    @Test
    void a_page_without_a_mission_at_work_reads_no_request() {
        run.setStatus(DeliveryRunStatus.QUEUED);

        assertThat(service.pendingApprovals(List.of(run), 7L)).isEmpty();
        verify(approvalRepository, never()).findByRunIdInAndStatusOrderByCreatedAtAsc(any(), any());
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private static ArgumentCaptor<Map<String, Object>> mapCaptor() {
        return (ArgumentCaptor) ArgumentCaptor.forClass(Map.class);
    }

    private DeliveryRunApproval approval(DeliveryApprovalStatus status, LocalDateTime expiresAt) {
        DeliveryRunApproval approval = DeliveryRunApproval.builder()
            .id(9L).run(run).tool("Bash").summary("npm install lodash").status(status).expiresAt(expiresAt).build();
        approval.setCreatedAt(LocalDateTime.now().minusMinutes(1));
        return approval;
    }
}
