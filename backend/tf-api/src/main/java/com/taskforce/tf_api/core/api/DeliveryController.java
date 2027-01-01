package com.taskforce.tf_api.core.api;

import java.util.List;

import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.taskforce.tf_api.core.dto.request.ApprovalDecisionRequest;
import com.taskforce.tf_api.core.dto.request.DelegateRequest;
import com.taskforce.tf_api.core.dto.request.MissionFollowUpRequest;
import com.taskforce.tf_api.core.dto.request.MissionNoteRequest;
import com.taskforce.tf_api.core.dto.response.DeliveryOpenApprovalResponse;
import com.taskforce.tf_api.core.dto.response.DeliveryProviderResponse;
import com.taskforce.tf_api.core.dto.response.DeliveryRunActivityResponse;
import com.taskforce.tf_api.core.dto.response.DeliveryRunResponse;
import com.taskforce.tf_api.core.dto.response.MissionChangesResponse;
import com.taskforce.tf_api.core.dto.response.MissionFileChangeResponse;
import com.taskforce.tf_api.core.dto.response.MissionNoteResponse;
import com.taskforce.tf_api.core.dto.response.ProjectRunResponse;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.harness.evidence.EvidenceSeal;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.delivery.DeliveryActivityService;
import com.taskforce.tf_api.core.service.delivery.MissionChangesService;
import com.taskforce.tf_api.core.service.delivery.MissionDossierAccess;
import com.taskforce.tf_api.core.service.delivery.MissionNotes;
import com.taskforce.tf_api.core.service.delivery.MissionResultService;
import com.taskforce.tf_api.core.service.delivery.DeliveryRunner;
import com.taskforce.tf_api.core.service.delivery.DeliveryService;
import com.taskforce.tf_api.core.service.delivery.ProjectDeliveryService;
import com.taskforce.tf_api.shared.dto.ApiResponse;
import com.taskforce.tf_api.shared.dto.PageResponse;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.RequiredArgsConstructor;

/**
 * Délégation à un agent de livraison (TF-AGENT-DELIVERY). Chemin scopé workspace
 * (garde d'appartenance assurée par l'interceptor sur {@code /api/workspaces/{slug}/**}).
 *
 * <p>Slice 2 : liste des providers. Slice 3 : déléguer une issue (dispatch async via {@link DeliveryRunner})
 * et lire l'état du run. La décision d'accepter le résultat reste humaine.</p>
 */
@RestController
@RequestMapping("/api/workspaces/{slug}/delivery")
@RequiredArgsConstructor
public class DeliveryController {

    private static final String RUNNING = DeliveryRunStatus.RUNNING.name();
    private static final String QUEUED  = DeliveryRunStatus.QUEUED.name();

    private final DeliveryService deliveryService;
    private final DeliveryRunner deliveryRunner;
    private final DeliveryActivityService activityService;
    private final MissionResultService missionResults;
    private final MissionChangesService missionChanges;
    private final ProjectDeliveryService projectDelivery;
    private final MissionDossierAccess dossierAccess;
    private final MissionNotes missionNotes;
    private final UserRepository userRepository;

    /**
     * GET /api/workspaces/{slug}/delivery/providers?projectId= : agents de la délégation, chacun prêt ou non pour la
     * personne connectée (et pour ce projet si {@code projectId} est donné), avec ce qui manque.
     */
    @GetMapping("/providers")
    public ResponseEntity<ApiResponse<List<DeliveryProviderResponse>>> listProviders(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @RequestParam(name = "projectId", required = false) Long projectId
    ) {
        return ResponseEntity.ok(ApiResponse.success("Providers retrieved",
            deliveryService.listProviders(slug, projectId, resolveUserId(jwt))));
    }

    /**
     * POST /api/workspaces/{slug}/delivery/issues/{issueId}/delegate
     * Délègue une issue à un agent. Crée le run (QUEUED) puis déclenche l'exécution APRÈS le commit
     * (évite la course @Async / lecture avant commit).
     */
    @PostMapping("/issues/{issueId}/delegate")
    public ResponseEntity<ApiResponse<DeliveryRunResponse>> delegate(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long issueId,
        @Valid @RequestBody DelegateRequest request
    ) {
        Long userId = resolveUserId(jwt);
        DeliveryRunResponse run = deliveryService.delegate(
            slug, issueId, request.getProviderKey(), request.getModel(), userId);
        deliveryRunner.execute(run.id()); // async, une fois le run committé
        return ResponseEntity.ok(ApiResponse.success("Task delegated", run));
    }

