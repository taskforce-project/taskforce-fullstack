package com.taskforce.tf_api.core.service.delivery;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.dto.request.RunnerApprovalRequest;
import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.dto.request.RunnerReadinessRequest;
import com.taskforce.tf_api.core.dto.request.RunnerResultRequest;
import com.taskforce.tf_api.core.dto.response.RunnerApprovalResponse;
import com.taskforce.tf_api.core.dto.response.RunnerClaimResponse;
import com.taskforce.tf_api.core.dto.response.RunnerEventsResponse;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.harness.rules.HarnessRulesService;
import com.taskforce.tf_api.core.harness.rules.RulesBundle;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.TextOrigin;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.ProjectVisibilityGuard;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ForbiddenException;

import lombok.extern.slf4j.Slf4j;

/**
 * Côté serveur du runner local de délégation (ADR-013) : file d'attente « pull », session déléguée et
 * clôture du run.
 *
 * <p><b>Règle d'autorité</b>, vérifiée à chaque appel : un runner n'agit que sur les runs du provider
 * {@code claude-code} <b>délégués par son propriétaire</b> (claim signé par Keycloak). Il ne peut donc ni
 * voir ni réclamer le travail de quelqu'un d'autre, même dans le même workspace. Tous les refus rendent
 * le même message : un appelant ne doit pas pouvoir déduire quelle vérification a échoué.</p>
 */
@Service
@Slf4j
public class LocalRunnerService {

    /** Nombre de candidats examinés par claim (les runs dont le délégant a perdu ses droits sont écartés). */
    private static final int CLAIM_BATCH = 5;
    private static final String REFUSED = "Invalid delegation session";
    /** Une reprise a en main la conversation de la mission d'avant, qu'elle reprend par sa session (B3). */
    static final String OUTSIDE_SESSION = "session";
    /** Une reprise a en main ce qu'une mission de sa chaîne a lu du web (B3). */
    static final String OUTSIDE_WEB = "web";
    /** Une reprise a en main un texte du dehors qu'une mission de sa chaîne a lu en entier par TaskForce (V142). */
    static final String OUTSIDE_TASKFORCE = "taskforce";
    /** Une reprise a en main ce qu'une commande de sa chaîne, sortie de la copie, a rapporté (ADR-032). */
    static final String OUTSIDE_COMMAND = "command";

    private final DeliveryRunRepository runRepository;
    private final UserRepository userRepository;
    private final ProjectVisibilityGuard visibilityGuard;
    private final DeliveryRunner deliveryRunner;
    private final LocalRunnerSettings settings;
    private final DeliveryActivityService activityService;
    private final HarnessRulesService rulesService;
    private final MissionEvidenceService evidenceService;
    private final RunnerPresenceService presence;
    private final DeliveryAgentProviderRegistry providers;
    private final ProjectDeliveryFeed feed;
    private final MissionSources missionSources;

    public LocalRunnerService(
        DeliveryRunRepository runRepository,
        UserRepository userRepository,
        ProjectVisibilityGuard visibilityGuard,
        DeliveryRunner deliveryRunner,
        LocalRunnerSettings settings,
        DeliveryActivityService activityService,
        HarnessRulesService rulesService,
        MissionEvidenceService evidenceService,
        RunnerPresenceService presence,
        DeliveryAgentProviderRegistry providers,
        ProjectDeliveryFeed feed,
        MissionSources missionSources
    ) {
        this.runRepository = runRepository;
        this.userRepository = userRepository;
        this.visibilityGuard = visibilityGuard;
        this.deliveryRunner = deliveryRunner;
        this.settings = settings;
        this.activityService = activityService;
        this.rulesService = rulesService;
        this.evidenceService = evidenceService;
        this.presence = presence;
        this.providers = providers;
        this.feed = feed;
        this.missionSources = missionSources;
    }

