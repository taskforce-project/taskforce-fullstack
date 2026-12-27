package com.taskforce.tf_api.core.service.delivery;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.dto.request.CreateIssueCommentRequest;
import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.dto.response.ChecklistItemResponse;
import com.taskforce.tf_api.core.dto.response.IssueCommentResponse;
import com.taskforce.tf_api.core.dto.response.IssueResponse;
import com.taskforce.tf_api.core.dto.response.IssueStatusResponse;
import com.taskforce.tf_api.core.dto.response.UserSummaryResponse;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.enums.IssuePriority;
import com.taskforce.tf_api.core.enums.NodeDomain;
import com.taskforce.tf_api.core.harness.rules.HarnessRulesService;
import com.taskforce.tf_api.core.harness.rules.RulesBundle;
import com.taskforce.tf_api.core.harness.rules.RulesEngine;
import com.taskforce.tf_api.core.harness.rules.RulesFloor;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.IssueComment;
import com.taskforce.tf_api.core.model.KnowledgeNode;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.security.DelegatedAgent;
import com.taskforce.tf_api.core.service.AiMeter;
import com.taskforce.tf_api.core.service.IssueService;
import com.taskforce.tf_api.core.service.LlmClient;
import com.taskforce.tf_api.core.service.brain.BrainAccessGuard;
import com.taskforce.tf_api.core.service.brain.BrainSearchService;
import com.taskforce.tf_api.core.service.brain.BrainViewer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * La boucle minimale de l'agent à l'essai (R51) : elle lit l'issue avec les droits de la personne, fait écrire la
 * réponse au modèle, la poste en commentaire sous le nom du modèle, pour la personne, si la règle de l'espace le permet,
 * puis clôt la mission ; refusée, demandée ou vide, rien ne part.
 */
@DisplayName("Agent à l'essai : la boucle minimale")
class TrialAgentLoopTest {

    private final DeliveryRunRepository runRepository = mock(DeliveryRunRepository.class);
    private final IssueRepository issueRepository = mock(IssueRepository.class);
    private final IssueService issueService = mock(IssueService.class);
    private final BrainSearchService search = mock(BrainSearchService.class);
    private final BrainAccessGuard access = mock(BrainAccessGuard.class);
    private final HarnessRulesService rulesService = mock(HarnessRulesService.class);
    private final LlmClient llm = mock(LlmClient.class);
    private final AiMeter meter = mock(AiMeter.class);
    private final DeliveryActivityService activity = mock(DeliveryActivityService.class);
    private final MissionEvidenceService evidence = mock(MissionEvidenceService.class);
    private final DeliveryRunner runner = mock(DeliveryRunner.class);
    @SuppressWarnings("unchecked")
    private final ObjectProvider<DeliveryRunner> runnerProvider = mock(ObjectProvider.class);

    private TrialAgentLoop loop;
    private DeliveryRun run;
    private final AtomicReference<String> commentedVia = new AtomicReference<>();
    private final AtomicReference<Boolean> commentedByAnAgent = new AtomicReference<>();