    /**
     * GET /api/workspaces/{slug}/delivery/issues/{issueId}/run — dernier run (data null si aucun).
     * Si le run est encore en cours (provider <b>asynchrone</b>), on le ré-interroge une
     * fois : le polling du front fait ainsi progresser l'état jusqu'au terminal (DONE/FAILED). Encore en
     * attente, il est relu aussi : une délégation que personne ne réclame y est close (runner local, ADR-013).
     */
    @GetMapping("/issues/{issueId}/run")
    public ResponseEntity<ApiResponse<DeliveryRunResponse>> latestRun(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long issueId
    ) {
        Long userId = resolveUserId(jwt);
        DeliveryRunResponse run = deliveryService.latestRun(slug, issueId, userId).orElse(null);
        if (run != null && (RUNNING.equals(run.status()) || QUEUED.equals(run.status()))) {
            deliveryRunner.refresh(run.id()); // transaction propre
            run = deliveryService.latestRun(slug, issueId, userId).orElse(run);
        }
        return ResponseEntity.ok(ApiResponse.success("Run retrieved", run));
    }

    /**
     * GET /api/workspaces/{slug}/delivery/runs — runs de délégation du workspace (vue « workflow »).
     * Les plus récents d'abord, bornés aux projets visibles par l'utilisateur. Les runs encore en attente
     * sont relus, comme sur la fiche d'issue : le panneau ne montre pas « en attente » une délégation close.
     */
    @GetMapping("/runs")
    public ResponseEntity<ApiResponse<List<DeliveryRunResponse>>> listRuns(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug
    ) {
        Long userId = resolveUserId(jwt);
        List<DeliveryRunResponse> runs = deliveryService.listRuns(slug, userId);
        List<Long> queued = runs.stream().filter(r -> QUEUED.equals(r.status())).map(DeliveryRunResponse::id).toList();
        if (!queued.isEmpty()) {
            queued.forEach(deliveryRunner::refresh);
            runs = deliveryService.listRuns(slug, userId);
        }
        return ResponseEntity.ok(ApiResponse.success("Runs retrieved", runs));
    }

    /**
     * GET /api/workspaces/{slug}/delivery/projects/{projectId}/runs?page=0&size=20 : les missions d'un projet et leurs
     * demandes encore ouvertes, page par page (la vue du workflow, R166) ; {@code size} va jusqu'à 50. Les missions en
     * attente ou en cours sont relues, comme sur la fiche d'une issue : la page ne montre pas « en cours » une mission dont
     * le runner s'est tu.
     */
    @GetMapping("/projects/{projectId}/runs")
    public ResponseEntity<ApiResponse<PageResponse<ProjectRunResponse>>> projectRuns(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long projectId,
        @RequestParam(name = "page", defaultValue = "0") int page,
        @RequestParam(name = "size", defaultValue = "" + ProjectDeliveryService.DEFAULT_PAGE_SIZE) int size
    ) {
        Long userId = resolveUserId(jwt);
        PageResponse<ProjectRunResponse> runs = projectDelivery.listRuns(slug, projectId, page, size, userId);
        if (advance(ProjectDeliveryService.toAdvance(runs.getContent()))) {
            runs = projectDelivery.listRuns(slug, projectId, page, size, userId);
        }
        return ResponseEntity.ok(ApiResponse.success("Project runs retrieved", runs));
    }

    /**
     * GET /api/workspaces/{slug}/delivery/projects/{projectId}/runs/{runId} : une mission du projet, comme une ligne de la
     * liste ; l'écran la relit quand le topic des missions du projet l'annonce ({@code canDecide} est propre à chacun).
     */
    @GetMapping("/projects/{projectId}/runs/{runId}")
    public ResponseEntity<ApiResponse<ProjectRunResponse>> projectRun(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long projectId,
        @PathVariable Long runId
    ) {
        Long userId = resolveUserId(jwt);
        ProjectRunResponse run = projectDelivery.run(slug, projectId, runId, userId);
        if (advance(ProjectDeliveryService.toAdvance(List.of(run)))) {
            run = projectDelivery.run(slug, projectId, runId, userId);
        }
        return ResponseEntity.ok(ApiResponse.success("Project run retrieved", run));
    }

    /** Missions qu'une lecture fait avancer au plus, par appel : chacune peut interroger son agent. */
    static final int MAX_ADVANCED_RUNS = 10;