    /**
     * Réclame le plus ancien run en attente du propriétaire du runner, ou vide s'il n'y en a pas.
     *
     * <p>Les droits du délégant sont <b>réévalués ici</b>, pas seulement à la délégation : entre les deux, il
     * a pu perdre l'écriture sur le projet. Un tel run est clos en échec au lieu d'être exécuté.</p>
     */
    @Transactional
    public Optional<RunnerClaimResponse> claim(RunnerIdentity runner) {
        return claim(runner, null);
    }

    /**
     * Comme {@link #claim(RunnerIdentity)}, avec ce que le runner dit de son poste. Si l'agent ne peut pas partir (Claude
     * Code déconnecté, absent, trop ancien), rien n'est remis et l'agent n'est plus proposé à la personne, avec la cause
     * (R37) : la tâche attendrait sinon d'être réclamée pour échouer au démarrage.
     */
    @Transactional
    public Optional<RunnerClaimResponse> claim(RunnerIdentity runner, RunnerReadinessRequest readiness) {
        User owner = activeOwner(runner);
        boolean ready = readiness == null || readiness.ready();
        presence.report(owner.getId(), runner.clientId(),
            ready ? null : Objects.requireNonNullElse(readiness.agentProblem(), "unknown"));
        if (!ready) return Optional.empty();
        List<DeliveryRun> candidates = runRepository.findClaimable(
            ClaudeCodeProvider.KEY, DeliveryRunStatus.QUEUED, owner.getId(), PageRequest.of(0, CLAIM_BATCH));

        for (DeliveryRun candidate : candidates) {
            Long runId = candidate.getId();
            Issue issue = candidate.getIssue();
            Project project = issue.getProject();

            if (!visibilityGuard.canWrite(project, owner.getId())) {
                log.warn("Run {} écarté au claim : {} n'a plus l'écriture sur le projet {}",
                    runId, owner.getId(), project.getId());
                deliveryRunner.complete(runId, new DeliveryPoll(DeliveryRunStatus.FAILED, null, null,
                    "The person who delegated this task no longer has write access to the project."));
                continue;
            }

            LocalDateTime now = LocalDateTime.now();
            // Tout est lu AVANT la mise à jour : elle vide le contexte de persistance (entités détachées).
            RulesBundle rules = rulesService.bundleFor(project.getWorkspace(),
                new HarnessRulesService.Work(project.getId(), null, owner.getId()));
            RunnerClaimResponse.FollowUp followUp = followUpOf(candidate);
            // Les sources fournies (ADR-032) : les adresses de la tâche et des commentaires qui la reprennent, puis celles de
            // l'espace. Les mêmes partent avec la mission et entrent à son dossier.
            List<MissionSources.Source> sources = missionSources.of(issue, project.getWorkspace().getId(),
                followUp == null ? List.of() : followUp.comments().stream().map(RunnerClaimResponse.Comment::text).toList());
            // Le nom du projet, que le brief cite (V142) : un nom du dehors y entre coupé comme un titre, à l'état léger. Un
            // niveau inconnu compte comme marqué.
            TextOrigin projectLevel = project.getOrigin() == null ? TextOrigin.TEXT : project.getOrigin();
            RunnerClaimResponse claim = new RunnerClaimResponse(
                runId,
                issue.getId(),
                project.getIdentifier() + "-" + issue.getSequenceNumber(),
                issue.getTitle(),
                issue.getDescription(),
                project.getId(),
                TextOrigin.titleShown(projectLevel, project.getName()),
                project.getWorkspace().getSlug(),
                project.getRepoFullName(),
                candidate.getModel(),
                now.plus(settings.sessionTtl()),
                rules,
                project.getTestCommand(),
                followUp,
                sources.stream().map(s -> new RunnerClaimResponse.ProvidedSource(s.url(), s.from())).toList(),
                issue.getImportedFrom(),
                issue.writtenOrigin() == TextOrigin.TEXT,
                issue.commentedByAgent(),
                issue.writtenOrigin() == TextOrigin.TITLES,
                projectLevel.marked());

            String externalRef = "runner:" + runner.clientId() + ":" + UUID.randomUUID();
            int won = runRepository.claim(runId, runner.clientId(), externalRef, now,
                DeliveryRunStatus.QUEUED, DeliveryRunStatus.RUNNING);
            if (won == 1) {
                runRepository.recordRules(runId, rules.version(), rules.digest());
                // Une reprise se raccroche à la mission qu'elle continue : son dossier et les commentaires qui la lancent.
                Map<String, Object> extras = new LinkedHashMap<>();
                if (followUp != null) {
                    extras.put("followUpOf", followUp.parentRunId());
                    extras.put("comments", followUp.comments().size());
                    // Ce que la reprise a déjà en main du dehors : le vérificateur cherche alors `untrusted` dès le début (B3).
                    extras.put("outside", followUp.outside());
                }
                // Le dossier s'ouvre avec la demande telle qu'elle part, et le paquet de règles remis au runner (TF-J2-7).
                runRepository.findById(runId).ifPresent(run -> evidenceService.open(run, rules, runner.clientId(), extras, sources));
                // La mise à jour en masse a détaché les entités : les identifiants lus plus haut suffisent à l'annonce.
                feed.run(project.getId(), runId, issue.getId(), DeliveryRunStatus.RUNNING);
                log.info("Run {} réclamé par le runner {} (issue {}, pour {})",
                    runId, runner.clientId(), claim.issueKey(), owner.getId());
                return Optional.of(claim);
            }
            // Perdu : un autre runner du même propriétaire a été plus rapide. On passe au suivant.
        }
        return Optional.empty();
    }

