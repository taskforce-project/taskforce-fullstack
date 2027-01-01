package com.taskforce.tf_api.core.service.delivery;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.dto.request.RunnerApprovalRequest;
import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.dto.response.DeliveryOpenApprovalResponse;
import com.taskforce.tf_api.core.dto.response.DeliveryRunActivityResponse;
import com.taskforce.tf_api.core.dto.response.RunnerApprovalResponse;
import com.taskforce.tf_api.core.enums.DeliveryApprovalStatus;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.harness.rules.HarnessRulesService;
import com.taskforce.tf_api.core.harness.rules.RulesBundle;
import com.taskforce.tf_api.core.harness.rules.RulesEngine;
import com.taskforce.tf_api.core.harness.rules.RulesFloor;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.DeliveryRunApproval;
import com.taskforce.tf_api.core.model.DeliveryRunApprovalSignature;
import com.taskforce.tf_api.core.model.DeliveryRunEvent;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.service.agent.CortexGate;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.model.WorkspaceMember;
import com.taskforce.tf_api.core.repository.DeliveryRunApprovalRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunApprovalSignatureRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.service.rules.RuleApprovers;
import com.taskforce.tf_api.core.repository.DeliveryRunEventRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.NotificationService;
import com.taskforce.tf_api.core.service.ProjectVisibilityGuard;
import com.taskforce.tf_api.core.service.brain.BrainAccessGuard;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ForbiddenException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Activité d'un run du runner local : chronologie en direct (OSS-5.3) et demandes de validation (OSS-5.4).
 *
 * <p>Côté runner, l'autorité (run tenu par CE runner, délégué par son propriétaire) est vérifiée par
 * {@link LocalRunnerService} avant tout appel ici. Côté utilisateur, la chronologie se lit comme le run (projet
 * visible), mais une demande ne se décide que par la personne qui a délégué : l'action s'exécute sur SA machine.</p>
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class DeliveryActivityService {

    /** Plafond de la chronologie d'un run : au-delà, les événements sont ignorés (le run, lui, continue). */
    static final int MAX_EVENTS_PER_RUN = 500;
    static final int MAX_TEXT = 2000;
    /**
     * Ce qu'une demande d'accord garde de l'action : tout ce que {@code RunnerApprovalRequest.summary} accepte (V136). La
     * personne accorde ce qu'elle lit, la demande ne coupe donc pas ce que le runner envoie.
     */
    static final int MAX_SUMMARY = 4000;
    /** Lecture d'une page de chronologie par le front. */
    static final int PAGE = 200;

    private final DeliveryRunRepository runRepository;
    private final DeliveryRunEventRepository eventRepository;
    private final DeliveryRunApprovalRepository approvalRepository;
    private final UserRepository userRepository;
    private final ProjectVisibilityGuard visibilityGuard;
    private final BrainAccessGuard access;
    private final NotificationService notificationService;
    private final LocalRunnerSettings settings;
    private final MissionEvidenceService evidenceService;
    private final HarnessRulesService rulesService;
    private final RuleApprovers approvers;
    private final DeliveryRunApprovalSignatureRepository signatureRepository;
    private final WorkspaceMemberRepository workspaceMembers;
    private final ProjectDeliveryFeed feed;

    /**
     * Ce qui va au dossier sans aller à la chronologie affichée : les décisions des règles (une ligne par action la
     * noierait), le brief remis à l'agent, ce que l'agent dit de lui-même au démarrage, et chaque lecture du web à son
     * résultat (la chronologie montre déjà l'appel) ; et l'arbre du travail, les sous-agents et chaque résultat.
     */
    private static final Set<String> EVIDENCE_ONLY = Set.of("decision", "brief", "agent", "read", "output",
        "agent-started", "agent-ended", "done");

    /** La portée d'un accord : une fois, ou pour le reste de la mission (R46). */
    public static final String SCOPE_ONCE = "ONCE";
    public static final String SCOPE_MISSION = "MISSION";
    /** Les règles du socle, que le moteur nomme {@code floor-…}. */
    private static final String FLOOR = "floor-";

    // --------------------------------------------------------------------- runner (autorité déjà vérifiée)

    /**
     * Ajoute des événements à la suite de la chronologie et du dossier de preuve ; le run est verrouillé par
     * l'appelant. La chronologie a son plafond d'affichage ; le dossier, le sien, plus haut, et le dit quand il est atteint.
     * Un événement que le dossier a déjà reçu (un lot renvoyé par le runner) ne revient pas à la chronologie ; un lot
     * perdu y laisse sa marque ({@link MissionEvidenceService#runnerEvent}). Quand la chronologie avance, le topic du
     * projet le dit, une fois par lot, avec la nouvelle étape en cours.
     */
    @Transactional
    public void appendEvents(DeliveryRun run, List<RunnerEventsRequest.Event> events) {
        int seq = eventRepository.maxSeq(run.getId());
        DeliveryRunEvent last = null;
        for (RunnerEventsRequest.Event event : events) {
            if (!evidenceService.runnerEvent(run, event) || EVIDENCE_ONLY.contains(event.kind())) {
                continue;
            }
            if (seq >= MAX_EVENTS_PER_RUN) {
                log.debug("Run {} : chronologie pleine, événement {} gardé au seul dossier de preuve", run.getId(), event.kind());
                continue;
            }
            last = eventRepository.save(DeliveryRunEvent.builder()
                .run(run)
                .seq(++seq)
                .kind(event.kind())
                .tool(blankToNull(event.tool()))
                .text(clip(event.text()))
                .build());
        }
        if (last != null) feed.step(run, last);
    }

    /** Ouvre une demande de l'agent et prévient la personne qui a délégué. */
    @Transactional
    public RunnerApprovalResponse openApproval(DeliveryRun run, String tool, String summary) {
        return openApproval(run, tool, summary, false);
    }

    /**
     * Ouvre une demande de validation et prévient la personne qui a délégué. {@code byRunner} : c'est TaskForce qui
     * demande (sortie, tests, départ), pas l'agent, et la demande le dit (décision J4).
     */
    @Transactional
    public RunnerApprovalResponse openApproval(DeliveryRun run, String tool, String summary, boolean byRunner) {
        return openApproval(run, tool, summary, byRunner, null);
    }

    /**
     * Ouvre une demande avec ce que les règles ont jugé : l'action, la règle qui demande et sa raison, pour que la
     * demande se dise en mots (R78, séance n°13). {@code ruling} est nul pour un runner plus ancien.
     */
    @Transactional
    public RunnerApprovalResponse openApproval(DeliveryRun run, String tool, String summary, boolean byRunner,
                                               RunnerApprovalRequest ruling) {
        // Une demande d'accord ne part jamais sur un fait coupé (R159, troisième tour, C1) : le serveur la rejuge sur les
        // faits qu'il reçoit, et ce qu'une règle de l'entreprise vise (R98) peut se trouver au-delà de la coupe. Refusée
        // comme l'était un fait trop long avant la coupe, et le runner refuse l'action. Le serveur ne s'en remet pas à lui
        // (R159, M5).
        if (ruling != null && ruling.facts() != null && ruling.facts().stream().filter(java.util.Objects::nonNull)
            .flatMap(part -> part.values().stream()).anyMatch(MissionEvidenceService::cutToFit)) {
            throw new BusinessException("A fact of this request was cut to fit the record, so TaskForce cannot judge it "
                + "again: the action is refused. Split it into shorter commands.");
        }
        // Le serveur rejuge l'action avec les mêmes règles (R157) : ce qu'une règle de l'entreprise demande à l'accord
        // (R98), et un refus que le runner n'aurait pas vu, qui clôt la demande aussitôt.
        RulesBundle bundle = bundleOf(run);
        List<Map<String, String>> facts = factsOf(ruling);
        RulesEngine.Decision judged = facts == null ? null : RulesEngine.decideAll(bundle, facts);
        // Une pull request que l'accord de sa poussée couvre (B2) : elle passe sans carte si tout ce que la personne a accordé
        // tient ; sinon elle s'ouvre comme une autre demande, et la carte montre la pull request qui partira.
        String uncovered = null;
        // Pourquoi la personne, qui l'avait accordée avec la poussée, la voit se redemander : la carte le dit (V145).
        String notCovered = null;
        if (ruling != null && ruling.coveredBy() != null) {
            DeliveryRunApproval agreement = approvalRepository.findByIdAndRunIdForUpdate(ruling.coveredBy(), run.getId()).orElse(null);
            DeliveryAgreements.Refusal refusal = DeliveryAgreements.refusal(run, agreement, ruling, facts, judged, LocalDateTime.now());
            uncovered = refusal == null ? null : refusal.why();
            notCovered = refusal == null ? null : refusal.reason();
            if (uncovered == null) {
                return covered(run, tool, summary, agreement, facts, judged);
            }
            log.info("Run {} : la pull request n'est pas couverte par l'accord {} ({})", run.getId(), ruling.coveredBy(), uncovered);
        }
        RulesEngine.Obligations require = judged == null ? ruleObligations(bundle, ruling) : judged.require();
        boolean refused = judged != null && RulesEngine.DENY.equals(judged.effect());
        // La poussée couvre aussi la pull request quand la personne qui a délégué l'accorde seule : une règle qui demande
        // d'autres personnes, ou plus d'une signature, garde la pull request à part. Et seulement sur le dépôt du projet, à une
        // visibilité connue, quand les règles ne refusent pas la pull request (DeliveryAgreements.canCover).
        boolean covers = !refused && ruling != null && ruling.coversPullRequest() && DeliveryAgreements.PUSH.equals(ruling.action())
            && RuleApprovers.ordinary(require) && DeliveryAgreements.canCover(bundle, facts, ruling.delivery(), run);
        DeliveryRunApproval approval = approvalRepository.save(DeliveryRunApproval.builder()
            .run(run)
            .tool(tool.strip())
            .summary(whole(summary))
            .askedBy(byRunner ? "runner" : "agent")
            .action(ruling == null ? null : blankToNull(ruling.action()))
            .ruleId(refused ? judged.rule().id() : ruling == null ? null : blankToNull(ruling.rule()))
            .ruleReason(refused ? clip(judged.rule().reason()) : ruling == null ? null : blankToNull(ruling.reason()))
            .status(refused ? DeliveryApprovalStatus.DENIED : DeliveryApprovalStatus.PENDING)
            .decidedAt(refused ? LocalDateTime.now() : null)
            .approvers(require == null || require.approvers().isEmpty() ? null : require.approvers())
            .signatures(require == null ? 1 : require.signatures())
            .separateRoles(require != null && require.separate())
            .binding(binds(bundle, facts, judged, require, ruling))
            .expiresAt(LocalDateTime.now().plus(settings.approvalTimeout()))
            .covers(covers ? DeliveryRunApproval.PR_OPEN : null)
            .delivery(ruling != null && ruling.delivery() != null ? DeliveryAgreements.of(ruling.delivery(), facts) : null)
            .notCovered(notCovered)
            .notCoveredBy(notCovered == null ? null : ruling.coveredBy())
            .unshownCommits(unshown(ruling))
            .build());
        Map<String, Object> asked = approvalData(approval);
        if (approval.getDelivery() != null) {
            if (covers) asked.put("covers", List.of(DeliveryRunApproval.PR_OPEN));
            asked.put("delivery", deliveryData(run, approval.getDelivery()));
            if (uncovered != null) asked.put("notCovered", Map.of("by", ruling.coveredBy(), "why", uncovered));
        }
        asked.put("askedBy", approval.getAskedBy());
        asked.put("effect", refused ? "deny" : "ask");
        // La personne à qui l'on demande, par son identifiant opaque comme partout dans la chaîne (R159, M6).
        asked.put("asked", run.getStartedBy() != null ? evidenceService.person(run, run.getStartedBy()).id() : null);
        if (require != null) {
            // Ceux qui peuvent accorder, chaque personne par son identifiant opaque, jamais par celui des règles (R159, N3).
            asked.put("require", Map.of("approvers", evidenceService.approvers(run, require.approvers()), "signatures",
                require.signatures(), "separate", require.separate()));
        }
        // L'action exacte que la personne accordera (TF-J2-7) : l'empreinte de l'entrée de l'outil et, pour une écriture,
        // celle du contenu que le fichier aura ; les faits jugés, pour qu'un tiers rejuge la demande.
        if (ruling != null && ruling.input() != null) asked.put("input", ruling.input());
        // L'appel que la personne accorde, par son numéro dans la mission : la demande, son jugement et son résultat le portent.
        if (ruling != null && ruling.work() != null) asked.putAll(MissionWorkTree.place(MissionWorkTree.sound(ruling.work())));
        if (ruling != null && ruling.written() != null) asked.put("written", MissionEvidenceService.written(ruling.written()));
        if (facts != null) asked.put("facts", MissionEvidenceService.facts(facts));
        evidenceService.append(run, "action.decided", MissionEvidenceService.Actor.SERVER, asked);
        if (!refused) {
            for (User signer : signers(run, approval.obligations())) {
                notificationService.notifyAgentApproval(run.getIssue(), signer, approval.getTool(), approval.getSummary(), byRunner);
            }
        }
        feed.approval(run, approval);
        log.info("Run {} : validation {} demandée ({}){}", run.getId(), approval.getId(), approval.getTool(),
            refused ? ", refusée par les règles du serveur" : "");
        return toRunnerResponse(approval);
    }

    /**
     * Combien de commits partent sans tenir sur une carte, que la carte dit : une poussée sans la pull request qui la suivra,
     * faute de place, puis cette pull request, demandée seule sans ses commits. Null pour toute autre demande.
     */
    private static Integer unshown(RunnerApprovalRequest ruling) {
        if (ruling == null || ruling.unshownCommits() == null) return null;
        boolean push = ruling.delivery() == null && DeliveryAgreements.PUSH.equals(ruling.action());
        boolean pullRequest = ruling.delivery() != null && DeliveryRunApproval.PR_OPEN.equals(ruling.action())
            && (ruling.delivery().commits() == null || ruling.delivery().commits().isEmpty());
        return push || pullRequest ? ruling.unshownCommits() : null;
    }

    /** Les faits que le runner a jugés, nettoyés, pour les rejuger ; null quand il ne les a pas envoyés (runner plus ancien). */
    private static List<Map<String, String>> factsOf(RunnerApprovalRequest ruling) {
        if (ruling == null || ruling.facts() == null || ruling.facts().isEmpty()) {
            return null;
        }
        List<Map<String, String>> facts = new ArrayList<>();
        for (Map<String, String> part : ruling.facts()) {
            Map<String, String> clean = new LinkedHashMap<>();
            if (part != null) {
                part.forEach((k, v) -> {
                    if (k != null && v != null) clean.put(k, v);
                });
            }
            // Ce que le runner demande, c'est un agent qui le fait : jugé comme tel, quoi que disent ses faits (R157).
            clean.put("actor", "agent");
            facts.add(clean);
        }
        return facts;
    }

    /**
     * La décision lie-t-elle ? Une couche de l'entreprise, une règle qui porte des obligations (qui accorde, combien de
     * signatures, un seuil) ou le socle, pour l'appel ou l'un de ses morceaux qui demandent : un accord n'y vaudra qu'une
     * fois. Sans les faits (runner plus ancien), la règle qu'il a nommée, d'après les règles en vigueur.
     */
    private static boolean binds(RulesBundle bundle, List<Map<String, String>> facts, RulesEngine.Decision judged,
                                 RulesEngine.Obligations require, RunnerApprovalRequest ruling) {
        if (!RuleApprovers.ordinary(require)) {
            return true;
        }
        if (judged != null) {
            if (binding(judged)) {
                return true;
            }
            for (Map<String, String> part : facts) {
                RulesEngine.Decision decision = RulesEngine.decide(bundle, part);
                if (RulesEngine.ASK.equals(decision.effect()) && binding(decision)) {
                    return true;
                }
            }
            return false;
        }
        String ruleId = ruling == null ? null : blankToNull(ruling.rule());
        if (ruleId == null) {
            return false;
        }
        return ruleId.startsWith(FLOOR) || bundle.rules().stream()
            .anyMatch(r -> ruleId.equals(r.id()) && (r.layer() != null || (r.when() != null && r.when().over() != null)));
    }

    /** Une décision qui lie : sa règle vient d'une couche de l'entreprise ou du socle, porte un seuil ou des obligations. */
    private static boolean binding(RulesEngine.Decision decision) {
        RulesBundle.Rule rule = decision.rule();
        return !RuleApprovers.ordinary(decision.require()) || (rule != null && (rule.layer() != null
            || rule.id().startsWith(FLOOR) || (rule.when() != null && rule.when().over() != null)));
    }

    /** Ce que demande la règle que le runner a nommée, d'après les règles en vigueur, quand il n'a pas envoyé ses faits. */
    private RulesEngine.Obligations ruleObligations(RulesBundle bundle, RunnerApprovalRequest ruling) {
        String ruleId = ruling == null ? null : blankToNull(ruling.rule());
        if (ruleId == null) {
            return null;
        }
        return bundle.rules().stream()
            .filter(r -> ruleId.equals(r.id()) && RulesEngine.ASK.equals(r.effect()) && r.require() != null)
            .findFirst()
            .map(r -> new RulesEngine.Obligations(
                r.require().approvers() == null || r.require().approvers().isEmpty() ? List.of() : List.of(r.require().approvers()),
                r.require().signatures() == null ? 1 : Math.max(1, r.require().signatures()),
                Boolean.TRUE.equals(r.require().separate())))
            .filter(o -> !o.addsNothing())
            .orElse(null);
    }

    private RulesBundle bundleOf(DeliveryRun run) {
        Project project = run.getIssue().getProject();
        return rulesService.bundleFor(project.getWorkspace(), new HarnessRulesService.Work(project.getId(), null,
            run.getStartedBy() == null ? null : run.getStartedBy().getId()));
    }

    /**
     * Les personnes qui peuvent signer un accord : la personne qui a délégué pour un accord ordinaire ; sinon les membres
     * de l'espace qui voient le projet et que l'accord désigne.
     */
    private List<User> signers(DeliveryRun run, RulesEngine.Obligations require) {
        if (RuleApprovers.ordinary(require)) {
            return run.getStartedBy() == null ? List.of() : List.of(run.getStartedBy());
        }
        Project project = run.getIssue().getProject();
        Long delegator = run.getStartedBy() == null ? null : run.getStartedBy().getId();
        return workspaceMembers.findByWorkspaceId(project.getWorkspace().getId()).stream()
            .map(WorkspaceMember::getUser)
            .filter(u -> visibilityGuard.canView(project, u.getId()))
            .filter(u -> approvers.maySign(require, project.getWorkspace().getId(), project.getId(), delegator, u.getId()))
            .toList();
    }

    /** État d'une demande ; une demande restée sans réponse au-delà de son échéance passe EXPIRED ici. */
    @Transactional
    public RunnerApprovalResponse approvalStatus(DeliveryRun run, Long approvalId) {
        DeliveryRunApproval approval = approvalRepository.findByIdAndRunId(approvalId, run.getId())
            .orElseThrow(() -> new ResourceNotFoundException("Approval request not found"));
        expireIfDue(approval, LocalDateTime.now());
        return toRunnerResponse(approval);
    }

    /**
     * Run terminé : ses demandes encore ouvertes ne recevront plus de réponse utile, et le dossier le dit, une fois chacune
     * (une lecture qui close la même demande au même moment ne l'écrit pas une seconde fois).
     */
    @Transactional
    public void closeApprovals(DeliveryRun run) {
        LocalDateTime now = LocalDateTime.now();
        for (DeliveryRunApproval approval : approvalRepository.findByRunIdOrderByCreatedAtAsc(run.getId())) {
            if (approval.getStatus() == DeliveryApprovalStatus.PENDING && approvalRepository.expireIfPending(approval.getId(), now,
                    DeliveryApprovalStatus.PENDING, DeliveryApprovalStatus.EXPIRED) == 1) {
                approval.setStatus(DeliveryApprovalStatus.EXPIRED);
                recordUnanswered(run, approval, "The mission ended before an answer.");
            }
        }
        // Une demande ouverte pendant la clôture, que la liste n'avait pas encore : close aussi.
        approvalRepository.expirePending(run.getId(), now, DeliveryApprovalStatus.PENDING, DeliveryApprovalStatus.EXPIRED);
        notificationService.readAgentApprovals(run.getIssue(), run.getStartedBy());
    }

    // --------------------------------------------------------------------- personne connectée

    /**
     * Ce qui attend vraiment la personne dans l'espace (R128, séance n°19), une ligne par mission : ses demandes encore
     * ouvertes, sur les projets qu'elle voit. La source de vérité est la demande, pas sa notification : rien ne marquait
     * lue une notification dont la demande était tranchée, échue ou orpheline.
     */
    @Transactional(readOnly = true)
    public List<DeliveryOpenApprovalResponse> openApprovals(String slug, Long userId) {
        Workspace workspace = access.resolveAndAuthorize(slug, userId);
        List<Long> projectIds = visibilityGuard.viewableProjectIds(workspace.getId(), userId);
        if (projectIds.isEmpty()) return List.of();
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime aliveSince = now.minus(settings.heartbeatTimeout());
        Map<Long, DeliveryOpenApprovalResponse> rows = new LinkedHashMap<>();
        approvalRepository.findOpen(projectIds, userId, DeliveryApprovalStatus.PENDING, now,
                DeliveryRunStatus.RUNNING, aliveSince)
            .forEach(row -> rows.put(row.getRunId(), new DeliveryOpenApprovalResponse(row.getRunId(), row.getIssueId(),
                row.getSequenceNumber() == null ? null : row.getProjectIdentifier() + "-" + row.getSequenceNumber(),
                row.getIssueTitle(), row.getProjectId(), row.getRequests())));
        // Les accords qu'une règle de l'entreprise adresse à des personnes désignées (R98) : ceux que cette personne peut
        // encore signer.
        for (DeliveryRunApproval approval : approvalRepository.findOpenWithObligations(projectIds,
                DeliveryApprovalStatus.PENDING, now, DeliveryRunStatus.RUNNING, aliveSince)) {
            DeliveryRun run = approval.getRun();
            if (!canSign(run, approval, userId)) continue;
            Issue issue = run.getIssue();
            DeliveryOpenApprovalResponse current = rows.get(run.getId());
            long requests = current == null ? 1 : current.requests() + 1;
            rows.put(run.getId(), new DeliveryOpenApprovalResponse(run.getId(), issue.getId(),
                issue.getSequenceNumber() == null ? null : issue.getProject().getIdentifier() + "-" + issue.getSequenceNumber(),
                issue.getTitle(), issue.getProject().getId(), requests));
        }
        return List.copyOf(rows.values());
    }

    /** Cette personne peut-elle encore répondre à cette demande ? Elle doit pouvoir la signer, et ne pas l'avoir déjà fait. */
    private boolean canSign(DeliveryRun run, DeliveryRunApproval approval, Long userId) {
        if (approval.getStatus() != DeliveryApprovalStatus.PENDING) return false;
        RulesEngine.Obligations require = approval.obligations();
        Project project = run.getIssue().getProject();
        Long delegator = run.getStartedBy() == null ? null : run.getStartedBy().getId();
        if (!approvers.maySign(require, project.getWorkspace().getId(), project.getId(), delegator, userId)) return false;
        return RuleApprovers.ordinary(require) || !signatureRepository.existsByApprovalIdAndUserId(approval.getId(), userId);
    }

    /** Chronologie après {@code after} et demandes du run, si le projet est visible par cette personne. */
    @Transactional
    public DeliveryRunActivityResponse activity(String slug, Long runId, int after, Long userId) {
        DeliveryRun run = scopedRun(slug, runId);
        visibilityGuard.assertCanView(run.getIssue().getProject(), userId);
        LocalDateTime now = LocalDateTime.now();

        List<DeliveryRunActivityResponse.Event> events = eventRepository
            .findByRunIdAndSeqGreaterThanOrderBySeqAsc(runId, Math.max(after, 0), PageRequest.of(0, PAGE)).stream()
            .map(e -> new DeliveryRunActivityResponse.Event(e.getSeq(), e.getKind(), e.getTool(), e.getText(), e.getCreatedAt()))
            .toList();
        List<DeliveryRunActivityResponse.Approval> approvals = approvalRepository.findByRunIdOrderByCreatedAtAsc(runId).stream()
            .peek(a -> expireIfDue(a, now))
            .map(a -> approvalView(run, a, userId))
            .toList();
        return new DeliveryRunActivityResponse(events, approvals);
    }

    /**
     * Les demandes encore ouvertes de ces missions, par mission (la vue du projet, R166), avec les champs de la chronologie :
     * {@code canDecide} pour cette personne, comme les règles de l'espace en décident ({@link RuleApprovers}). Une demande
     * échue passe EXPIRED ici, comme à la lecture de la chronologie. Seule une mission qui attend encore des réponses en a,
     * avec la règle de « Waiting for you » ({@link #openApprovals}) : en cours, et son runner donne signe de vie
     * ({@link DeliveryRun#awaitsAnswers}). L'appelant a vérifié que la personne voit le projet de ces missions.
     */
    @Transactional
    public Map<Long, List<DeliveryRunActivityResponse.Approval>> pendingApprovals(Collection<DeliveryRun> runs, Long userId) {
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime aliveSince = now.minus(settings.heartbeatTimeout());
        Map<Long, DeliveryRun> running = new LinkedHashMap<>();
        for (DeliveryRun run : runs) {
            if (run.awaitsAnswers(aliveSince)) running.put(run.getId(), run);
        }
        if (running.isEmpty()) return Map.of();
        Map<Long, List<DeliveryRunActivityResponse.Approval>> pending = new LinkedHashMap<>();
        for (DeliveryRunApproval approval : approvalRepository.findByRunIdInAndStatusOrderByCreatedAtAsc(running.keySet(),
                DeliveryApprovalStatus.PENDING)) {
            DeliveryRun run = running.get(approval.getRun().getId());
            if (run == null) continue;
            if (!expireIfDue(approval, now)) continue;
            pending.computeIfAbsent(run.getId(), id -> new ArrayList<>()).add(approvalView(run, approval, userId));
        }
        return pending;
    }

    /**
     * Une demande telle que la chronologie et la vue du projet la montrent. {@code canDecide} : cette personne peut encore y
     * répondre, comme {@link #decide} l'accepterait.
     */
    private DeliveryRunActivityResponse.Approval approvalView(DeliveryRun run, DeliveryRunApproval a, Long userId) {
        Long workspaceId = run.getIssue().getProject().getWorkspace().getId();
        RulesEngine.Obligations require = a.obligations();
        List<DeliveryRunApprovalSignature> allowed = RuleApprovers.ordinary(require) ? List.of()
            : signatureRepository.findByApprovalIdOrderBySignedAtAsc(a.getId()).stream()
                .filter(DeliveryRunApprovalSignature::isAllow).toList();
        // Qui a signé, et quand : chaque signature garde son heure, celle de la décision finale n'est que la dernière.
        List<String> signedBy = allowed.stream().map(s -> displayName(s.getUser())).toList();
        List<LocalDateTime> signedAt = allowed.stream().map(DeliveryRunApprovalSignature::getSignedAt).toList();
        return new DeliveryRunActivityResponse.Approval(a.getId(), a.getTool(), a.getSummary(), a.getStatus().name(),
            a.getCreatedAt(), a.getExpiresAt(), a.getDecidedAt(), displayName(a.getDecidedBy()),
            canSign(run, a, userId), a.getAskedBy(), a.getAction(), a.getRuleId(), reasonOf(run, a), a.getScope(),
            approvers.labels(require, workspaceId), require == null ? 1 : require.signatures(),
            require != null && require.separate(), signedBy, a.isBinding(), signedAt, a.coversPullRequest(), a.getChoice(),
            a.getDelivery() == null ? null : new DeliveryRunActivityResponse.Delivery(a.getDelivery().title(),
                a.getDelivery().body(), a.getDelivery().head(), a.getDelivery().base(), a.getDelivery().repo(),
                a.getDelivery().commits() == null ? null : a.getDelivery().commits().stream()
                    .map(c -> new DeliveryRunActivityResponse.Commit(c.sha(), c.message())).toList(),
                a.getDelivery().visibility(), a.getDelivery().files(),
                a.getDelivery().facts() == null ? null : a.getDelivery().facts().get("branch"), a.getDelivery().filesUnknown()),
            a.getCoveredBy(), notCovered(run, a), a.getUnshownCommits());
    }

    /**
     * Pourquoi une pull request se demande quand la personne l'avait accordée avec sa poussée : la raison, l'heure de cet
     * accord et la visibilité qu'elle avait vue ; null pour une autre demande, ou quand l'accord n'est plus de ce run.
     */
    private DeliveryRunActivityResponse.NotCovered notCovered(DeliveryRun run, DeliveryRunApproval a) {
        if (a.getNotCovered() == null || a.getNotCoveredBy() == null) {
            return null;
        }
        return approvalRepository.findByIdAndRunId(a.getNotCoveredBy(), run.getId())
            .map(agreement -> new DeliveryRunActivityResponse.NotCovered(a.getNotCovered(), agreement.getDecidedAt(),
                agreement.getDelivery() == null ? null : agreement.getDelivery().visibility()))
            .orElse(null);
    }

    /**
     * La raison qu'une demande donne à la personne : celle de sa règle. Le socle demande pour trois choses à la fois, dont un
     * contenu du dehors : quand la mission est partie avec lui en main, la tâche elle-même ou l'un de ses commentaires, sa
     * phrase dit d'où il vient, au lieu d'une lecture du dehors qui n'a peut-être pas eu lieu (R161 de #595, F1), dans les
     * mots de la carte de Cortex (R161 de #598, M1). L'agent a pu lire le web ensuite : la phrase reste vraie. Le dossier ne
     * garde que la règle, jamais cette phrase.
     */
    private String reasonOf(DeliveryRun run, DeliveryRunApproval a) {
        if (!RulesFloor.THREE_AT_ONCE.id().equals(a.getRuleId())) return a.getRuleReason();
        MissionEvidenceService.AtStart start = evidenceService.atStart(run.getId());
        Issue task = run.getIssue();
        String key = task.getSequenceNumber() == null ? null : task.getProject().getIdentifier() + "-" + task.getSequenceNumber();
        String why = CortexGate.checkBefore("This mission's agent",
            outsideSinceStart(key, start.importedFrom(), start.writtenByAgent(), start.commentByAgent()));
        return why == null ? a.getRuleReason() : why;
    }

    /**
     * Le contenu du dehors qu'une mission avait en main dès son départ (F1), par son origine, avec la clé de sa tâche : la
     * tâche importée, son texte ou l'un de ses commentaires écrits par un agent. Vide quand la mission n'en avait pas : la
     * raison de la règle vaut alors.
     */
    static Map<String, Set<String>> outsideSinceStart(String key, String importedFrom, boolean writtenByAgent,
                                                      boolean commentByAgent) {
        return outsideSinceStart(key, importedFrom, writtenByAgent, commentByAgent, false, Set.of());
    }

    /**
     * Le même, avec ce que la mission lit encore de sa tâche (V142) : une ligne de sa checklist qu'un agent a écrite, et les
     * notes du dehors qu'elle lit en entier, chacune par sa clé ({@code note-<id>}), qui ne se montre pas. L'agent à
     * l'essai le dit quand il s'arrête sans poster, et en tire {@code untrusted}.
     */
    static Map<String, Set<String>> outsideSinceStart(String key, String importedFrom, boolean writtenByAgent,
                                                      boolean commentByAgent, boolean checklistByAgent, Set<String> notes) {
        Map<String, Set<String>> whence = new LinkedHashMap<>();
        Set<String> task = key == null ? Set.of() : Set.of(key);
        if (importedFrom != null) whence.put(CortexGate.IMPORTED, task);
        if (writtenByAgent) whence.put(CortexGate.WRITTEN_BY_AGENT, task);
        if (commentByAgent) whence.put(CortexGate.COMMENT_BY_AGENT, task);
        if (checklistByAgent) whence.put(CortexGate.CHECKLIST_BY_AGENT, task);
        if (notes != null && !notes.isEmpty()) whence.put(CortexGate.NOTE_FROM_OUTSIDE, notes);
        return whence;
    }

    /** Autorise une fois, ou refuse, une action de l'agent. */
    @Transactional
    public void decide(String slug, Long runId, Long approvalId, boolean allow, Long userId) {
        decide(slug, runId, approvalId, allow, false, userId);
    }

    /** Autorise ou refuse une action de l'agent, sans dire pourquoi. */
    @Transactional
    public String decide(String slug, Long runId, Long approvalId, boolean allow, boolean forMission, Long userId) {
        return decide(slug, runId, approvalId, allow, forMission, null, userId);
    }

    /**
     * Autorise ou refuse une action de l'agent. Réservé à la personne qui a délégué, tant que la demande attend. Un accord
     * {@code forMission} vaut pour le reste de la mission (R46) : le runner ne redemande plus ce que la même règle demande.
     * Une décision qui lie (une couche de l'entreprise, des obligations, le socle) ne s'accorde qu'une fois.
     *
     * @param reason pourquoi, en une ligne, si la personne le dit : il entre au dossier de preuve avec la décision (ou la
     *     signature), sans les espaces qui l'entourent ; vide, il n'y entre pas. Il ne change rien d'autre à la décision.
     * @return la portée enregistrée ({@link #SCOPE_ONCE} ou {@link #SCOPE_MISSION}), ou nul quand seule la signature est
     *     enregistrée et que la demande attend encore les autres personnes que la règle désigne
     */
    @Transactional
    public String decide(String slug, Long runId, Long approvalId, boolean allow, boolean forMission, String reason,
                         Long userId) {
        return decide(slug, runId, approvalId, allow, forMission, reason, null, userId);
    }

    /**
     * Comme la décision ci-dessus ; {@code choice} : pour une poussée qui couvre la pull request (B2), ce que la personne
     * accorde, la poussée et la pull request ({@code PUSH_AND_OPEN}) ou la poussée seule ({@code PUSH_ONLY}). Un accord sans
     * choix vaut la poussée seule : la pull request ne s'accorde que là où son texte se lit en entier, sur la carte qui
     * offre le choix. Ignoré pour une autre demande.
     */
    @Transactional
    public String decide(String slug, Long runId, Long approvalId, boolean allow, boolean forMission, String reason,
                         String choice, Long userId) {
        String why = blankToNull(reason);
        DeliveryRun run = scopedRun(slug, runId);
        Project project = run.getIssue().getProject();
        visibilityGuard.assertCanView(project, userId);
        // La ligne de la demande, verrouillée : deux signatures qui arrivent ensemble se comptent l'une après l'autre.
        DeliveryRunApproval approval = approvalRepository.findByIdAndRunIdForUpdate(approvalId, runId)
            .orElseThrow(() -> new ResourceNotFoundException("Approval request not found"));
        RulesEngine.Obligations require = approval.obligations();
        Long delegator = run.getStartedBy() == null ? null : run.getStartedBy().getId();
        if (!approvers.maySign(require, project.getWorkspace().getId(), project.getId(), delegator, userId)) {
            throw new ForbiddenException(RuleApprovers.ordinary(require)
                ? "Only the person who delegated this task can answer: the action runs on their machine."
                : "Your workspace's rules ask other people to approve this request.");
        }
        LocalDateTime now = LocalDateTime.now();
        boolean open = expireIfDue(approval, now);
        // Échue : close ici, ou par une autre lecture au même moment (la demande attend encore ici, plus en base).
        boolean expired = approval.getStatus() == DeliveryApprovalStatus.EXPIRED
            || (!open && approval.getStatus() == DeliveryApprovalStatus.PENDING);
        if (expired || run.getStatus() != DeliveryRunStatus.RUNNING) {
            throw new BusinessException("This request has expired: the agent already went on without it.");
        }
        if (!open) {
            throw new BusinessException("This request was already answered.");
        }
        User person = userRepository.getReferenceById(userId);
        if (!RuleApprovers.ordinary(require)) {
            // Une règle de l'entreprise (R98) : chaque personne signe une fois ; un refus suffit, l'accord vient quand les
            // signatures réunissent ce que la règle demande.
            if (signatureRepository.existsByApprovalIdAndUserId(approval.getId(), userId)) {
                throw new BusinessException("You already answered this request.");
            }
            signatureRepository.save(DeliveryRunApprovalSignature.builder()
                .approval(approval).user(person).allow(allow).signedAt(now).build());
            List<Long> allowed = signatureRepository.findByApprovalIdOrderBySignedAtAsc(approval.getId()).stream()
                .filter(DeliveryRunApprovalSignature::isAllow)
                .map(s -> s.getUser() == null ? null : s.getUser().getId())
                .toList();
            if (allow && !approvers.complete(require, project.getWorkspace().getId(), project.getId(), allowed)) {
                Map<String, Object> signed = approvalData(approval);
                signed.put("decision", "SIGNED");
                signed.put("signatures", allowed.size());
                if (why != null) signed.put("reason", why);
                evidenceService.append(run, "human.decision", personActor(run, userId), signed);
                // Une signature de plus : la demande attend encore, mais qui a signé et qui peut encore signer ont changé.
                feed.approval(run, approval);
                log.info("Run {} : validation {} signée par {} ({} sur {})", runId, approvalId, userId, allowed.size(),
                    require.signatures());
                return null;
            }
        }
        approval.setStatus(allow ? DeliveryApprovalStatus.ALLOWED : DeliveryApprovalStatus.DENIED);
        // L'accord d'une livraison vaut pour elle seule, jamais pour le reste de la mission.
        approval.setScope(allow && forMission && !approval.isBinding() && !approval.coversPullRequest() ? SCOPE_MISSION : SCOPE_ONCE);
        // Sans choix, la poussée seule : seule la carte qui montre la pull request entière offre « Push and open ».
        if (allow && approval.coversPullRequest()) approval.setChoice(choice == null ? DeliveryRunApproval.PUSH_ONLY : choice);
        approval.setDecidedAt(now);
        approval.setDecidedBy(person);
        approvalRepository.save(approval);
        readNotificationsIfSettled(run);
        for (User signer : signers(run, require)) {
            if (!Objects.equals(signer.getId(), delegator)) notificationService.readAgentApprovals(run.getIssue(), signer);
        }
        Map<String, Object> decided = approvalData(approval);
        decided.put("decision", approval.getStatus().name());
        decided.put("scope", approval.getScope());
        if (approval.getChoice() != null) decided.put("choice", approval.getChoice());
        if (why != null) decided.put("reason", why);
        evidenceService.append(run, "human.decision", personActor(run, userId), decided);
        feed.approval(run, approval);
        log.info("Run {} : validation {} {} par {}", runId, approvalId, approval.getStatus(), userId);
        return approval.getScope();
    }

    /**
     * La personne qui décide, telle que le dossier la nomme : son identifiant opaque, son courriel et son nom à côté de la
     * chaîne (R159, M6), comme pour la personne qui a délégué.
     */
    private MissionEvidenceService.Actor personActor(DeliveryRun run, Long userId) {
        User user = run.getStartedBy() != null && Objects.equals(run.getStartedBy().getId(), userId)
            ? run.getStartedBy() : userRepository.findById(userId).orElse(null);
        return evidenceService.person(run, user);
    }

    // ---------------------------------------------------------------------

    /**
     * Une demande restée sans réponse au-delà de son échéance passe EXPIRED, une seule fois : la ligne ne change que si elle
     * attend encore, et seule la lecture qui l'a close l'écrit au dossier et l'annonce. Une lecture qui en croise une autre
     * ne touche pas à la demande. Rend vrai si la demande attend encore une réponse.
     */
    private boolean expireIfDue(DeliveryRunApproval approval, LocalDateTime now) {
        if (approval.getStatus() != DeliveryApprovalStatus.PENDING) return false;
        if (now.isBefore(approval.getExpiresAt())) return true;
        if (approvalRepository.expireIfPending(approval.getId(), now, DeliveryApprovalStatus.PENDING,
                DeliveryApprovalStatus.EXPIRED) == 1) {
            approval.setStatus(DeliveryApprovalStatus.EXPIRED);
            recordUnanswered(approval.getRun(), approval, "No answer in time.");
            readNotificationsIfSettled(approval.getRun());
            feed.approval(approval.getRun(), approval);
        }
        return false;
    }

    /** La dernière demande ouverte du run vient de se clore : ses notifications d'accord ne restent pas non lues. */
    private void readNotificationsIfSettled(DeliveryRun run) {
        if (approvalRepository.countByRunIdAndStatus(run.getId(), DeliveryApprovalStatus.PENDING) == 0) {
            notificationService.readAgentApprovals(run.getIssue(), run.getStartedBy());
        }
    }

    /** Une demande restée sans réponse : refusée, et ce refus a pour auteur le serveur, pas une personne. */
    private void recordUnanswered(DeliveryRun run, DeliveryRunApproval approval, String reason) {
        Map<String, Object> data = approvalData(approval);
        data.put("effect", "deny");
        data.put("reason", reason);
        evidenceService.append(run, "action.decided", MissionEvidenceService.Actor.SERVER, data);
    }

    /**
     * La pull request que l'accord de sa poussée couvre (B2) : accordée sans carte, au nom de la personne qui a accordé la
     * poussée, une fois. Le dossier dit quel accord la couvre ; l'accord est marqué servi.
     */
    private RunnerApprovalResponse covered(DeliveryRun run, String tool, String summary, DeliveryRunApproval agreement,
                                           List<Map<String, String>> facts, RulesEngine.Decision judged) {
        LocalDateTime now = LocalDateTime.now();
        agreement.setUsedAt(now);
        approvalRepository.save(agreement);
        DeliveryRunApproval approval = approvalRepository.save(DeliveryRunApproval.builder()
            .run(run)
            .tool(tool.strip())
            .summary(whole(summary))
            .askedBy("runner")
            .action(DeliveryRunApproval.PR_OPEN)
            .ruleId(judged.rule() == null ? null : judged.rule().id())
            .ruleReason(judged.rule() == null ? null : clip(judged.rule().reason()))
            .status(DeliveryApprovalStatus.ALLOWED)
            .scope(SCOPE_ONCE)
            .decidedAt(now)
            .decidedBy(agreement.getDecidedBy())
            .binding(true)
            .expiresAt(now)
            .delivery(agreement.getDelivery())
            .coveredBy(agreement.getId())
            .build());
        Map<String, Object> data = approvalData(approval);
        data.put("askedBy", approval.getAskedBy());
        data.put("effect", "allow");
        data.put("coveredBy", agreement.getId());
        data.put("delivery", deliveryData(run, approval.getDelivery()));
        data.put("facts", MissionEvidenceService.facts(facts));
        evidenceService.append(run, "action.decided", MissionEvidenceService.Actor.SERVER, data);
        feed.approval(run, approval);
        log.info("Run {} : pull request couverte par l'accord {} (demande {})", run.getId(), agreement.getId(), approval.getId());
        return toRunnerResponse(approval);
    }

    /**
     * La pull request d'une demande au dossier : son titre et son corps gardés à côté de la chaîne (leur empreinte salée),
     * puis ce que le runner déclare, le commit, la base, le dépôt et sa visibilité ; et ses commits, leurs SHA, et leurs
     * messages en un texte gardé de même ({@link DeliveryAgreements#commitsText}).
     */
    private Map<String, Object> deliveryData(DeliveryRun run, DeliveryRunApproval.Delivery delivery) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("title", evidenceService.ref(run.getId(), "pr.title", delivery.title()));
        data.put("body", evidenceService.ref(run.getId(), "pr.body", delivery.body()));
        data.put("head", delivery.head());
        data.put("base", delivery.base());
        data.put("repo", delivery.repo());
        if (delivery.commits() != null) {
            data.put("commits", delivery.commits().stream().map(DeliveryRunApproval.Commit::sha).toList());
            data.put("messages", evidenceService.ref(run.getId(), "pr.commits", DeliveryAgreements.commitsText(delivery.commits())));
        }
        if (delivery.visibility() != null) data.put("visibility", delivery.visibility());
        // Le nombre de fichiers que la carte a dit, que l'accord couvre : le vérificateur le compare comme le reste.
        if (delivery.files() != null) data.put("files", delivery.files());
        // Le runner n'a pas pu les compter : la carte l'a dit, le dossier aussi.
        if (Boolean.TRUE.equals(delivery.filesUnknown())) data.put("filesUnknown", true);
        return data;
    }

    private static Map<String, Object> approvalData(DeliveryRunApproval approval) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("approval", approval.getId());
        data.put("tool", approval.getTool());
        data.put("summary", approval.getSummary());
        if (approval.getAction() != null) data.put("action", approval.getAction());
        if (approval.getRuleId() != null) data.put("rule", approval.getRuleId());
        return data;
    }

    /** Run du workspace du chemin ; un run d'un autre workspace répond comme un run inexistant. */
    private DeliveryRun scopedRun(String slug, Long runId) {
        DeliveryRun run = runRepository.findById(runId)
            .orElseThrow(() -> new ResourceNotFoundException("Run not found"));
        var project = run.getIssue().getProject();
        if (project == null || project.getWorkspace() == null || !slug.equals(project.getWorkspace().getSlug())) {
            throw new ResourceNotFoundException("Run not found");
        }
        return run;
    }

    private static RunnerApprovalResponse toRunnerResponse(DeliveryRunApproval approval) {
        return new RunnerApprovalResponse(approval.getId(), approval.getStatus().name(), approval.getExpiresAt(), approval.getScope(),
            approval.getSummary() == null ? 0 : approval.getSummary().length(), approval.getChoice());
    }

    private static String displayName(User user) {
        if (user == null) return null;
        return user.getDisplayName() != null ? user.getDisplayName() : user.getEmail();
    }

    private static String clip(String text) {
        return clip(text, MAX_TEXT);
    }

    /**
     * Le texte d'une demande d'accord tel que la personne l'accorde : jamais rogné, un espace ou un U+001C au bord est un
     * caractère de la commande (R159 de #567, L2) ; borné à {@link #MAX_SUMMARY}, sans « ... » et jamais au milieu d'une
     * paire de substitution. La réponse dit au runner ce qui a été gardé, et il refuse l'action quand ce n'est pas tout (M3).
     */
    static String whole(String text) {
        String value = text == null ? "" : text;
        if (value.length() <= MAX_SUMMARY) return value;
        int end = Character.isHighSurrogate(value.charAt(MAX_SUMMARY - 1)) ? MAX_SUMMARY - 1 : MAX_SUMMARY;
        return value.substring(0, end);
    }

    private static String clip(String text, int max) {
        String value = text == null ? "" : text.strip();
        return value.length() > max ? value.substring(0, max - 3) + "..." : value;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.strip();
    }
}