    @BeforeEach
    void mission() throws Exception {
        loop = new TrialAgentLoop(runRepository, issueRepository, issueService, search, access, rulesService, llm, meter,
            activity, evidence,
            runnerProvider, new TransactionTemplate(mock(PlatformTransactionManager.class)));
        Workspace acme = Workspace.builder().id(1L).slug("acme").build();
        Project testta = Project.builder().id(3L).workspace(acme).identifier("TESTTA").name("Test").build();
        Issue issue = Issue.builder().id(55L).project(testta).sequenceNumber(4).title("Triage the feedback").build();
        User pierre = User.builder().id(7L).email("pierre@acme.dev").displayName("Pierre").build();
        run = DeliveryRun.builder().id(90L).issue(issue).providerKey(TrialAgentProvider.KEY).model("qwen3:8b")
            .status(DeliveryRunStatus.RUNNING).startedBy(pierre).build();
        when(runRepository.findById(90L)).thenReturn(Optional.of(run));
        when(runnerProvider.getObject()).thenReturn(runner);
        rules("allow");

        IssueResponse view = IssueResponse.builder().id(55L).identifier("TESTTA-4").title("Triage the feedback")
            .description("Five pieces of feedback from the beta.").priority(IssuePriority.HIGH).projectName("Test")
            .status(IssueStatusResponse.builder().name("To Do").build()).build();
        lenient().when(issueService.getIssue("acme", 3L, 55L, 7L)).thenReturn(view);
        lenient().when(issueService.listChecklist("acme", 3L, 55L, 7L)).thenReturn(List.of(
            ChecklistItemResponse.builder().id(1L).content("Group by theme").done(true)
                .origin(com.taskforce.tf_api.core.model.TextOrigin.PEOPLE).build()));
        lenient().when(issueService.listComments("acme", 3L, 55L, 7L)).thenReturn(List.of(
            IssueCommentResponse.builder().id(2L).content("The export is the worst.").via("Claude Code")
                .author(UserSummaryResponse.builder().displayName("Marie").email("marie@acme.dev").build())
                .createdAt(LocalDateTime.of(2026, 11, 3, 9, 0)).build()));
        lenient().when(issueService.listIssues("acme", 3L, 7L)).thenReturn(List.of(view,
            IssueResponse.builder().id(56L).identifier("TESTTA-5").title("Fix the export")
                .status(IssueStatusResponse.builder().name("Blocked").build()).build()));
        lenient().when(access.viewer(1L, 7L)).thenReturn(new BrainViewer(1L, false, List.of(3L)));
        lenient().when(search.retrieveRelevant(any(), anyString(), anyInt())).thenReturn(List.of(
            KnowledgeNode.builder().title("Beta plan").domain(NodeDomain.PROJET).content("The beta ends on 20 November.").build()));
        lenient().when(meter.metered(eq(1L), any())).thenAnswer(call -> ((AiMeter.AiCall<?>) call.getArgument(1)).call());
        lenient().when(issueService.addComment(eq("acme"), eq(3L), eq(55L), any(), eq(7L))).thenAnswer(call -> {
            commentedVia.set(DelegatedAgent.current().orElse(null));
            commentedByAnAgent.set(DelegatedAgent.agentWrites());
            return IssueCommentResponse.builder().id(3L).build();
        });
    }

    @AfterEach
    void stop() {
        loop.stop();
    }

    private void rules(String effect) {
        RulesBundle.Rule comment = new RulesBundle.Rule("comment",
            new RulesBundle.Condition("comment.create", null, null, null, null, null, null, null), "reversible-exit",
            effect, "delete-comment", "workspace-owner", "A comment is deleted in one gesture.", null);
        when(rulesService.bundleFor(any(), any())).thenReturn(new RulesBundle(RulesBundle.FORMAT, "acme", null, 3,
            "sha256:" + "a".repeat(64), null, List.of(comment)));
    }

    private void answers(String content) {
        when(llm.rawChatWithModel(any(), eq(List.of()), eq("qwen3:8b")))
            .thenReturn(new ObjectMapper().createObjectNode().put("role", "assistant").put("content", content));
    }

    private DeliveryPoll finished() {
        ArgumentCaptor<DeliveryPoll> poll = ArgumentCaptor.forClass(DeliveryPoll.class);
        verify(runner).complete(eq(90L), poll.capture());
        return poll.getValue();
    }

    /** La décision que la mission a gardée au dossier pour son commentaire. */
    private RunnerEventsRequest.Event decision() {
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<RunnerEventsRequest.Event>> events = ArgumentCaptor.forClass(List.class);
        verify(activity, org.mockito.Mockito.atLeastOnce()).appendEvents(any(), events.capture());
        return events.getAllValues().stream().flatMap(List::stream).filter(e -> "decision".equals(e.kind())).findFirst()
            .orElseThrow();
    }