    /**
     * Ce qu'une reprise emporte de la mission qu'elle continue, ou null pour une mission neuve. Le dossier de travail est
     * celui du premier run de la chaîne : Claude Code range ses sessions par dossier.
     *
     * <p>Et le contenu du dehors qu'elle a déjà en main (R158 ; R159 de #570, B3) : la conversation de la mission d'avant,
     * quand elle la reprend par sa session, ce qu'une mission de sa chaîne a lu du web, que son dossier garde, un texte du
     * dehors qu'elle a lu en entier par TaskForce, et ce qu'une de ses commandes sorties de la copie a rapporté. Le runner
     * part alors avec {@code untrusted}, comme pour une issue importée.</p>
     */
    private RunnerClaimResponse.FollowUp followUpOf(DeliveryRun run) {
        DeliveryRun parent = run.getParentRun();
        if (parent == null) return null;
        List<Long> chain = new ArrayList<>();
        DeliveryRun root = parent;
        chain.add(root.getId());
        while (root.getParentRun() != null) {
            root = root.getParentRun();
            chain.add(root.getId());
        }
        List<RunnerClaimResponse.Comment> comments = run.getFollowUp() == null ? List.of() : run.getFollowUp().stream()
            .map(c -> new RunnerClaimResponse.Comment(String.valueOf(c.get("path")), ((Number) c.get("line")).intValue(),
                String.valueOf(c.get("side")), String.valueOf(c.get("text"))))
            .toList();
        List<String> outside = new ArrayList<>();
        if (parent.getAgentSession() != null && !parent.getAgentSession().isBlank()) outside.add(OUTSIDE_SESSION);
        if (evidenceService.readTheWeb(chain)) outside.add(OUTSIDE_WEB);
        if (runRepository.readWholeTextIn(chain)) outside.add(OUTSIDE_TASKFORCE);
        if (evidenceService.ranCommandsOut(chain)) outside.add(OUTSIDE_COMMAND);
        return new RunnerClaimResponse.FollowUp(parent.getId(), root.getId(), run.getBranch(), run.getBaseSha(),
            parent.getAgentSession(), parent.getResultUrl(), comments, List.copyOf(outside));
    }