    /** Fait avancer ces missions, chacune dans sa transaction ; vrai s'il y en avait une à relire. */
    private boolean advance(List<Long> runIds) {
        runIds.stream().limit(MAX_ADVANCED_RUNS).forEach(deliveryRunner::refresh);
        return !runIds.isEmpty();
    }

    /**
     * GET /api/workspaces/{slug}/delivery/approvals/open : ce qui attend vraiment la personne connectée (R128, séance
     * n°19), une ligne par mission : ses demandes encore ouvertes, sur une mission qui peut encore les recevoir, dans les
     * projets qu'elle voit. « Waiting for you » lit ceci, pas les notifications.
     */
    @GetMapping("/approvals/open")
    public ResponseEntity<ApiResponse<List<DeliveryOpenApprovalResponse>>> openApprovals(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug
    ) {
        return ResponseEntity.ok(ApiResponse.success("Open requests retrieved",
            activityService.openApprovals(slug, resolveUserId(jwt))));
    }

    /**
     * GET /api/workspaces/{slug}/delivery/runs/{runId}/activity?after=N : chronologie en direct du run après
     * l'événement N, et ses demandes de validation (OSS-5.3, OSS-5.4). Lue par la fiche d'issue pendant le run.
     */
    @GetMapping("/runs/{runId}/activity")
    public ResponseEntity<ApiResponse<DeliveryRunActivityResponse>> activity(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long runId,
        @RequestParam(name = "after", defaultValue = "0") int after
    ) {
        return ResponseEntity.ok(ApiResponse.success("Run activity",
            activityService.activity(slug, runId, after, resolveUserId(jwt))));
    }

    /**
     * POST /api/workspaces/{slug}/delivery/runs/{runId}/approvals/{approvalId} : autorise ou refuse une action de
     * l'agent. Seule la personne qui a délégué répond : l'action s'exécute sur sa machine. Elle peut dire pourquoi
     * ({@code reason}, facultatif) : la raison entre au dossier de preuve avec la décision.
     */
    @PostMapping("/runs/{runId}/approvals/{approvalId}")
    public ResponseEntity<ApiResponse<Void>> decide(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long runId,
        @PathVariable Long approvalId,
        @Valid @RequestBody ApprovalDecisionRequest request
    ) {
        boolean allow = "ALLOW".equals(request.decision());
        String scope = activityService.decide(slug, runId, approvalId, allow, request.forMission(), request.reason(),
            request.choice(), resolveUserId(jwt));
        return ResponseEntity.ok(ApiResponse.success(decisionMessage(allow, scope), null));
    }

    /**
     * Ce que la réponse dit d'une décision, d'après ce qui a été enregistré : un accord pour la mission, un accord pour
     * une fois (une décision qui lie ne s'accorde pas autrement), ou une signature qui attend celles des autres personnes.
     */
    static String decisionMessage(boolean allow, String scope) {
        if (!allow) return "Action denied";
        if (scope == null) return "Approval recorded: the request waits for the other approvers";
        return DeliveryActivityService.SCOPE_MISSION.equals(scope) ? "Allowed for this mission" : "Allowed once";
    }