    private List<String> kinds() {
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<RunnerEventsRequest.Event>> events = ArgumentCaptor.forClass(List.class);
        verify(activity, org.mockito.Mockito.atLeastOnce()).appendEvents(any(), events.capture());
        return events.getAllValues().stream().flatMap(List::stream).map(RunnerEventsRequest.Event::kind).toList();
    }

    @Test
    @DisplayName("arrêtée pendant l'appel au modèle : rien n'est posté (R138)")
    void postsNothingOnceStopped() throws Exception {
        when(llm.rawChatWithModel(any(), eq(List.of()), eq("qwen3:8b"))).thenAnswer(call -> {
            run.setStatus(DeliveryRunStatus.FAILED);
            return new ObjectMapper().createObjectNode().put("role", "assistant").put("content", "Too late.");
        });

        loop.run(90L);

        verify(issueService, never()).addComment(any(), any(), any(), any(), any());
        verify(runner, never()).complete(any(), any());
    }

    @Test
    @DisplayName("la règle permet : le commentaire part sur l'issue confiée, sous le nom du modèle, et la mission se clôt")
    void postsTheAnswerAsAComment() throws Exception {
        answers("Three themes: export, speed, onboarding. The export comes first.");

        loop.run(90L);

        ArgumentCaptor<CreateIssueCommentRequest> comment = ArgumentCaptor.forClass(CreateIssueCommentRequest.class);
        verify(issueService).addComment(eq("acme"), eq(3L), eq(55L), comment.capture(), eq(7L));
        assertThat(comment.getValue().getContent()).isEqualTo("Three themes: export, speed, onboarding. The export comes first.");
        assertThat(commentedVia.get()).isEqualTo("Cortex · qwen3:8b");
        // Un agent l'a écrit : il porte la marque d'un contenu du dehors (ADR-032).
        assertThat(commentedByAnAgent.get()).isTrue();
        DeliveryPoll poll = finished();
        assertThat(poll.status()).isEqualTo(DeliveryRunStatus.DONE);
        assertThat(poll.summary()).isEqualTo("Cortex · qwen3:8b answered in a comment on TESTTA-4.");
        // Le brief et le modèle lancé vont au dossier, à côté de la chronologie (TF-J2-7).
        assertThat(kinds()).containsExactly("start", "brief", "agent", "tool", "decision", "text");
        verify(runRepository).recordRules(90L, 3, "sha256:" + "a".repeat(64));
        verify(evidence).open(eq(run), any(), eq(null), any());

        // Le modèle lit l'issue, sa liste, ses commentaires, les autres issues et les notes ; jamais l'issue deux fois.
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<Map<String, Object>>> messages = ArgumentCaptor.forClass(List.class);
        verify(llm).rawChatWithModel(messages.capture(), eq(List.of()), eq("qwen3:8b"));
        String task = (String) messages.getValue().get(1).get("content");
        assertThat(task).contains("The issue TESTTA-4: Triage the feedback", "Column: To Do · Priority: high",
            "- [x] Group by theme", "Marie (through Claude Code), 3 Nov: The export is the worst.",
            "- TESTTA-5 Fix the export (Blocked)", "Beta plan: The beta ends on 20 November.");
        assertThat(task).doesNotContain("- TESTTA-4");
        assertThat(task).doesNotContain("no other issue exists");
        assertThat((String) messages.getValue().get(0).get("content")).startsWith("You are qwen3:8b, an agent of TaskForce "
            + "working for Pierre.");
    }

    /** Le brief remis au modèle. */
    private String brief() {
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<Map<String, Object>>> messages = ArgumentCaptor.forClass(List.class);
        verify(llm).rawChatWithModel(messages.capture(), eq(List.of()), eq("qwen3:8b"));
        return (String) messages.getValue().get(1).get("content");
    }