    /** Signe de vie du runner sur son run. Refusé si le run ne lui appartient plus ou est terminé. */
    @Transactional
    public void heartbeat(Long runId, RunnerIdentity runner) {
        int touched = runRepository.heartbeat(runId, runner.clientId(), LocalDateTime.now(), DeliveryRunStatus.RUNNING);
        if (touched != 1) {
            throw new ForbiddenException(REFUSED);
        }
    }

    /**
     * Clôt le run avec le résultat du runner, puis laisse {@link DeliveryRunner#complete} déplacer l'issue
     * (« In review by AI » ou « Blocked »). Rien n'est fusionné ni accepté ici : la décision reste humaine.
     */
    @Transactional
    public void complete(Long runId, RunnerIdentity runner, RunnerResultRequest result) {
        DeliveryRun run = runRepository.findByIdForUpdate(runId)
            .orElseThrow(() -> new ForbiddenException(REFUSED));
        assertHeldBy(run, runner);

        boolean done = "DONE".equals(result.status());
        if (done && (result.summary() == null || result.summary().isBlank())) {
            throw new BusinessException("A DONE result must include a summary");
        }
        String error = done ? null
            : (result.error() == null || result.error().isBlank()) ? "The runner reported a failure." : result.error().trim();
        DeliveryPoll poll = done
            ? new DeliveryPoll(DeliveryRunStatus.DONE, result.summary().trim(), result.resultUrl(), null, result.usage())
            : new DeliveryPoll(DeliveryRunStatus.FAILED, null, null, error, result.usage());
        // Une mission refusée au départ par une règle n'est pas une panne : l'écran la dira « Not started » (R38).
        if (!done && Boolean.TRUE.equals(result.refused())) run.setRefused(true);
        // Les faits de la carte de résultat (R78) : la fin, et pour un travail rendu la branche, les commits, les tests.
        run.setEndedAt(LocalDateTime.now());
        if (done) recordFacts(run, result);
        // Ce que le runner dit à la fin entre au dossier avant sa clôture : combien d'événements il a numérotés (un trou se
        // marque), la session brute de l'agent par son empreinte, le dernier commit (TF-J2-7).
        evidenceService.runnerReport(run, result);
        // DeliveryRunner clôt le dossier de preuve et les demandes sans réponse, quelle que soit la fin de la mission.
        deliveryRunner.complete(runId, poll);
    }

    /** Ce que le runner rapporte d'un travail rendu : la branche, les commits, les tests tels qu'il les a lancés. */
    private static void recordFacts(DeliveryRun run, RunnerResultRequest result) {
        if (result.branch() != null && !result.branch().isBlank()) run.setBranch(result.branch().strip());
        if (result.agentSession() != null) run.setAgentSession(result.agentSession());
        run.setCommits(result.commits());
        RunnerResultRequest.Tests tests = result.tests();
        if (tests == null) return;
        run.setTestsCommand(tests.command().strip());
        run.setTestsRan(tests.ran());
        run.setTestsPassed(tests.passed());
        run.setTestsPassedCount(tests.passedCount());
        run.setTestsTotal(tests.total());
    }

    /** Chronologie en direct (OSS-5.3) : le run est verrouillé, les numéros d'ordre restent continus. */
    @Transactional
    public RunnerEventsResponse appendEvents(Long runId, RunnerIdentity runner, RunnerEventsRequest request) {
        DeliveryRun run = runRepository.findByIdForUpdate(runId)
            .orElseThrow(() -> new ForbiddenException(REFUSED));
        assertHeldBy(run, runner);
        activityService.appendEvents(run, request.events());
        // Le lot qui atteint le plafond du dossier, et ceux qui le suivent encore, portent la consigne d'arrêt : rien ne
        // tourne après le plafond sans être dit (R159 de #551, troisième tour, c-c).
        return new RunnerEventsResponse(evidenceService.capped(runId));
    }

    /** Ouvre une demande de validation d'une action de l'agent (OSS-5.4). */
    @Transactional
    public RunnerApprovalResponse requestApproval(Long runId, RunnerIdentity runner, RunnerApprovalRequest request) {
        DeliveryRun run = runRepository.findById(runId)
            .orElseThrow(() -> new ForbiddenException(REFUSED));
        assertHeldBy(run, runner);
        return activityService.openApproval(run, request.tool(), request.summary(), request.byRunner(), request);
    }

