package com.taskforce.tf_api.core.service.brain;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.dto.request.CreateKnowledgeNodeRequest;
import com.taskforce.tf_api.core.dto.request.UpdateKnowledgeNodeRequest;
import com.taskforce.tf_api.core.dto.response.KnowledgeNodeResponse;
import com.taskforce.tf_api.core.enums.CycleStatus;
import com.taskforce.tf_api.core.enums.IssueStatusCategory;
import com.taskforce.tf_api.core.enums.NodeRefType;
import com.taskforce.tf_api.core.model.Cycle;
import com.taskforce.tf_api.core.model.CycleIssue;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.KnowledgeNode;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.TextOrigin;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.CycleIssueRepository;
import com.taskforce.tf_api.core.repository.CycleRepository;
import com.taskforce.tf_api.core.repository.KnowledgeNodeRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.security.DelegatedAgent;
import com.taskforce.tf_api.core.service.AiMeter;
import com.taskforce.tf_api.core.service.BrainTemplateService;
import com.taskforce.tf_api.core.service.KnowledgeService;
import com.taskforce.tf_api.core.service.LlmClient;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * <b>Ingestion automatique de l'activité projet dans le Brain OS.</b> Le graphe ne se nourrissait
 * jusqu'ici que du seed, de la main de l'humain et de deux actions explicites (spec approuvée,
 * outil {@code create_note}) : rien de ce qui se passait dans les projets n'y laissait de trace.
 *
 * <p>Applique au produit le contrat qu'un agent suit quand il écrit dans le Brain OS
 * ({@code AGENTS.md} §2) :
 * <ul>
 *   <li><b>Ne rien inventer</b> — les faits sont collectés en base ; le LLM ne fait que les
 *       <i>rédiger</i>, et ne reçoit rien d'autre qu'eux. Le graphe est relu par le RAG : un fait
 *       inventé aujourd'hui deviendrait une vérité citée demain. C'est la règle qui commande les autres.</li>
 *   <li><b>MAJ la fiche, jamais un doc de plus</b> — upsert idempotent par {@code refType/refId} :
 *       <b>un node par cycle</b>, pas un node par événement (sinon le graphe explose).</li>
 *   <li><b>Grain = le lot</b> — le cycle. Une issue terminée rafraîchit le relevé du cycle en cours ;
 *       la rédaction IA n'a lieu qu'à la clôture, une fois.</li>
 *   <li><b>Format Obsidian</b> — {@code #tags} + {@code [[wikilinks]]} : {@link BrainLinkService}
 *       tisse les arêtes tout seul à l'écriture, le node rejoint le graphe au lieu d'être orphelin.</li>
 * </ul>
 *
 * <p><b>Découpage transactionnel</b> : l'orchestration vit dans {@link BrainIngestionListener}, et
 * chaque méthode publique ici porte une transaction <i>courte</i> — ou aucune pour
 * {@link #synthesize}. Un {@code @Transactional} englobant l'appel LLM immobiliserait une connexion
 * du pool pendant toute sa durée (Hibernate ne la relâche qu'en fin de transaction).
 *
 * <p><b>Hors périmètre</b> (→ roadmap) : les issues hors cycle, les commentaires et les PR.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class BrainIngestionService {

    private final CycleRepository          cycleRepository;
    private final CycleIssueRepository     cycleIssueRepository;
    private final ProjectRepository        projectRepository;
    private final WorkspaceRepository      workspaceRepository;
    private final KnowledgeNodeRepository  nodeRepository;
    private final KnowledgeService         knowledgeService;
    private final LlmClient                llm;
    private final AiMeter                  aiMeter;

    /** Plafond d'issues listées par section (au-delà de ~20 KB le contenu partirait sur MinIO). */
    static final int LIST_CAP = 50;

    private static final List<String> TAGS = List.of("cycle", "retro", "ingestion-auto");

    /** Tags de la fiche projet (upsert par refType=PROJECT). */
    private static final List<String> PROJECT_TAGS = List.of("project", "context", "ingestion-auto");

    /** Tags de la fiche de contexte de l'espace (upsert par refType=WORKSPACE). */
    private static final List<String> WORKSPACE_TAGS = List.of("context", "company", "ingestion-auto");

    private static final String SYNTHESIS_SYSTEM = """
        You are the analyst of the TaskForce Brain OS. You are given the FACTS of a development cycle,
        taken from the database. You write a short summary in English markdown.

        ABSOLUTE RULE: add NO fact. You only have the facts provided: assume nothing about causes,
        people, code or context, and write no number that is not in the facts. If something is
        missing to conclude, say so instead of filling the gap.

        Structure your answer exactly like this, and nothing else:
        ### Reading the numbers
        2 to 4 bullet points based ONLY on the facts provided.

        ### Proposals for the next cycle
        2 to 3 bullet points of concrete actions, starting with a verb. They are proposals for the
        team, not decisions already made.

        No level 1 or 2 heading, no preamble, no conclusion.
        """;

    // =========================================================================
    // 1. Les faits — collectés en base, jamais générés
    // =========================================================================

    /**
     * Photographie factuelle d'un cycle. Tout ici vient de la base. {@code origin} : le pire niveau de ce qu'elle tient
     * (V142), des titres et des noms seuls : {@link TextOrigin#TITLES} dès que l'un d'eux est marqué.
     */
    public record CycleFacts(
        Long cycleId,
        String cycleName,
        String projectName,
        String projectIdentifier,
        LocalDate startDate,
        LocalDate endDate,
        List<IssueFact> delivered,
        List<IssueFact> slipped,
        List<IssueFact> cancelled,
        Map<String, Integer> byType,
        Map<String, Integer> byAssignee,
        int pointsPlanned,
        int pointsDelivered,
        TextOrigin origin
    ) {
        /** Une photographie sans titre marqué. */
        public CycleFacts(Long cycleId, String cycleName, String projectName, String projectIdentifier, LocalDate startDate,
                          LocalDate endDate, List<IssueFact> delivered, List<IssueFact> slipped, List<IssueFact> cancelled,
                          Map<String, Integer> byType, Map<String, Integer> byAssignee, int pointsPlanned,
                          int pointsDelivered) {
            this(cycleId, cycleName, projectName, projectIdentifier, startDate, endDate, delivered, slipped, cancelled, byType,
                byAssignee, pointsPlanned, pointsDelivered, TextOrigin.PEOPLE);
        }

        public int total() {
            return delivered.size() + slipped.size() + cancelled.size();
        }

        /** Part des issues du cycle effectivement livrées (0 si le cycle est vide). */
        public int completionRate() {
            return total() == 0 ? 0 : Math.round(delivered.size() * 100f / total());
        }
    }

    /** Une issue du cycle, réduite à ce qui est vérifiable en base. */
    public record IssueFact(Long issueId, String key, String title, String assignee, Integer points) {}

    /**
     * Collecte les faits d'un cycle. Transaction courte en lecture seule : les entités restent
     * dans la session le temps de résoudre les associations lazy, et n'en sortent que sous forme
     * de records (aucun proxy détaché ne fuit vers le thread appelant).
     *
     * @return les faits, ou {@code null} si le cycle a disparu entre-temps.
     */
    @Transactional(readOnly = true)
    public CycleFacts collectCycleFacts(Long cycleId) {
        Cycle cycle = cycleRepository.findById(cycleId).orElse(null);
        if (cycle == null) {
            log.warn("Ingestion Brain OS : cycle {} introuvable (supprimé entre-temps ?)", cycleId);
            return null;
        }
        return factsOf(cycle);
    }

    private CycleFacts factsOf(Cycle cycle) {
        List<IssueFact> delivered = new ArrayList<>();
        List<IssueFact> slipped   = new ArrayList<>();
        List<IssueFact> cancelled = new ArrayList<>();
        Map<String, Integer> byType     = new LinkedHashMap<>();
        Map<String, Integer> byAssignee = new LinkedHashMap<>();
        int pointsPlanned = 0;
        int pointsDelivered = 0;
        // Le nom du projet et le titre de chaque issue : un titre marqué donne l'état léger (V142), et se montre coupé comme
        // un titre du dehors partout ailleurs (TextOrigin.titleShown) ; les noms que le projet donne suivent son niveau.
        TextOrigin projectOrigin = cycle.getProject().getOrigin();
        TextOrigin origin = projectOrigin.titleOnly();

        String identifier = cycle.getProject().getIdentifier();
        for (CycleIssue link : cycleIssueRepository.findByCycleId(cycle.getId())) {
            Issue issue = link.getIssue();
            if (issue == null) continue;
            origin = origin.worst(issue.textOrigin().titleOnly());

            String assignee = issue.getAssignee() != null ? issue.getAssignee().getDisplayName() : "Unassigned";
            Integer points  = issue.getStoryPoints();
            IssueFact fact  = new IssueFact(
                issue.getId(),
                identifier + "-" + issue.getSequenceNumber(),
                TextOrigin.titleShown(issue.textOrigin(), issue.getTitle()),
                assignee,
                points);

            IssueStatusCategory category = issue.getStatus() != null ? issue.getStatus().getCategory() : null;
            if (category == IssueStatusCategory.COMPLETED) {
                delivered.add(fact);
                if (points != null) pointsDelivered += points;
            } else if (category == IssueStatusCategory.CANCELLED) {
                cancelled.add(fact);
            } else {
                slipped.add(fact);
            }
            if (points != null) pointsPlanned += points;

            String type = issue.getType() != null ? TextOrigin.titleShown(projectOrigin, issue.getType().getName()) : "No type";
            byType.merge(type, 1, Integer::sum);
            byAssignee.merge(assignee, 1, Integer::sum);
        }

        return new CycleFacts(
            cycle.getId(), TextOrigin.titleShown(projectOrigin, cycle.getName()),
            TextOrigin.titleShown(projectOrigin, cycle.getProject().getName()), identifier,
            cycle.getStartDate(), cycle.getEndDate(),
            delivered, slipped, cancelled,
            byType, byAssignee,
            pointsPlanned, pointsDelivered, origin);
    }

    /**
     * Cycle <b>actif</b> portant une issue, s'il existe. Une issue hors cycle actif n'alimente rien :
     * le grain d'ingestion est le lot, pas l'événement (hors périmètre assumé → roadmap).
     */
    @Transactional(readOnly = true)
    public Long findActiveCycleId(Long issueId) {
        return cycleIssueRepository.findByIssueId(issueId).stream()
            .map(CycleIssue::getCycle)
            .filter(c -> c.getStatus() == CycleStatus.ACTIVE)
            .map(Cycle::getId)
            .findFirst()
            .orElse(null);
    }

    // =========================================================================
    // 2. La rédaction — Qwen (tier fast), métrée, hors transaction, jamais bloquante
    // =========================================================================

    /**
     * Fait rédiger la lecture des faits par le LLM local. Métré via {@link AiMeter} (gate de quota
     * AVANT l'appel + comptage réel de la conso) : c'est le 7ᵉ chemin IA, il ne doit pas contourner
     * le plafond du compte.
     *
     * <p>Volontairement <b>sans {@code @Transactional}</b> : l'appel peut durer jusqu'à ~200 s.
     *
     * @return la synthèse markdown, ou {@code null} si indisponible (LLM absent, quota atteint,
     *         timeout, réponse vide) — l'appelant écrit alors les faits seuls.
     */
    public String synthesize(Long workspaceId, CycleFacts facts) {
        if (facts == null || facts.total() == 0) return null; // cycle vide : rien à lire, pas d'appel
        if (!llm.isConfigured()) return null;
        try {
            String out = aiMeter.metered(workspaceId, () ->
                llm.chatCompletion(SYNTHESIS_SYSTEM, synthesisPrompt(facts), false, "fast"));
            return out != null && !out.isBlank() ? out : null;
        } catch (Exception ex) {
            // Couvre le gate de quota (409) comme la panne LLM : la rétro sort quand même, en faits seuls.
            log.warn("Synthèse IA de rétro indisponible (cycle={}) : {}", facts.cycleId(), ex.getMessage());
            return null;
        }
    }

    /** Le LLM ne reçoit QUE des faits — c'est ce qui l'empêche d'en inventer. */
    private String synthesisPrompt(CycleFacts f) {
        StringBuilder sb = new StringBuilder("Facts of the cycle \"").append(f.cycleName()).append("\":\n");
        sb.append("- Project: ").append(f.projectName()).append("\n");
        if (f.startDate() != null && f.endDate() != null) {
            sb.append("- Period: ").append(f.startDate()).append(" to ").append(f.endDate()).append("\n");
        }
        sb.append("- Issues: ").append(f.total()).append(" in total, ")
          .append(f.delivered().size()).append(" delivered, ")
          .append(f.slipped().size()).append(" not delivered, ")
          .append(f.cancelled().size()).append(" cancelled (completion ").append(f.completionRate()).append("%)\n");
        sb.append("- Story points: ").append(f.pointsDelivered()).append(" delivered out of ")
          .append(f.pointsPlanned()).append(" planned\n");
        sb.append("- By type: ").append(flatten(f.byType())).append("\n");
        sb.append("- By assignee: ").append(flatten(f.byAssignee())).append("\n");
        if (!f.slipped().isEmpty()) {
            sb.append("- Not delivered: ").append(f.slipped().stream()
                .limit(LIST_CAP).map(i -> i.key() + " (" + i.title() + ")").toList()).append("\n");
        }
        return sb.toString();
    }

    private String flatten(Map<String, Integer> counts) {
        if (counts.isEmpty()) return "(none)";
        List<String> parts = new ArrayList<>();
        counts.forEach((key, count) -> parts.add(key + " ×" + count));
        return String.join(", ", parts);
    }

    // =========================================================================
    // 3. L'écriture — upsert idempotent (une fiche par cycle, pas un node par événement)
    // =========================================================================

    /**
     * Écrit (ou met à jour) <b>le</b> node du cycle. Transaction courte : la rédaction IA, elle, a
     * déjà eu lieu en dehors.
     *
     * <p>Débute par un <b>verrou pessimiste</b> sur la ligne du cycle. Sans lui, l'upsert est un
     * check-then-act : plusieurs issues terminées coup sur coup réveillent autant de listeners
     * {@code @Async}, qui lisent tous « aucun node » avant qu'aucun n'ait commité et insèrent chacun
     * le leur (constaté : 4 doublons en 240 ms). Le verrou les sérialise ; le second thread voit le
     * node du premier et le met à jour. L'index partiel {@code uq_knodes_cycle_ref} (V69) en est le
     * garde-fou côté schéma.
     *
     * <p>Les faits sont relus <b>sous le verrou</b> : le node reflète ainsi l'état le plus frais, et
     * non celui qu'aurait photographié le thread le plus lent.
     *
     * @param synthesis rédaction IA, ou {@code null} → seuls les faits sont consignés
     * @param closed    {@code true} à la clôture (rétro figée), {@code false} en cours de cycle (relevé vivant)
     */
    @Transactional
    public void writeCycleNode(String slug, Long workspaceId, Long userId,
                              Long cycleId, String synthesis, boolean closed) {
        // Une synthèse dont on ne sait pas de quels faits elle vient compte comme un texte marqué (V142).
        writeCycleNode(slug, workspaceId, userId, cycleId, synthesis, synthesis == null ? null : TextOrigin.TEXT, closed);
    }

    /**
     * Comme {@link #writeCycleNode(String, Long, Long, Long, String, boolean)}, avec le niveau des faits d'où vient la
     * synthèse ({@code synthesisFrom}, {@link CycleFacts#origin()} de la photographie que le modèle a lue). La note prend le
     * pire de ce qu'elle tient : les titres de ses issues, ceux de leurs specs, la synthèse.
     */
    @Transactional
    public void writeCycleNode(String slug, Long workspaceId, Long userId,
                              Long cycleId, String synthesis, TextOrigin synthesisFrom, boolean closed) {
        Cycle cycle = cycleRepository.findByIdForUpdate(cycleId).orElse(null);
        if (cycle == null) {
            log.warn("Ingestion Brain OS : cycle {} introuvable à l'écriture", cycleId);
            return;
        }
        CycleFacts facts = factsOf(cycle);
        String rendered = renderFacts(facts, workspaceId, closed);
        if (synthesis != null) {
            rendered += "\n## AI summary\n\n"
                + "> [!tip] Suggestions to review, written from the facts above, never applied automatically.\n\n"
                + synthesis.trim() + "\n";
        }
        String content = rendered + footer(facts.projectName(), closed && synthesis == null);

        String title = truncate((closed ? "Retro: " : "Cycle in progress: ")
            + facts.cycleName() + " (" + facts.projectIdentifier() + ")", 300);

        Map<String, Object> metadata = new LinkedHashMap<>();
        metadata.put("cycleId", facts.cycleId());
        metadata.put("projectIdentifier", facts.projectIdentifier());
        metadata.put("generatedBy", "ingestion-auto");
        metadata.put("mode", synthesis != null ? "generated" : "facts-only");
        metadata.put("closed", closed);
        metadata.put("totalIssues", facts.total());
        metadata.put("deliveredIssues", facts.delivered().size());
        metadata.put("completionRate", facts.completionRate());

        Optional<KnowledgeNode> existing = nodeRepository
            .findFirstByWorkspaceIdAndRefTypeAndRefId(workspaceId, NodeRefType.CYCLE, facts.cycleId());

        // Titre et contenu réécrits en entier : la note prend le niveau de ses nouvelles entrées (V142).
        TextOrigin level = facts.origin().worst(specTitles(facts, workspaceId))
            .worst(synthesis == null ? TextOrigin.PEOPLE : synthesisFrom == null ? TextOrigin.TEXT : synthesisFrom);
        DelegatedAgent.rewrite(level, () -> {
            if (existing.isPresent()) {
                knowledgeService.updateNode(slug, existing.get().getId(), userId, UpdateKnowledgeNodeRequest.builder()
                    .title(title)
                    .content(content)
                    .metadata(metadata)
                    .tags(TAGS)
                    .build());
            } else {
                knowledgeService.createNode(slug, userId, CreateKnowledgeNodeRequest.builder()
                    .type("ACTION_OODA")
                    .domain("HISTORIQUE")
                    .title(title)
                    .content(content)
                    .refType("CYCLE")
                    .refId(facts.cycleId())
                    .tags(TAGS)
                    .metadata(metadata)
                    .build());
            }
            return null;
        });

        if (closed) {
            log.info("Brain OS ← rétro du cycle « {} » : {}/{} livrées, synthèse IA {}",
                facts.cycleName(), facts.delivered().size(), facts.total(),
                synthesis != null ? "OK" : "indisponible");
        } else {
            log.debug("Brain OS ← avancement du cycle « {} » : {}/{}",
                facts.cycleName(), facts.delivered().size(), facts.total());
        }
    }

    /**
     * Fiche de contexte d'un projet dans le Brain OS, ecrite a sa creation. Contrairement a la retro
     * de cycle, <b>aucun appel LLM</b> : le contexte est la description ecrite par l'equipe, on ne
     * paraphrase pas un texte deja fourni (gratuit, instantane). Upsert idempotent (un node par
     * projet, {@code refType=PROJECT}).
     */
    @Transactional
    public void writeProjectNode(String slug, Long workspaceId, Long userId, Long projectId) {
        Project project = projectRepository.findById(projectId).orElse(null);
        if (project == null) {
            log.warn("Ingestion Brain OS : projet {} introuvable a l'ecriture", projectId);
            return;
        }
        // Dossier d'espace = parent de containment (Brain OS > espace > PROJET > notes). Absent sur un
        // vieux brain a plat -> parentNodeId null (le projet reste a la racine, comportement non regressif).
        Long wsFolderId = nodeRepository
            .findFirstByWorkspaceIdAndRefTypeAndRefId(workspaceId, NodeRefType.WORKSPACE, workspaceId)
            .map(KnowledgeNode::getId).orElse(null);

        String title = truncate(project.getName(), 300); // le DOSSIER projet porte le nom du projet
        String content = renderProjectContext(project);

        Map<String, Object> metadata = new LinkedHashMap<>();
        metadata.put("projectId", project.getId());
        metadata.put("projectIdentifier", project.getIdentifier());
        metadata.put("generatedBy", "ingestion-auto");
        metadata.put("mode", "facts-only");

        Optional<KnowledgeNode> existing = nodeRepository
            .findFirstByWorkspaceIdAndRefTypeAndRefId(workspaceId, NodeRefType.PROJECT, project.getId());

        // Le nom et la description du projet, réécrits en entier : la fiche prend leur niveau (V142).
        Long folderId = DelegatedAgent.rewrite(project.getOrigin(), () -> {
            if (existing.isPresent()) {
                knowledgeService.updateNode(slug, existing.get().getId(), userId, UpdateKnowledgeNodeRequest.builder()
                    .title(title)
                    .content(content)
                    .metadata(metadata)
                    .tags(PROJECT_TAGS)
                    .build());
            } else {
                KnowledgeNodeResponse created = knowledgeService.createNode(slug, userId, CreateKnowledgeNodeRequest.builder()
                    .type("README")
                    .domain("PROJET")
                    .title(title)
                    .content(content)
                    .refType("PROJECT")
                    .refId(project.getId())
                    .parentNodeId(wsFolderId) // niche le dossier projet sous le dossier d'espace
                    .tags(PROJECT_TAGS)
                    .metadata(metadata)
                    .build());
                return created.getId();
            }
            return null;
        });
        // Paquet de notes utiles du projet (niveau PROJET), niche sous le dossier projet, qui ne tiennent que son nom.
        if (folderId != null) seedProjectNotes(slug, userId, project, folderId);
        log.info("Brain OS <- dossier projet « {} » ({})", project.getName(), project.getIdentifier());
    }

    /**
     * Notes initiales d'un projet (architecture, backlog, fait & livre, problemes, decisions, runbook),
     * creees comme ENFANTS du dossier projet (containment). Appele une seule fois, a la creation. Aucun
     * LLM (gabarits a remplir par l'equipe / l'IA).
     */
    private void seedProjectNotes(String slug, Long userId, Project project, Long projectNodeId) {
        String name = project.getName();
        // Le nom du projet seul, dans un texte fixe : un nom marqué donne l'état léger (V142).
        TextOrigin level = project.getOrigin().titleOnly();
        record Note(String suffix, String domain, String type, String body) {}
        List<Note> notes = List.of(
            new Note(BrainTemplateService.PROJECT_NOTE_SUFFIXES.get(0), "ARCHITECTURE", "DOC", "Technical view of the project: components, dependencies, integration points."),
            new Note(BrainTemplateService.PROJECT_NOTE_SUFFIXES.get(1), "ROADMAP", "DOC", "Upcoming work, prioritized. What ships moves to \"Done & shipped\"."),
            new Note(BrainTemplateService.PROJECT_NOTE_SUFFIXES.get(2), "HISTORIQUE", "DOC", "History of the deliveries and finished work of the project."),
            new Note(BrainTemplateService.PROJECT_NOTE_SUFFIXES.get(3), "AUDITS", "FINDING", "Known bugs and limits, with their workaround."),
            new Note(BrainTemplateService.PROJECT_NOTE_SUFFIXES.get(4), "DECISIONS", "ADR", "Architecture decisions: Context, Options, Decision, Consequences."),
            new Note(BrainTemplateService.PROJECT_NOTE_SUFFIXES.get(5), "RUNBOOKS", "RUNBOOK", "How to run the project: build, deployment, incidents."));
        for (Note note : notes) {
            String title = truncate(name + " - " + note.suffix(), 300);
            DelegatedAgent.drafted(level, () -> knowledgeService.createNode(slug, userId, CreateKnowledgeNodeRequest.builder()
                .type(note.type())
                .domain(note.domain())
                .title(title)
                .content("# " + title + "\n\n" + note.body())
                .refId(project.getId()) // rattachée au projet (refId), sans refType
                .parentNodeId(projectNodeId)
                .tags(List.of("project", "ingestion-auto"))
                .metadata(Map.of("generatedBy", "ingestion-auto"))
                .build()));
        }
    }

    /**
     * Fiche de contexte metier de l'espace de travail (« que fait l'entreprise / equipe ? »), ecrite a
     * l'onboarding / a la creation. Aucun LLM (c'est le texte de l'equipe). Upsert idempotent
     * ({@code refType=WORKSPACE}). Rien a ecrire si l'activite est vide.
     */
    @Transactional
    public void writeWorkspaceNode(String slug, Long workspaceId, Long userId) {
        Workspace ws = workspaceRepository.findById(workspaceId).orElse(null);
        if (ws == null) {
            log.warn("Ingestion Brain OS : espace {} introuvable a l'ecriture", workspaceId);
            return;
        }
        String activity = ws.getActivity();
        if (activity == null || activity.isBlank()) {
            log.debug("Ingestion Brain OS : espace {} sans activite, rien a ecrire", workspaceId);
            return;
        }
        // Le node refType=WORKSPACE EST le DOSSIER d'espace (cree par le seed) : on l'enrichit du
        // contexte metier au lieu de creer une fiche « Contexte » a plat a cote. Titre = nom de l'espace.
        String title = truncate(ws.getName(), 300);
        String content = "# " + ws.getName() + "\n\n"
            + activity.trim() + "\n\n"
            + "Shared foundation: [[" + BrainTemplateService.SHARED_FOUNDATION_TITLE + "]]. Each project has its own folder below.\n\n#context #company\n";

        Map<String, Object> metadata = new LinkedHashMap<>();
        metadata.put("workspaceLevel", true);
        metadata.put("generatedBy", "ingestion-auto");
        metadata.put("mode", "facts-only");

        Optional<KnowledgeNode> existing = nodeRepository
            .findFirstByWorkspaceIdAndRefTypeAndRefId(workspaceId, NodeRefType.WORKSPACE, workspaceId);

        // Le nom et l'activité de l'espace, écrits par l'équipe, réécrits en entier (V142).
        DelegatedAgent.rewrite(TextOrigin.PEOPLE, () -> {
            if (existing.isPresent()) {
                knowledgeService.updateNode(slug, existing.get().getId(), userId, UpdateKnowledgeNodeRequest.builder()
                    .title(title)
                    .content(content)
                    .metadata(metadata)
                    .tags(WORKSPACE_TAGS)
                    .build());
            } else {
                // Vieux brain a plat (sans dossier d'espace) : cree la fiche a la racine (non regressif).
                knowledgeService.createNode(slug, userId, CreateKnowledgeNodeRequest.builder()
                    .type("README")
                    .domain("PROJET")
                    .title(title)
                    .content(content)
                    .refType("WORKSPACE")
                    .refId(workspaceId)
                    .tags(WORKSPACE_TAGS)
                    .metadata(metadata)
                    .build());
            }
            return null;
        });
        log.info("Brain OS <- dossier d'espace « {} » enrichi du contexte", ws.getName());
    }

    /** Rendu deterministe de la fiche projet (format Obsidian). La description peut etre absente. */
    private String renderProjectContext(Project p) {
        StringBuilder sb = new StringBuilder();
        sb.append("> [!info] Project sheet, written when the project was created. The context comes from the team.\n\n");
        sb.append("## Context\n\n");
        sb.append("- **Project**: ").append(p.getName()).append(" (`").append(p.getIdentifier()).append("`)\n");
        String desc = p.getDescription();
        sb.append("- **Description**: ")
          .append(desc != null && !desc.isBlank() ? desc.trim() : "(none)").append("\n");
        if (p.getRepoFullName() != null && !p.getRepoFullName().isBlank()) {
            sb.append("- **Repository**: `").append(p.getRepoFullName()).append("`\n");
        }
        sb.append("\n#project #context\n");
        return sb.toString();
    }

    // =========================================================================
    // Le rendu déterministe — écrit dans tous les cas, LLM ou pas
    // =========================================================================

    private String renderFacts(CycleFacts f, Long workspaceId, boolean closed) {
        StringBuilder sb = new StringBuilder();
        sb.append(closed
            ? "> [!info] Retro written automatically when the cycle closed. The facts come from the database.\n\n"
            : "> [!note] Cycle in progress: this summary updates each time an issue is done.\n\n");

        sb.append("## Facts\n\n");
        sb.append("- **Cycle**: ").append(f.cycleName());
        if (f.startDate() != null || f.endDate() != null) {
            sb.append(" (").append(f.startDate() != null ? f.startDate() : "?")
              .append(" → ").append(f.endDate() != null ? f.endDate() : "?").append(")");
        }
        sb.append("\n- **Project**: ").append(f.projectName()).append(" (`").append(f.projectIdentifier()).append("`)\n");
        sb.append("- **Scope**: ").append(f.total()).append(" issues: ")
          .append(f.delivered().size()).append(" delivered, ")
          .append(f.slipped().size()).append(" not delivered, ")
          .append(f.cancelled().size()).append(" cancelled\n");
        sb.append("- **Completion**: ").append(f.completionRate()).append("%\n");
        sb.append("- **Effort**: ").append(f.pointsDelivered()).append(" of ")
          .append(f.pointsPlanned()).append(" planned points delivered\n\n");

        appendIssueSection(sb, closed ? "Delivered" : "Done so far", f.delivered(), workspaceId);
        appendIssueSection(sb, closed ? "Not delivered (moved out)" : "Remaining", f.slipped(), workspaceId);
        appendIssueSection(sb, "Cancelled", f.cancelled(), workspaceId);

        appendCountTable(sb, "By type", "Type", f.byType());
        appendCountTable(sb, "By assignee", "Assignee", f.byAssignee());

        return sb.toString();
    }

    /** Le pire niveau des titres de specs qu'une note de cycle cite pour ses issues ({@link #appendIssueSection}). */
    private TextOrigin specTitles(CycleFacts f, Long workspaceId) {
        TextOrigin origin = TextOrigin.PEOPLE;
        for (List<IssueFact> section : List.of(f.delivered(), f.slipped(), f.cancelled())) {
            for (IssueFact issue : section.subList(0, Math.min(section.size(), LIST_CAP))) {
                origin = origin.worst(nodeRepository
                    .findFirstByWorkspaceIdAndRefTypeAndRefId(workspaceId, NodeRefType.ISSUE, issue.issueId())
                    .map(spec -> spec.getOrigin().titleOnly()).orElse(TextOrigin.PEOPLE));
            }
        }
        return origin;
    }

    /**
     * Liste une section d'issues. Une issue qui possède déjà un node (sa spec approuvée) est citée
     * en {@code [[wikilink]]} → l'arête vers la spec se crée toute seule : la rétro se raccroche au
     * tissu existant du graphe au lieu de flotter à côté.
     */
    private void appendIssueSection(StringBuilder sb, String heading, List<IssueFact> issues, Long workspaceId) {
        if (issues.isEmpty()) return;
        sb.append("### ").append(heading).append("\n\n");
        int shown = Math.min(issues.size(), LIST_CAP);
        for (IssueFact issue : issues.subList(0, shown)) {
            sb.append("- `").append(issue.key()).append("`: ").append(issue.title());
            sb.append(" *(").append(issue.assignee());
            if (issue.points() != null) sb.append(", ").append(issue.points()).append(" pts");
            sb.append(")*");
            nodeRepository.findFirstByWorkspaceIdAndRefTypeAndRefId(workspaceId, NodeRefType.ISSUE, issue.issueId())
                .ifPresent(spec -> sb.append(" → [[").append(spec.getTitle()).append("]]"));
            sb.append("\n");
        }
        if (issues.size() > shown) {
            sb.append("- _… and ").append(issues.size() - shown).append(" more (list capped at ")
              .append(LIST_CAP).append(")_\n");
        }
        sb.append("\n");
    }

    private void appendCountTable(StringBuilder sb, String heading, String column, Map<String, Integer> counts) {
        if (counts.isEmpty()) return;
        sb.append("### ").append(heading).append("\n\n");
        sb.append("| ").append(column).append(" | Issues |\n|---|---|\n");
        counts.forEach((key, count) -> sb.append("| ").append(key).append(" | ").append(count).append(" |\n"));
        sb.append("\n");
    }

    /** Wikilink vers la note « Done & shipped » du projet + tags : c'est ce qui insère le relevé dans le réseau. */
    private String footer(String projectName, boolean synthesisMissing) {
        return "\n---\n\nFiled under [[" + projectName + " - " + BrainTemplateService.PROJECT_NOTE_SUFFIXES.get(2) + "]]"
            + (synthesisMissing ? "\n\n_AI summary unavailable: only the facts are recorded._" : "")
            + "\n\n#cycle #retro #ingestion-auto\n";
    }

    private String truncate(String s, int max) {
        return s != null && s.length() > max ? s.substring(0, max) : s;
    }
}