    @Test
    @DisplayName("le brief ne donne pas le titre d'une autre issue venue du dehors : les issues ordinaires prennent sa place, "
        + "et il dit que la liste n'est pas complète (ADR-032)")
    void theTitleOfAnotherIssueFromOutsideIsLeftOut() {
        List<IssueResponse> listed = new java.util.ArrayList<>(List.of(issueService.getIssue("acme", 3L, 55L, 7L)));
        for (long id = 100; id < 100 + TrialAgentLoop.MAX_OTHER_ISSUES; id++) {
            listed.add(IssueResponse.builder().id(id).identifier("TESTTA-" + id).title("Imported from the CRM " + id).build());
        }
        listed.add(IssueResponse.builder().id(56L).identifier("TESTTA-5").title("Fix the export")
            .status(IssueStatusResponse.builder().name("Blocked").build()).build());
        when(issueService.listIssues("acme", 3L, 7L)).thenReturn(listed);
        when(issueRepository.findIdsFromOutside(3L)).thenReturn(java.util.stream.LongStream
            .range(100, 100 + TrialAgentLoop.MAX_OTHER_ISSUES).boxed().collect(java.util.stream.Collectors.toSet()));
        answers("An answer.");

        loop.run(90L);

        String task = brief();
        assertThat(task).doesNotContain("Imported from the CRM");
        assertThat(task).contains("Other issues of the project:\n- TESTTA-5 Fix the export (Blocked)\n"
            + "This list leaves out some issues of the project: do not say that no other issue exists.");
    }