    /** Décision sur une demande, lue par le runner jusqu'à ce qu'elle ne soit plus en attente. */
    @Transactional
    public RunnerApprovalResponse approvalStatus(Long runId, Long approvalId, RunnerIdentity runner) {
        DeliveryRun run = runRepository.findById(runId)
            .orElseThrow(() -> new ForbiddenException(REFUSED));
        assertHeldBy(run, runner);
        return activityService.approvalStatus(run, approvalId);
    }

    /**
     * Ouvre la session déléguée d'une requête : vérifie que le run est bien tenu par ce runner, encore en
     * cours et dans sa durée de vie, puis rend le périmètre (workspace, projet, issue), le délégant au nom
     * duquel la requête sera évaluée et le nom de l'agent du run, que l'activité de l'issue garde avec ce qu'il y fait.
     * Appelé par {@code DeliverySessionFilter} à chaque requête.
     */
    @Transactional(readOnly = true)
    public DeliverySession openSession(Long runId, RunnerIdentity runner) {
        DeliveryRun run = runRepository.findById(runId)
            .orElseThrow(() -> new ForbiddenException(REFUSED));
        assertHeldBy(run, runner);

        LocalDateTime claimedAt = run.getClaimedAt();
        if (claimedAt == null || LocalDateTime.now().isAfter(claimedAt.plus(settings.sessionTtl()))) {
            log.warn("Session déléguée expirée : run {} (runner {})", runId, runner.clientId());
            throw new ForbiddenException(REFUSED);
        }
        Issue issue = run.getIssue();
        Project project = issue.getProject();
        User owner = run.getStartedBy();
        DeliveryAgentProvider provider = providers.get(run.getProviderKey());
        return new DeliverySession(
            run.getId(),
            project.getWorkspace().getSlug(),
            project.getId(),
            issue.getId(),
            owner.getEmail(),
            owner.getKeycloakId(),
            runner.clientId(),
            provider != null ? provider.displayName() : run.getProviderKey());
    }

    // ---------------------------------------------------------------------

    /** Le run est du bon provider, en cours, réclamé par CE runner, et délégué par SON propriétaire actif. */
    static void assertHeldBy(DeliveryRun run, RunnerIdentity runner) {
        if (run.getStatus() != DeliveryRunStatus.RUNNING) {
            log.warn("Accès runner refusé : run {} (statut {}) demandé par {}", run.getId(), run.getStatus(), runner.clientId());
            throw new ForbiddenException(REFUSED);
        }
        assertCarriedBy(run, runner);
    }

    /**
     * Le run a été porté par CE runner et délégué par SON propriétaire actif, fini ou non : un fichier se remet comme
     * avant une fois la mission finie (R139).
     */
    static void assertCarriedBy(DeliveryRun run, RunnerIdentity runner) {
        User owner = run.getStartedBy();
        boolean held = ClaudeCodeProvider.KEY.equals(run.getProviderKey())
            && runner.clientId().equals(run.getClaimedBy())
            && owner != null
            && owner.getEmail() != null
            && owner.getEmail().equalsIgnoreCase(runner.ownerEmail())
            && Boolean.TRUE.equals(owner.getIsActive());
        if (!held) {
            log.warn("Accès runner refusé : run {} (statut {}, tenu par {}) demandé par {}",
                run.getId(), run.getStatus(), run.getClaimedBy(), runner.clientId());
            throw new ForbiddenException(REFUSED);
        }
    }

    private User activeOwner(RunnerIdentity runner) {
        return userRepository.findByEmail(runner.ownerEmail())
            .filter(u -> Boolean.TRUE.equals(u.getIsActive()))
            .orElseThrow(() -> new ForbiddenException(REFUSED));
    }
}
