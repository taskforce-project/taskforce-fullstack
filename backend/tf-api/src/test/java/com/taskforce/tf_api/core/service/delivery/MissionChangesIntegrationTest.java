package com.taskforce.tf_api.core.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import java.time.LocalDateTime;
import java.util.Map;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;

import com.taskforce.tf_api.core.dto.request.RunnerCommandResultRequest;
import com.taskforce.tf_api.core.enums.DeliveryCommandKind;
import com.taskforce.tf_api.core.enums.DeliveryCommandStatus;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.enums.IssuePriority;
import com.taskforce.tf_api.core.enums.IssueStatusCategory;
import com.taskforce.tf_api.core.harness.evidence.EvidenceSigner;
import com.taskforce.tf_api.core.harness.rules.HarnessRulesService;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.DeliveryRunCommand;
import com.taskforce.tf_api.core.model.DeliveryRunEvidence;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.IssueStatus;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.DeliveryRunChangeRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunCommandRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunEvidenceRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.repository.IssueStatusRepository;
import com.taskforce.tf_api.core.repository.MissionDossierSealRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.PersonIds;
import com.taskforce.tf_api.core.service.ProjectVisibilityGuard;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Ce que le runner rend d'un ordre, contre un vrai Postgres. Une correction se tape pendant le travail, mais le runner peut
 * rendre ce qu'il en a fait après la fin de la mission : ce résultat entrait au dossier à la suite du dernier sceau, sans
 * qu'aucun ne le couvre, et la page ne le nommait que par sa réserve (R159 de #552, huitième tour, U2). Il entre maintenant
 * comme tout ce qui vient après la fin, et un nouveau sceau le couvre.
 */
@DisplayName("Le résultat d'une correction rendu après la fin de la mission est scellé avec le dossier (Postgres)")
@Import({MissionEvidenceService.class, EvidenceSigner.class, HarnessRulesService.class, PersonIds.class})
class MissionChangesIntegrationTest extends AbstractIntegrationTest {

    @Autowired private UserRepository users;
    @Autowired private WorkspaceRepository workspaces;
    @Autowired private ProjectRepository projects;
    @Autowired private IssueStatusRepository statuses;
    @Autowired private IssueRepository issues;
    @Autowired private DeliveryRunRepository runs;
    @Autowired private DeliveryRunChangeRepository changes;
    @Autowired private DeliveryRunCommandRepository commands;
    @Autowired private DeliveryRunEvidenceRepository events;
    @Autowired private MissionDossierSealRepository seals;
    @Autowired private MissionEvidenceService evidence;
    @Autowired private HarnessRulesService rules;

    @Test
    @DisplayName("une correction prise pendant le travail, son résultat rendu après la fin : plus d'événement après le dernier sceau")
    void a_correction_answered_after_the_end_is_sealed_again() {
        User ada = users.save(User.builder().keycloakId("kc-ada-changes").email("ada@changes-it.dev").displayName("Ada").isActive(true).build());
        Workspace workspace = workspaces.save(Workspace.builder().name("Changes").slug("ws-changes-it").owner(ada).build());
        Project project = projects.save(Project.builder().workspace(workspace).name("Website").identifier("WEB").createdBy(ada).build());
        IssueStatus backlog = statuses.save(IssueStatus.builder().project(project).name("Backlog").category(IssueStatusCategory.BACKLOG)
            .position((short) 0).build());
        Issue issue = issues.saveAndFlush(Issue.builder().project(project).status(backlog).reporter(ada).sequenceNumber(1)
            .title("Fix the footer links").description("They point to the old site.").priority(IssuePriority.MEDIUM).build());
        DeliveryRun run = runs.saveAndFlush(DeliveryRun.builder().issue(issue).providerKey(ClaudeCodeProvider.KEY).model("sonnet")
            .status(DeliveryRunStatus.RUNNING).startedBy(ada).claimedBy("tf-runner-ada").origin("app").build());
        evidence.open(run, rules.bundleFor(workspace, new HarnessRulesService.Work(project.getId(), null, ada.getId())), "tf-runner-ada",
            Map.of());
        // La correction, tapée pendant le travail : le runner a pris l'ordre.
        LocalDateTime now = LocalDateTime.now();
        DeliveryRunCommand command = commands.save(DeliveryRunCommand.builder().run(run).kind(DeliveryCommandKind.CORRECTION)
            .text("Use tabs.").requestedBy(ada).createdAt(now).takenAt(now).status(DeliveryCommandStatus.RUNNING).build());
        // La mission finit, et son dossier se scelle, avant que le runner ne rende ce qu'il a fait de la correction.
        run.setStatus(DeliveryRunStatus.DONE);
        run.setEndedAt(now);
        evidence.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "The footer links.", null, null));
        MissionChangesService service = new MissionChangesService(runs, changes, commands, users, mock(ProjectVisibilityGuard.class),
            evidence, mock(RunnerPresenceService.class), rules);

        service.finishCommand(command.getId(), new RunnerIdentity("tf-runner-ada", "ada@changes-it.dev"),
            new RunnerCommandResultRequest(true, "Read at the next step.", null, null, null, null, null, null));

        DeliveryRunEvidence last = events.findTopByRunIdOrderBySeqDesc(run.getId()).orElseThrow();
        assertThat(last.getType()).isEqualTo("note");
        assertThat(last.getData()).contains("\"kind\":\"correction\"");
        assertThat(seals.findTopByRunIdOrderBySeqDesc(run.getId()).orElseThrow().getSeq()).isEqualTo(last.getSeq());
    }
}