    @Test
    @DisplayName("dans un projet qui tient une issue importée, l'agent répond sur une tâche ordinaire, sans le titre de "
        + "celle-ci")
    void anAgentAnswersInAProjectThatHoldsAnImportedIssue() {
        when(issueRepository.findIdsFromOutside(3L)).thenReturn(Set.of(56L));
        answers("Three themes: export, speed, onboarding.");

        loop.run(90L);

        verify(issueService).addComment(eq("acme"), eq(3L), eq(55L), any(), eq(7L));
        assertThat(finished().status()).isEqualTo(DeliveryRunStatus.DONE);
        assertThat(decision().effect()).isEqualTo("allow");
        assertThat(decision().facts().getFirst()).doesNotContainKey("untrusted");
        String task = brief();
        assertThat(task).doesNotContain("Fix the export");
        assertThat(task).contains("The other issues of the project are not listed here: do not say that no other issue "
            + "exists.");
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"imported", "written", "commented"})
    @DisplayName("une tâche importée, écrite ou commentée par un agent : le socle demande, rien ne part, et la mission dit "
        + "pourquoi (ADR-032)")
    void aTaskWithContentFromOutsideIsNotAnsweredAlone(String how) {
        switch (how) {
            case "imported" -> run.getIssue().setImportedFrom("linear");
            case "written" -> run.getIssue().textWritten(com.taskforce.tf_api.core.model.TextOrigin.TEXT, null);
            default -> run.getIssue().getComments().add(IssueComment.builder().id(2L).writtenByAgent(true).build());
        }
        answers("An answer.");

        loop.run(90L);

        verify(issueService, never()).addComment(anyString(), anyLong(), anyLong(), any(), anyLong());
        assertThat(run.isRefused()).isFalse();
        String whence = switch (how) {
            case "imported" -> "an issue imported from another tool";
            case "written" -> "text an agent wrote";
            default -> "a comment an agent wrote";
        };
        // Les mots de la carte d'une demande (R161 de #598, M1), et c'est l'agent qui ne peut pas attendre, pas Cortex.
        assertThat(finished().error()).isEqualTo("The agent read " + whence + " (TESTTA-4). Text like this can carry "
            + "instructions meant for an AI, so TaskForce asks a person before this comment. The agent can't wait for an answer "
            + "yet: nothing was posted.");
        // Le dossier garde la décision avec ses faits : l'action portait le contenu du dehors.
        RunnerEventsRequest.Event decision = decision();
        assertThat(decision.effect()).isEqualTo("ask");
        assertThat(decision.rule()).isEqualTo(RulesFloor.THREE_AT_ONCE.id());
        assertThat(decision.facts()).singleElement().satisfies(facts -> assertThat(facts)
            .containsEntry("action", "comment.create").containsEntry("actor", "agent")
            .containsEntry("untrusted", "true").containsEntry("sensitive", "true"));
        assertThat(kinds()).containsExactly("start", "brief", "agent", "tool", "decision", "error");
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"checklist", "unknown", "spec"})
    @DisplayName("une ligne de checklist qu'un agent a écrite, une ligne d'origine inconnue, la spec de la tâche écrite depuis "
        + "un texte du dehors : le socle demande, rien ne part (V142)")
    void aChecklistLineOrItsOwnSpecFromOutsideIsNotAnsweredAlone(String what) {
        com.taskforce.tf_api.core.model.TextOrigin text = com.taskforce.tf_api.core.model.TextOrigin.TEXT;
        if ("spec".equals(what)) {
            KnowledgeNode spec = KnowledgeNode.builder().id(42L).title("Spec TESTTA-4").domain(NodeDomain.PROJET)
                .refType(com.taskforce.tf_api.core.enums.NodeRefType.ISSUE).refId(55L).content("Acceptance criteria.").build();
            spec.written(text);
            when(search.retrieveRelevant(any(), anyString(), anyInt())).thenReturn(List.of(spec));
        } else {
            when(issueService.listChecklist("acme", 3L, 55L, 7L)).thenReturn(List.of(ChecklistItemResponse.builder().id(1L)
                .content("Group by theme").origin("checklist".equals(what) ? text : null).build()));
        }
        answers("An answer.");

        loop.run(90L);

        verify(issueService, never()).addComment(anyString(), anyLong(), anyLong(), any(), anyLong());
        String whence = "spec".equals(what) ? "a note an agent or another tool wrote" : "a checklist item an agent wrote (TESTTA-4)";
        assertThat(finished().error()).isEqualTo("The agent read " + whence + ". Text like this can carry instructions meant "
            + "for an AI, so TaskForce asks a person before this comment. The agent can't wait for an answer yet: nothing was "
            + "posted.");
        assertThat(decision().facts()).singleElement().satisfies(facts -> assertThat(facts).containsEntry("untrusted", "true"));
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"TEXT", "TITLES"})
    @DisplayName("une note du dehors vue par son titre, une note qui ne cite que des titres : la mission répond, sa décision "
        + "ne porte pas untrusted (V142)")
    void aNoteSeenByItsTitleDoesNotStopTheComment(com.taskforce.tf_api.core.model.TextOrigin level) {
        KnowledgeNode note = KnowledgeNode.builder().id(43L).title("From Slack").domain(NodeDomain.PROJET)
            .content("Notes from the channel.").build();
        note.written(level);
        when(search.retrieveRelevant(any(), anyString(), anyInt())).thenReturn(List.of(note));
        answers("An answer.");

        loop.run(90L);

        verify(issueService).addComment(eq("acme"), eq(3L), eq(55L), any(), eq(7L));
        assertThat(decision().facts().getFirst()).doesNotContainKey("untrusted");
        String brief = TrialAgentLoop.taskPrompt(IssueResponse.builder().id(55L).identifier("TESTTA-4").title("Triage")
            .build(), List.of(), List.of(), List.of(), false, List.of(note));
        if (level == com.taskforce.tf_api.core.model.TextOrigin.TEXT) {
            assertThat(brief).contains("- From Slack: (not shown: an agent wrote this note or it came from another tool)")
                .doesNotContain("Notes from the channel.");
        } else {
            assertThat(brief).contains("- From Slack: Notes from the channel.");
        }
    }

    /** Le service garde le commentaire comme il le fait : sous le nom de l'agent qui écrit, marqué écrit par un agent. */
    private void commentsAreKept() {
        Issue issue = run.getIssue();
        when(issueService.addComment(eq("acme"), eq(3L), eq(55L), any(), eq(7L))).thenAnswer(call -> {
            issue.getComments().add(IssueComment.builder().id(100L + issue.getComments().size()).issue(issue)
                .content(((CreateIssueCommentRequest) call.getArgument(3)).getContent())
                .via(DelegatedAgent.current().orElse(null)).writtenByAgent(DelegatedAgent.agentWrites()).build());
            return IssueCommentResponse.builder().id(3L).build();
        });
    }

    /** Un second run de l'agent à l'essai sur la même tâche, que la personne relance. */
    private DeliveryPoll runAgain() {
        DeliveryRun again = DeliveryRun.builder().id(91L).issue(run.getIssue()).providerKey(TrialAgentProvider.KEY)
            .model("qwen3:8b").status(DeliveryRunStatus.RUNNING).startedBy(run.getStartedBy()).build();
        when(runRepository.findById(91L)).thenReturn(Optional.of(again));
        loop.run(91L);
        ArgumentCaptor<DeliveryPoll> poll = ArgumentCaptor.forClass(DeliveryPoll.class);
        verify(runner).complete(eq(91L), poll.capture());
        return poll.getValue();
    }

    @Test
    @DisplayName("ses propres commentaires ne comptent pas pour lui : relancé sur la même tâche, il répond encore (R159 de #598, M2)")
    void itsOwnCommentDoesNotStopItsNextRun() {
        commentsAreKept();
        answers("Three themes: export, speed, onboarding.");

        loop.run(90L);
        assertThat(finished().status()).isEqualTo(DeliveryRunStatus.DONE);
        // La base dit du commentaire qu'un agent l'a écrit, sous le nom de l'agent à l'essai.
        assertThat(run.getIssue().getComments()).singleElement().satisfies(comment -> {
            assertThat(comment.origin()).isEqualTo(com.taskforce.tf_api.core.model.TextOrigin.TEXT);
            assertThat(comment.getVia()).isEqualTo("Cortex · qwen3:8b");
        });
        assertThat(run.getIssue().commentedByAgent()).isTrue();

        DeliveryPoll second = runAgain();

        assertThat(second.status()).isEqualTo(DeliveryRunStatus.DONE);
        assertThat(second.summary()).isEqualTo("Cortex · qwen3:8b answered in a comment on TESTTA-4.");
        verify(issueService, org.mockito.Mockito.times(2)).addComment(eq("acme"), eq(3L), eq(55L), any(), eq(7L));
        assertThat(run.getIssue().getComments()).hasSize(2);
        // Sa décision ne porte pas untrusted : il n'avait rien du dehors en main.
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<RunnerEventsRequest.Event>> events = ArgumentCaptor.forClass(List.class);
        verify(activity, org.mockito.Mockito.atLeastOnce()).appendEvents(any(), events.capture());
        assertThat(events.getAllValues().stream().flatMap(List::stream).filter(e -> "decision".equals(e.kind()))
            .flatMap(e -> e.facts().stream())).hasSize(2).allSatisfy(facts -> assertThat(facts).doesNotContainKey("untrusted"));
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"Claude Code", "Cortex", "Cortex · qwen3:8b, edited"})
    @DisplayName("le commentaire d'un autre agent compte toujours, et le sien aussi une fois modifié : le run suivant s'arrête "
        + "(R159 de #598, M2)")
    void anotherAgentsCommentStillStopsIt(String via) {
        boolean edited = via.endsWith(", edited");
        run.getIssue().getComments().add(IssueComment.builder().id(2L).issue(run.getIssue()).content("Read the docs first.")
            .via(edited ? "Cortex · qwen3:8b" : via).writtenByAgent(true).isEdited(edited).build());
        answers("Three themes: export, speed, onboarding.");

        loop.run(90L);

        verify(issueService, never()).addComment(any(), any(), any(), any(), any());
        assertThat(finished().error()).startsWith("The agent read a comment an agent wrote (TESTTA-4).");
    }

    @Test
    @DisplayName("le dossier se vérifie : rejugée avec le paquet de la mission, sa décision redonne ce que la mission a fait")
    void theRecordedDecisionIsJudgedAgainToTheSameEffect() {
        RulesBundle bundle = rulesService.bundleFor(null, null);
        for (boolean imported : List.of(false, true)) {
            org.mockito.Mockito.clearInvocations(activity, runner);
            run.setStatus(DeliveryRunStatus.RUNNING);
            run.getIssue().setImportedFrom(imported ? "linear" : null);
            answers("An answer.");

            loop.run(90L);

            RunnerEventsRequest.Event decision = decision();
            RulesEngine.Decision again = RulesEngine.decideAll(bundle, decision.facts());
            assertThat(again.effect()).isEqualTo(decision.effect()).isEqualTo(imported ? "ask" : "allow");
            assertThat(again.rule().id()).isEqualTo(decision.rule());
            // Une tâche ordinaire : rien du dehors, la règle de l'espace permet, le commentaire part.
            if (!imported) assertThat(decision.facts().getFirst()).doesNotContainKey("untrusted");
        }
        verify(issueService).addComment(eq("acme"), eq(3L), eq(55L), any(), eq(7L));
    }

    @Test
    @DisplayName("la règle refuse : rien ne part, la mission est refusée et le dit")
    void aDeniedCommentIsNotPosted() {
        rules("deny");
        answers("An answer.");

        loop.run(90L);

        verify(issueService, never()).addComment(anyString(), anyLong(), anyLong(), any(), anyLong());
        assertThat(run.isRefused()).isTrue();
        DeliveryPoll poll = finished();
        assertThat(poll.status()).isEqualTo(DeliveryRunStatus.FAILED);
        assertThat(poll.error()).startsWith("The rules of this workspace refuse a comment, so nothing was posted.");
        assertThat(kinds()).containsExactly("start", "brief", "agent", "tool", "decision", "denied");
    }

    @Test
    @DisplayName("la règle demande : rien ne part, l'essai ne sait pas encore attendre une réponse")
    void anAskedCommentIsNotPosted() {
        rules("ask");
        answers("An answer.");

        loop.run(90L);

        verify(issueService, never()).addComment(anyString(), anyLong(), anyLong(), any(), anyLong());
        assertThat(run.isRefused()).isFalse();
        assertThat(finished().error()).contains("ask before a comment");
    }

    @Test
    @DisplayName("une réponse vide, ou un modèle en panne : rien ne part, la mission échoue et dit pourquoi")
    void nothingIsPostedWithoutAnAnswer() {
        answers("   ");

        loop.run(90L);

        verify(issueService, never()).addComment(anyString(), anyLong(), anyLong(), any(), anyLong());
        assertThat(finished().error()).isEqualTo("Cortex · qwen3:8b wrote no answer, so nothing was posted on TESTTA-4.");
    }

    @Test
    @DisplayName("le modèle ne répond pas : la mission échoue, rien n'est posté")
    void aModelFailureEndsTheMission() {
        when(llm.rawChatWithModel(any(), any(), anyString())).thenThrow(new IllegalStateException("AI provider unreachable."));

        loop.run(90L);

        verify(issueService, never()).addComment(anyString(), anyLong(), anyLong(), any(), anyLong());
        assertThat(finished().error()).isEqualTo("Cortex · qwen3:8b stopped: AI provider unreachable. Nothing was posted.");
        assertThat(kinds()).contains("error");
    }

    @Test
    @DisplayName("un run qui ne court plus : rien ne se lit ni ne s'écrit")
    void aRunThatStoppedIsLeftAlone() {
        run.setStatus(DeliveryRunStatus.DONE);

        loop.run(90L);

        verify(llm, never()).rawChatWithModel(any(), any(), anyString());
        verify(runner, never()).complete(anyLong(), any());
    }

    @Test
    @DisplayName("un run lancé par ce backend est connu ; un autre est perdu")
    void knowsTheRunsItStarted() {
        when(runRepository.findById(91L)).thenReturn(Optional.empty());

        loop.start(91L, "trial:known");

        assertThat(loop.knows("trial:known")).isTrue();
        assertThat(loop.knows("trial:other")).isFalse();
    }
}