    /**
     * GET /api/workspaces/{slug}/delivery/runs/{runId}/evidence?format=json|md|dsse : le dossier de preuve de la mission
     * (spécification de la v2, §9 ; TF-J2-7). En JSON, le fichier {@code taskforce-evidence/1} ou {@code /2} (ADR-032)
     * tel quel, sans enveloppe d'API : l'en-tête tiré de la chaîne, les événements, le paquet de règles, les textes gardés
     * à côté et le dernier sceau ; il se vérifie sans TaskForce ({@code npm run verify}). En Markdown, le même, lisible,
     * avec le résultat du recalcul. En DSSE, le dernier sceau seul : l'enveloppe signée de l'énoncé in-toto, pour les outils standard. Le
     * dossier survit à son issue : il se lit encore après sa suppression. 404 pour un run sans dossier.
     */
    @GetMapping("/runs/{runId}/evidence")
    public ResponseEntity<String> evidence(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long runId,
        @RequestParam(defaultValue = "json") String format
    ) {
        MissionDossierAccess.Format wanted = "md".equalsIgnoreCase(format) ? MissionDossierAccess.Format.MARKDOWN
            : "dsse".equalsIgnoreCase(format) ? MissionDossierAccess.Format.DSSE : MissionDossierAccess.Format.JSON;
        String file = dossierAccess.export(slug, runId, resolveUserId(jwt), wanted)
            .orElseThrow(() -> new ResourceNotFoundException("This run has no evidence file"));
        String name = "evidence-run-" + runId + switch (wanted) {
            case MARKDOWN -> ".md";
            case DSSE -> ".dsse.json";
            case JSON -> ".json";
        };
        return ResponseEntity.ok()
            .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + name + "\"")
            .contentType(wanted == MissionDossierAccess.Format.MARKDOWN
                ? MediaType.parseMediaType("text/markdown; charset=UTF-8") : MediaType.APPLICATION_JSON)
            .body(file);
    }

    /**
     * DELETE /api/workspaces/{slug}/delivery/runs/{runId}/evidence/texts/{hash} : efface un texte gardé à côté de la
     * chaîne du dossier (la demande, ce que l'agent a raconté, son résumé). L'empreinte reste, la chaîne et son sceau
     * tiennent, et l'effacement entre au dossier avec qui et quand (R198 amendée, précision 4). La personne qui a délégué
     * la mission, un responsable de l'espace, ou l'auteur d'une note pour son propre texte.
     */
    @DeleteMapping("/runs/{runId}/evidence/texts/{hash}")
    public ResponseEntity<ApiResponse<Void>> eraseEvidenceText(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long runId,
        @PathVariable @Pattern(regexp = "sha256:[0-9a-f]{64}", message = "hash must be a sha256 digest") String hash
    ) {
        dossierAccess.eraseText(slug, runId, hash, resolveUserId(jwt));
        return ResponseEntity.ok(ApiResponse.success("Text erased: its digest stays in the evidence", null));
    }

    /**
     * POST /api/workspaces/{slug}/delivery/runs/{runId}/evidence/notes : pose une note ou une épingle sur un événement ou sur
     * un sous-agent du dossier. Elle s'ajoute à la suite de la chaîne, qui se scelle de nouveau. Qui lit le dossier peut noter.
     */
    @PostMapping("/runs/{runId}/evidence/notes")
    public ResponseEntity<ApiResponse<MissionNoteResponse>> addEvidenceNote(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long runId,
        @Valid @RequestBody MissionNoteRequest request
    ) {
        int seq = missionNotes.add(slug, runId, resolveUserId(jwt), request);
        return ResponseEntity.ok(ApiResponse.success("Added to the evidence", new MissionNoteResponse(seq)));
    }

    /**
     * DELETE /api/workspaces/{slug}/delivery/runs/{runId}/evidence/notes/{seq} : retire une note ou une épingle. Le retrait
     * s'ajoute au dossier, avec qui et quand ; la note y reste, dite retirée. Son auteur, ou un responsable de l'espace.
     */
    @DeleteMapping("/runs/{runId}/evidence/notes/{seq}")
    public ResponseEntity<ApiResponse<MissionNoteResponse>> withdrawEvidenceNote(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable String slug,
        @PathVariable Long runId,
        @PathVariable int seq
    ) {
        int withdrawn = missionNotes.withdraw(slug, runId, seq, resolveUserId(jwt));
        return ResponseEntity.ok(ApiResponse.success("Withdrawn: the evidence keeps that it was there", new MissionNoteResponse(withdrawn)));
    }

    /**
     * GET /api/workspaces/{slug}/delivery/evidence/key : la clé qui scelle les dossiers de ce serveur, à comparer à celle
     * d'un sceau ({@code npm run verify -- --key}) : son identifiant, sa clé publique, et où vit la clé privée ; puis les
     * clés qui ont déjà scellé des dossiers de cet espace, avec leur premier et leur dernier usage (R159, M3). Un membre de
     * l'espace.
     */
    @GetMapping("/evidence/key")
    public ResponseEntity<ApiResponse<EvidenceKeysResponse>> evidenceKey(@AuthenticationPrincipal Jwt jwt, @PathVariable String slug) {
        MissionDossierAccess.Keys keys = dossierAccess.keys(slug, resolveUserId(jwt));
        EvidenceSeal.Key key = keys.current();
        EvidenceKeyResponse current = new EvidenceKeyResponse(key.id(), EvidenceSeal.ALGORITHM, key.publicKey(), key.custody(),
            key.kept(), null, null, null);
        List<EvidenceKeyResponse> used = keys.used().stream()
            .map(u -> new EvidenceKeyResponse(u.id(), EvidenceSeal.ALGORITHM, u.publicKey(), u.custody(), u.kept(), u.firstUsed(),
                u.lastUsed(), u.seals()))
            .toList();
        return ResponseEntity.ok(ApiResponse.success("Evidence signing keys", new EvidenceKeysResponse(current, used)));
    }

    /**
     * Une clé publique qui scelle, ou a scellé, les dossiers.
     *
     * @param publicKey SubjectPublicKeyInfo en DER, en base64
     * @param custody   {@code same-machine} ou {@code separate-machine}, tel que l'exploitant le déclare (au moment du sceau
     *                  pour une clé déjà utilisée)
     * @param kept      gardée d'un démarrage à l'autre
     * @param firstUsed le premier sceau de cette clé dans l'espace (heure du dossier, UTC), nul pour la clé d'aujourd'hui
     * @param lastUsed  son dernier sceau
     * @param seals     combien de sceaux elle a faits dans l'espace
     */
    public record EvidenceKeyResponse(String id, String algorithm, String publicKey, String custody, Boolean kept,
                                      String firstUsed, String lastUsed, Long seals) {}

    /**
     * Les clés des dossiers de l'espace : celle qui scelle aujourd'hui, et celles qui ont déjà scellé, la plus récente d'abord.
     */
    public record EvidenceKeysResponse(EvidenceKeyResponse current, List<EvidenceKeyResponse> used) {}

    /**
     * POST /api/workspaces/{slug}/delivery/runs/{runId}/apply : « Apply » sur la carte de résultat (R78) : la pull
     * request de l'agent est fusionnée sur GitHub, puis l'issue terminée. Seule la personne qui a délégué tranche. Si
     * les tests du projet ont échoué, elle ne passe outre qu'avec une raison (R87).
     */
    @PostMapping("/runs/{runId}/apply")
    public ResponseEntity<ApiResponse<Void>> apply(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId,
        @Valid @RequestBody(required = false) MissionApplyRequest request
    ) {
        missionResults.apply(slug, runId, resolveUserId(jwt), request == null ? null : request.reason());
        return ResponseEntity.ok(ApiResponse.success("Applied: the pull request is merged", null));
    }

    /** Pourquoi appliquer malgré des tests en échec ; demandé seulement dans ce cas, posté sur l'issue. */
    public record MissionApplyRequest(@Size(max = 2000) String reason) {}

    /**
     * POST .../runs/{runId}/done : « Mark as done » : la mission n'a rien changé (ni pull request ni commit), l'issue
     * se termine et son activité le dit (rejeu de la 1.8.0). Seule la personne qui a délégué tranche ; sa raison, si
     * elle en donne une, entre au dossier avec le geste (TF-J2-7).
     */
    @PostMapping("/runs/{runId}/done")
    public ResponseEntity<ApiResponse<Void>> markDone(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId,
        @Valid @RequestBody(required = false) MissionReasonRequest request
    ) {
        missionResults.markDone(slug, runId, resolveUserId(jwt), request == null ? null : request.reason());
        return ResponseEntity.ok(ApiResponse.success("Marked as done: no change was needed", null));
    }

    /**
     * POST .../runs/{runId}/discard : « Discard » : la pull request est fermée, sa branche supprimée. La raison, si la
     * personne en donne une, entre au dossier avec le geste (TF-J2-7).
     */
    @PostMapping("/runs/{runId}/discard")
    public ResponseEntity<ApiResponse<Void>> discard(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId,
        @Valid @RequestBody(required = false) MissionReasonRequest request
    ) {
        missionResults.discard(slug, runId, resolveUserId(jwt), request == null ? null : request.reason());
        return ResponseEntity.ok(ApiResponse.success("Discarded", null));
    }

    /** Pourquoi la personne fait ce geste ; facultatif, il entre au dossier de la mission. */
    public record MissionReasonRequest(@Size(max = 2000) String reason) {}

    /**
     * POST .../runs/{runId}/retry : « Try again » : le résultat est écarté, la remarque postée sur l'issue, et une
     * nouvelle mission part avec le même agent ; la réponse est cette nouvelle mission.
     */
    @PostMapping("/runs/{runId}/retry")
    public ResponseEntity<ApiResponse<DeliveryRunResponse>> retry(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId,
        @Valid @RequestBody(required = false) MissionRetryRequest request
    ) {
        String note = request == null ? null : request.note();
        DeliveryRunResponse run = missionResults.retry(slug, runId, resolveUserId(jwt), note);
        deliveryRunner.execute(run.id()); // async, une fois le run committé, comme une délégation
        return ResponseEntity.ok(ApiResponse.success("Delegated again", run));
    }

    /** La remarque de la personne pour la nouvelle mission ; elle va sur l'issue, où l'agent la lit. */
    public record MissionRetryRequest(@Size(max = 2000) String note) {}

    /**
     * POST .../runs/{runId}/follow-up : « Ask for changes » (R139) : les commentaires sur les lignes, envoyés ensemble,
     * relancent l'agent sur la même branche ; la réponse est cette nouvelle mission.
     */
    @PostMapping("/runs/{runId}/follow-up")
    public ResponseEntity<ApiResponse<DeliveryRunResponse>> followUp(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId,
        @Valid @RequestBody MissionFollowUpRequest request
    ) {
        DeliveryRunResponse run = missionResults.askForChanges(slug, runId, resolveUserId(jwt), request.comments());
        deliveryRunner.execute(run.id()); // async, une fois le run committé, comme une délégation
        return ResponseEntity.ok(ApiResponse.success("The agent is on it", run));
    }

    /**
     * GET .../runs/{runId}/changes : les fichiers que la mission a changés, chacun avec ses lignes ajoutées et retirées,
     * pendant le travail et après (R139), et ce que la personne connectée peut en faire maintenant.
     */
    @GetMapping("/runs/{runId}/changes")
    public ResponseEntity<ApiResponse<MissionChangesResponse>> changes(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId
    ) {
        return ResponseEntity.ok(ApiResponse.success("Mission changes", missionChanges.changes(slug, runId, resolveUserId(jwt))));
    }

    /** GET .../runs/{runId}/changes/file?path= : le diff d'un fichier de la mission, ou son contenu dans un dossier jetable. */
    @GetMapping("/runs/{runId}/changes/file")
    public ResponseEntity<ApiResponse<MissionFileChangeResponse>> changedFile(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId, @RequestParam String path
    ) {
        return ResponseEntity.ok(ApiResponse.success("File change", missionChanges.file(slug, runId, path, resolveUserId(jwt))));
    }

    /**
     * POST .../runs/{runId}/changes/revert : remet un fichier comme avant la mission, sur sa branche (R139). Le runner le
     * fait sous les règles de la mission ; la liste des fichiers dit quand c'est fait.
     */
    @PostMapping("/runs/{runId}/changes/revert")
    public ResponseEntity<ApiResponse<Void>> revertFile(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId,
        @Valid @RequestBody MissionRevertRequest request
    ) {
        missionChanges.revert(slug, runId, request.path(), resolveUserId(jwt));
        return ResponseEntity.ok(ApiResponse.success("Putting the file back", null));
    }

    /** Le fichier à remettre comme avant. */
    public record MissionRevertRequest(@NotBlank @Size(max = 1000) String path) {}

    /** POST .../runs/{runId}/correction : une correction tapée pendant le travail, que l'agent lit à sa prochaine étape (R140). */
    @PostMapping("/runs/{runId}/correction")
    public ResponseEntity<ApiResponse<Void>> correct(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId,
        @Valid @RequestBody MissionCorrectionRequest request
    ) {
        missionChanges.correct(slug, runId, request.text(), resolveUserId(jwt));
        return ResponseEntity.ok(ApiResponse.success("Sent to the agent", null));
    }

    /** Ce que la personne veut dire à l'agent pendant qu'il travaille. */
    public record MissionCorrectionRequest(@NotBlank @Size(max = 2000) String text) {}

    /**
     * POST .../runs/{runId}/stop : « Stop » pendant le travail (R138) : la mission se clôt au nom de la personne qui l'a
     * déléguée, et le runner arrête l'agent à son prochain signe de vie. Ce n'est pas une panne : l'issue reste où elle est.
     */
    @PostMapping("/runs/{runId}/stop")
    public ResponseEntity<ApiResponse<Void>> stop(
        @AuthenticationPrincipal Jwt jwt, @PathVariable String slug, @PathVariable Long runId
    ) {
        missionResults.stop(slug, runId, resolveUserId(jwt));
        return ResponseEntity.ok(ApiResponse.success("Stopped", null));
    }

    private Long resolveUserId(Jwt jwt) {
        String email = jwt.getClaimAsString("email");
        return userRepository.findByEmail(email)
            .map(User::getId)
            .orElseThrow(() -> new ResourceNotFoundException("User not found"));
    }
}
