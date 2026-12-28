package com.taskforce.tf_api.core.service;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Lazy;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import com.taskforce.tf_api.core.dto.request.CreateIssueCommentRequest;
import com.taskforce.tf_api.core.dto.request.CreateIssueRelationRequest;
import com.taskforce.tf_api.core.dto.request.CreateIssueRequest;
import com.taskforce.tf_api.core.dto.request.CreateIssueStatusRequest;
import com.taskforce.tf_api.core.dto.request.ReorderStatusesRequest;
import com.taskforce.tf_api.core.dto.request.UpdateIssueRequest;
import com.taskforce.tf_api.core.dto.request.UpdateIssueStatusRequest;
import com.taskforce.tf_api.core.dto.response.IssueActivityResponse;
import com.taskforce.tf_api.core.dto.response.IssueCommentResponse;
import com.taskforce.tf_api.core.dto.response.IssueHitResponse;
import com.taskforce.tf_api.core.dto.response.IssueRelationResponse;
import com.taskforce.tf_api.core.dto.request.CreateChecklistItemRequest;
import com.taskforce.tf_api.core.dto.request.LogWorkRequest;
import com.taskforce.tf_api.core.dto.response.WorklogResponse;
import com.taskforce.tf_api.core.model.IssueWorklog;
import com.taskforce.tf_api.core.repository.IssueWorklogRepository;
import com.taskforce.tf_api.core.dto.request.UpdateChecklistItemRequest;
import com.taskforce.tf_api.core.dto.response.ChecklistItemResponse;
import com.taskforce.tf_api.core.dto.response.IssueRealtimeEvent;
import com.taskforce.tf_api.core.dto.response.IssueResponse;
import com.taskforce.tf_api.core.model.IssueChecklistItem;
import com.taskforce.tf_api.core.repository.IssueChecklistItemRepository;
import com.taskforce.tf_api.core.dto.response.IssueStatusResponse;
import com.taskforce.tf_api.core.dto.response.IssueTypeResponse;
import com.taskforce.tf_api.core.dto.response.IssueSummaryResponse;
import com.taskforce.tf_api.core.dto.response.ProjectIssueRelationsResponse;
import com.taskforce.tf_api.core.dto.response.ProjectLabelResponse;
import com.taskforce.tf_api.core.dto.response.UserSummaryResponse;
import com.taskforce.tf_api.core.enums.IssueActivityType;
import com.taskforce.tf_api.core.enums.IssuePriority;
import com.taskforce.tf_api.core.enums.IssueRelationType;
import com.taskforce.tf_api.core.enums.IssueStatusCategory;
import com.taskforce.tf_api.core.enums.WebhookEventType;
import com.taskforce.tf_api.core.event.IssueCompletedEvent;
import com.taskforce.tf_api.core.service.webhook.WorkspaceWebhookEvent;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.IssueActivity;
import com.taskforce.tf_api.core.model.IssueComment;
import com.taskforce.tf_api.core.model.IssueRelation;
import com.taskforce.tf_api.core.model.IssueSequenceCounter;
import com.taskforce.tf_api.core.model.IssueStatus;
import com.taskforce.tf_api.core.model.IssueType;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.ProjectLabel;
import com.taskforce.tf_api.core.model.AssignmentStatus;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.WorkspaceMember;
import com.taskforce.tf_api.core.repository.IssueActivityRepository;
import com.taskforce.tf_api.core.repository.IssueCommentRepository;
import com.taskforce.tf_api.core.repository.IssueRelationRepository;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.repository.IssueSequenceCounterRepository;
import com.taskforce.tf_api.core.repository.IssueStatusRepository;
import com.taskforce.tf_api.core.repository.IssueTypeRepository;
import com.taskforce.tf_api.core.repository.ProjectLabelRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.security.DelegatedAgent;
import com.taskforce.tf_api.shared.dto.PageResponse;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ForbiddenException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import lombok.extern.slf4j.Slf4j;

/**
 * Service de gestion des issues.
 * Toutes les opérations sont scopées par workspace + projet.
 */
@Service
@Slf4j
public class IssueService {

    private final IssueRepository               issueRepository;
    private final IssueStatusRepository         issueStatusRepository;
    private final IssueTypeRepository           issueTypeRepository;
    private final IssueSequenceCounterRepository sequenceCounterRepository;
    private final IssueCommentRepository        commentRepository;
    private final IssueActivityRepository       activityRepository;
    private final IssueRelationRepository       relationRepository;
    private final ProjectRepository             projectRepository;
    private final WorkspaceRepository           workspaceRepository;
    private final WorkspaceMemberRepository     workspaceMemberRepository;
    private final UserRepository                userRepository;
    private final NotificationService           notificationService;
    private final ProjectLabelRepository        projectLabelRepository;
    private final SimpMessagingTemplate         messagingTemplate;
    private final IssueChecklistItemRepository  checklistRepository;
    private final IssueWorklogRepository        worklogRepository;
    private final SlackIntegrationService       slackService;
    private final ProjectVisibilityGuard        visibilityGuard;
    private final ApplicationEventPublisher     events;

    public IssueService(
        IssueRepository issueRepository,
        IssueStatusRepository issueStatusRepository,
        IssueTypeRepository issueTypeRepository,
        IssueSequenceCounterRepository sequenceCounterRepository,
        IssueCommentRepository commentRepository,
        IssueActivityRepository activityRepository,
        IssueRelationRepository relationRepository,
        ProjectRepository projectRepository,
        WorkspaceRepository workspaceRepository,
        WorkspaceMemberRepository workspaceMemberRepository,
        UserRepository userRepository,
        @org.springframework.context.annotation.Lazy NotificationService notificationService,
        ProjectLabelRepository projectLabelRepository,
        SimpMessagingTemplate messagingTemplate,
        IssueChecklistItemRepository checklistRepository,
        IssueWorklogRepository worklogRepository,
        SlackIntegrationService slackService,
        ProjectVisibilityGuard visibilityGuard,
        ApplicationEventPublisher events
    ) {
        this.issueRepository = issueRepository;
        this.issueStatusRepository = issueStatusRepository;
        this.issueTypeRepository = issueTypeRepository;
        this.sequenceCounterRepository = sequenceCounterRepository;
        this.commentRepository = commentRepository;
        this.activityRepository = activityRepository;
        this.relationRepository = relationRepository;
        this.projectRepository = projectRepository;
        this.workspaceRepository = workspaceRepository;
        this.workspaceMemberRepository = workspaceMemberRepository;
        this.userRepository = userRepository;
        this.notificationService = notificationService;
        this.projectLabelRepository = projectLabelRepository;
        this.messagingTemplate = messagingTemplate;
        this.checklistRepository = checklistRepository;
        this.worklogRepository = worklogRepository;
        this.slackService = slackService;
        this.visibilityGuard = visibilityGuard;
        this.events = events;
    }

    // =========================================================================
    // Seeding par défaut (appelé à la création d'un projet)
    // =========================================================================

    /**
     * Insère les statuts et types d'issues par défaut pour un nouveau projet.
     * Appelé dans ProjectService.createProject().
     */
    @Transactional
    public void seedDefaultStatusesAndTypes(Project project) {
        // --- Statuts ---
        issueStatusRepository.save(buildStatus(project, "Backlog",     "#736e67", IssueStatusCategory.BACKLOG,    (short) 0, false));
        issueStatusRepository.save(buildStatus(project, "Todo",        "#2f6bf6", IssueStatusCategory.UNSTARTED,  (short) 1, true));
        issueStatusRepository.save(buildStatus(project, "In Progress", "#ffaa0d", IssueStatusCategory.STARTED,    (short) 2, false));
        issueStatusRepository.save(buildStatus(project, "Done",        "#418b5c", IssueStatusCategory.COMPLETED,  (short) 3, false));
        issueStatusRepository.save(buildStatus(project, "Cancelled",   "#e14322", IssueStatusCategory.CANCELLED,  (short) 4, false));

        // --- Types ---
        issueTypeRepository.save(buildType(project, "Task",    "#2f6bf6", "circle-dot", true));
        issueTypeRepository.save(buildType(project, "Bug",     "#e14322", "bug",        false));
        issueTypeRepository.save(buildType(project, "Feature", "#418b5c", "zap",        false));

        // --- Compteur séquence (uniquement si absent) ---
        boolean counterExists = sequenceCounterRepository.findByProjectIdForUpdate(project.getId()).isPresent();
        if (!counterExists) {
            IssueSequenceCounter counter = IssueSequenceCounter.builder()
                .project(project)
                .lastNumber(0)
                .build();
            sequenceCounterRepository.save(counter);
        }

        log.info("Statuts, types et compteur d'issues initialisés pour le projet '{}'", project.getIdentifier());
    }

    private IssueStatus buildStatus(Project project, String name, String color,
                                    IssueStatusCategory category, short position, boolean isDefault) {
        return IssueStatus.builder()
            .project(project)
            .name(name)
            .color(color)
            .category(category)
            .position(position)
            .isDefault(isDefault)
            .build();
    }

    private IssueType buildType(Project project, String name, String color, String icon, boolean isDefault) {
        return IssueType.builder()
            .project(project)
            .name(name)
            .color(color)
            .icon(icon)
            .isDefault(isDefault)
            .build();
    }

    // =========================================================================
    // Issues — CRUD
    // =========================================================================

    /**
     * Liste toutes les issues d'un projet (premier niveau uniquement).
     */
    @Transactional(readOnly = true)
    public List<IssueResponse> listIssues(String workspaceSlug, Long projectId, Long requestingUserId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), requestingUserId);
        visibilityGuard.assertCanView(project, requestingUserId); // projet privé : membres invités + OWNER/ADMIN
        return issueRepository.findForKanban(project.getId()).stream()
            .map(this::toResponse)
            .toList();
    }

    /**
     * Liste paginée des issues d'un projet (QA2-33) — triée par sequenceNumber desc.
     * Additif : ne remplace pas {@link #listIssues} (utilisé par le board/kanban qui charge tout).
     */
    @Transactional(readOnly = true)
    public PageResponse<IssueResponse> listIssuesPaged(String workspaceSlug, Long projectId,
                                                       Long requestingUserId,
                                                       org.springframework.data.domain.Pageable pageable) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), requestingUserId);
        visibilityGuard.assertCanView(project, requestingUserId); // projet privé : membres invités + OWNER/ADMIN
        return PageResponse.of(
            issueRepository.findByProjectIdOrderBySequenceNumberDesc(project.getId(), pageable)
                .map(this::toResponse)
        );
    }

    /**
     * Retourne toutes les issues planifiées (startDate ou dueDate renseigné) du workspace — utilisé par la roadmap.
     */
    @Transactional(readOnly = true)
    public List<IssueResponse> getScheduledIssues(String slug, Long userId) {
        var ws = workspaceRepository.findBySlug(slug)
            .orElseThrow(() -> new ResourceNotFoundException("Workspace not found"));
        assertWorkspaceMember(ws.getId(), userId);
        // Visibilité projet privé : on ne renvoie que les issues des projets visibles par l'utilisateur.
        boolean admin = visibilityGuard.isWorkspaceAdmin(ws.getId(), userId);
        Set<Long> memberProjectIds = admin ? Set.of() : visibilityGuard.memberProjectIds(userId);
        return issueRepository.findScheduledByWorkspaceSlug(slug).stream()
            .filter(i -> admin || i.getProject().isPublic() || memberProjectIds.contains(i.getProject().getId()))
            .map(this::toResponse)
            .toList();
    }

    /**
     * Retourne toutes les issues assignées à l'utilisateur courant sur l'ensemble du workspace (vue My Work).
     */
    @Transactional(readOnly = true)
    public List<IssueResponse> listMyIssues(String slug, Long userId) {
        var ws = workspaceRepository.findBySlug(slug)
            .orElseThrow(() -> new ResourceNotFoundException("Workspace not found"));
        assertWorkspaceMember(ws.getId(), userId);
        // Pas de filtre de visibilité : une issue ASSIGNÉE à l'utilisateur implique qu'il y a accès
        // (on ne lui cache pas son propre travail, même sur un projet privé).
        return issueRepository.findByWorkspaceSlugAndAssigneeId(slug, userId).stream()
            .map(this::toResponse)
            .toList();
    }

    /** Les issues que la recherche de la fenêtre montre au plus. */
    public static final int SEARCH_MAX = 20;
    /** Une clé tapée en entier ou en partie : « OPS-35 », « ops 35 », « OPS-3 », « OPS ». */
    private static final Pattern SEARCH_KEY = Pattern.compile("^([A-Za-z][A-Za-z0-9]{0,9})(?:[-\\s]+(\\d{0,9}))?$");

    /**
     * La recherche de la fenêtre (Ctrl+K, le « @ » et le « + » du compositeur ; R123, R124) : les issues des projets que
     * la personne voit, par leur clé (« OPS-35 », « ops 35 », « OPS » pour celles du projet) ou par leur titre, la clé
     * exacte d'abord ; sans texte, les dernières changées. Les archivées n'y sont pas ; {@code limit} est borné à
     * {@link #SEARCH_MAX}.
     */
    @Transactional(readOnly = true)
    public List<IssueHitResponse> searchIssues(String slug, Long userId, String query, int limit) {
        var ws = workspaceRepository.findBySlug(slug)
            .orElseThrow(() -> new ResourceNotFoundException("Workspace not found"));
        assertWorkspaceMember(ws.getId(), userId);
        List<Long> visible = projectRepository.findByWorkspaceIdOrderByCreatedAtDesc(ws.getId()).stream()
            .filter(project -> visibilityGuard.canView(project, userId))
            .map(Project::getId)
            .toList();
        if (visible.isEmpty()) return List.of();
        var page = org.springframework.data.domain.PageRequest.of(0, Math.min(Math.max(limit, 1), SEARCH_MAX));
        String text = query == null ? "" : query.strip();
        List<Issue> found;
        if (text.isEmpty()) {
            found = issueRepository.findRecentInProjects(visible, page);
        } else {
            Matcher key = SEARCH_KEY.matcher(text);
            boolean typed = key.matches();
            String prefix = typed ? key.group(1).toUpperCase(java.util.Locale.ROOT) : "";
            String digits = typed && key.group(2) != null ? key.group(2) : "";
            Integer exact = digits.isEmpty() ? -1 : Integer.valueOf(digits);
            found = issueRepository.searchInProjects(visible, "%" + likeEscaped(text.toLowerCase(java.util.Locale.ROOT)) + "%",
                prefix, digits + "%", exact, page);
        }
        return found.stream().map(IssueService::toHit).toList();
    }

    /** Un texte cherché tel quel dans un LIKE : ses jokers et le caractère d'échappement ({@code !}) échappés. */
    static String likeEscaped(String text) {
        return text.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }

    private static IssueHitResponse toHit(Issue issue) {
        IssueStatus status = issue.getStatus();
        return new IssueHitResponse(issue.getId(), issue.getProject().getId(),
            issue.getProject().getIdentifier() + "-" + issue.getSequenceNumber(), issue.getTitle(),
            status == null ? null : status.getName(),
            status == null || status.getCategory() == null ? null : status.getCategory().name());
    }

    /**
     * Récupère une issue par son identifiant.
     */
    @Transactional(readOnly = true)
    public IssueResponse getIssue(String workspaceSlug, Long projectId, Long issueId, Long requestingUserId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), requestingUserId);
        visibilityGuard.assertCanView(project, requestingUserId); // projet privé : membres invités + OWNER/ADMIN
        Issue issue = resolveIssue(issueId, project.getId());
        return toResponse(issue);
    }

    /**
     * Crée une nouvelle issue dans le projet.
     */
    @Transactional
    public IssueResponse createIssue(String workspaceSlug, Long projectId,
                                     CreateIssueRequest request, Long reporterId) {
        return createIssue(workspaceSlug, projectId, request, reporterId, null);
    }

    /**
     * Crée une nouvelle issue dans le projet, en gardant à l'activité l'agent par qui la création passe : Cortex, pour
     * une issue créée depuis la carte qu'il a préparée (« Pierre created, prepared by Cortex »). Sans {@code via}, celui
     * de la session déléguée s'il y en a une.
     */
    @Transactional
    public IssueResponse createIssue(String workspaceSlug, Long projectId,
                                     CreateIssueRequest request, Long reporterId, String via) {
        return createIssue(workspaceSlug, projectId, request, reporterId, via, null);
    }

    /**
     * Crée une issue que l'import tire d'un outil de l'entreprise : {@code importedFrom}, la clé de son connecteur
     * (séance n°22, R158), que Cortex lit comme un contenu du dehors ; null pour une issue écrite dans TaskForce.
     */
    @Transactional
    public IssueResponse createIssue(String workspaceSlug, Long projectId, CreateIssueRequest request, Long reporterId,
                                     String via, String importedFrom) {
        Project project = resolveWritableProject(workspaceSlug, projectId, reporterId);

        User reporter = resolveUser(reporterId);

        // Statut
        IssueStatus status;
        if (request.getStatusId() != null) {
            status = issueStatusRepository.findById(request.getStatusId())
                .filter(s -> s.getProject().getId().equals(project.getId()))
                .orElseThrow(() -> new ResourceNotFoundException("Status not found"));
        } else {
            status = issueStatusRepository.findByProjectIdAndIsDefaultTrue(project.getId())
                .orElseThrow(() -> new BusinessException("This project has no default status"));
        }

        // Type
        IssueType type = null;
        if (request.getTypeId() != null) {
            type = issueTypeRepository.findById(request.getTypeId())
                .filter(t -> t.getProject().getId().equals(project.getId()))
                .orElseThrow(() -> new ResourceNotFoundException("Type not found"));
        }

        // Assignee
        User assignee = null;
        if (request.getAssigneeId() != null) {
            assignee = resolveUser(request.getAssigneeId());
        }

        // Parent
        Issue parent = null;
        if (request.getParentId() != null) {
            parent = resolveIssue(request.getParentId(), project.getId());
        }

        // Numéro de séquence atomique
        int seqNumber = incrementAndGetSequence(project.getId());

        // Position dans la colonne = nombre d'issues déjà dans ce statut
        int issuePosition = (int) issueRepository.countByProjectIdAndStatusId(project.getId(), status.getId());

        Issue issue = Issue.builder()
            .project(project)
            .sequenceNumber(seqNumber)
            .title(request.getTitle())
            .description(request.getDescription())
            .priority(request.getPriority() != null ? request.getPriority() : IssuePriority.NONE)
            .status(status)
            .type(type)
            .assignee(assignee)
            .reporter(reporter)
            .parent(parent)
            .position(issuePosition)
            .startDate(request.getStartDate() != null ? LocalDate.parse(request.getStartDate()) : null)
            .dueDate(request.getDueDate() != null ? LocalDate.parse(request.getDueDate()) : null)
            .storyPoints(request.getStoryPoints() != null && request.getStoryPoints() > 0 ? request.getStoryPoints() : null)
            .importedFrom(importedFrom)
            .build();
        // Écrite par un agent (le MCP de TaskForce, la session d'une mission) : son texte est un contenu du dehors, sauf pour
        // la mission qui l'a écrite (V142).
        issue.textWritten(DelegatedAgent.writingOrigin(), DelegatedAgent.writingRun().orElse(null));

        issue = issueRepository.save(issue);

        // Labels à la création (après le save : l'id de l'issue est requis pour la table
        // de jointure issue_label_assignments). Miroir de updateIssue, cf. ISS-01. Seuls ceux du
        // projet : un label d'un autre projet ne s'attache pas.
        if (request.getLabelIds() != null && !request.getLabelIds().isEmpty()) {
            issue.getLabels().addAll(projectLabelRepository.findAllById(request.getLabelIds()).stream()
                .filter(label -> label.getProject() != null && project.getId().equals(label.getProject().getId()))
                .toList());
            issue = issueRepository.save(issue);
        }

        logActivity(issue, reporter, IssueActivityType.CREATED, null, issue.getTitle(),
            via != null ? via : DelegatedAgent.current().orElse(null));

        // Assignation à la création : statut + notif. Self-assign = accepté d'office (pas de validation).
        if (assignee != null) {
            issue.setAssignedBy(reporter);
            if (assignee.getId().equals(reporter.getId())) {
                issue.setAssignmentStatus(AssignmentStatus.ACCEPTED);
            } else {
                issue.setAssignmentStatus(AssignmentStatus.PENDING);
                notificationService.notifyAssigned(issue, reporter);
            }
        }

        IssueResponse created = toResponse(issue);
        publishIssueEvent("created", issue.getProject().getId(), issue.getId(), created);
        publishWebhook(project, WebhookEventType.ISSUE_CREATED, reporterId, Map.of("issue", created), issue.getId());

        // Push Slack (best-effort, async) vers les canaux abonnés à "issue.created"
        slackService.notifyEvent(
            project.getWorkspace().getId(),
            "issue.created",
            "🆕 New issue *" + project.getIdentifier() + "-" + issue.getSequenceNumber() + "*: " + issue.getTitle()
        );

        return created;
    }

    /**
     * L'assigné ACCEPTE l'assignation en attente → statut ACCEPTED. Réservé à l'assigné courant.
     */
    @Transactional
    public IssueResponse acceptAssignment(Long issueId, Long userId) {
        Issue issue = resolveAssignmentTarget(issueId, userId);
        issue.setAssignmentStatus(AssignmentStatus.ACCEPTED);
        IssueResponse resp = toResponse(issue);
        publishIssueEvent("updated", issue.getProject().getId(), issue.getId(), resp);
        publishWebhook(issue.getProject(), WebhookEventType.ISSUE_UPDATED, userId, Map.of("issue", resp), issue.getId());
        return resp;
    }

    /**
     * L'assigné REFUSE l'assignation : l'issue est <b>désassignée</b> et l'auteur de l'assignation
     * est <b>prévenu</b> (il pourra réassigner, via Smart Assign s'il veut). Réservé à l'assigné courant.
     */
    @Transactional
    public IssueResponse declineAssignment(Long issueId, Long userId) {
        Issue issue = resolveAssignmentTarget(issueId, userId);
        User decliner = issue.getAssignee();
        User assignedBy = issue.getAssignedBy();

        issue.setAssignee(null);
        issue.setAssignmentStatus(null);
        issue.setAssignedBy(null);
        logActivity(issue, decliner, IssueActivityType.ASSIGNEE_CHANGED, decliner.getEmail(), null);

        if (assignedBy != null && !assignedBy.getId().equals(userId)) {
            notificationService.notifyAssignmentDeclined(issue, assignedBy, decliner);
        }

        IssueResponse resp = toResponse(issue);
        publishIssueEvent("updated", issue.getProject().getId(), issue.getId(), resp);
        publishWebhook(issue.getProject(), WebhookEventType.ISSUE_UPDATED, userId, Map.of("issue", resp), issue.getId());
        return resp;
    }

    /** Charge l'issue et vérifie que {@code userId} en est bien l'assigné (sinon 403). */
    private Issue resolveAssignmentTarget(Long issueId, Long userId) {
        Issue issue = issueRepository.findById(issueId)
            .orElseThrow(() -> new ResourceNotFoundException("Issue not found"));
        if (issue.getAssignee() == null || !issue.getAssignee().getId().equals(userId)) {
            throw new ForbiddenException("This assignment isn't yours");
        }
        return issue;
    }

    /**
     * Met à jour une issue (patch partiel).
     */
    @Transactional
    public IssueResponse updateIssue(String workspaceSlug, Long projectId, Long issueId,
                                     UpdateIssueRequest request, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);

        Issue issue = resolveIssue(issueId, project.getId());
        User actor = resolveUser(userId);
        // Un glisser-déposer dans une colonne ne change que la position : rien à annoncer hors de l'écran.
        boolean positionOnly = isPositionOnly(request);

        boolean textChanged = false;
        if (request.getTitle() != null && !request.getTitle().isBlank()) {
            String old = issue.getTitle();
            issue.setTitle(request.getTitle());
            if (!old.equals(issue.getTitle())) {
                logActivity(issue, actor, IssueActivityType.TITLE_CHANGED, old, issue.getTitle());
                textChanged = true;
            }
        }
        if (request.getDescription() != null) {
            textChanged |= !request.getDescription().equals(issue.getDescription());
            issue.setDescription(request.getDescription());
            logActivity(issue, actor, IssueActivityType.DESCRIPTION_CHANGED, null, null);
        }
        // Un agent qui change le texte d'une tâche en fait un contenu du dehors ; un membre qui le change ensuite n'y peut
        // rien : le texte garde ce que l'agent y a mis (ADR-032). Il reste celui de sa mission tant qu'elle seule l'écrit
        // (V142).
        if (textChanged) {
            issue.textWritten(DelegatedAgent.writingOrigin(), DelegatedAgent.writingRun().orElse(null));
        }
        if (request.getPriority() != null && !request.getPriority().equals(issue.getPriority())) {
            String old = issue.getPriority().name();
            issue.setPriority(request.getPriority());
            logActivity(issue, actor, IssueActivityType.PRIORITY_CHANGED, old, request.getPriority().name());
        }
        if (request.getStatusId() != null) {
            IssueStatus newStatus = issueStatusRepository.findById(request.getStatusId())
                .filter(s -> s.getProject().getId().equals(project.getId()))
                .orElseThrow(() -> new ResourceNotFoundException("Status not found"));
            if (!newStatus.getId().equals(issue.getStatus().getId())) {
                String old = issue.getStatus().getName();
                issue.setStatus(newStatus);
                if (newStatus.getCategory() == IssueStatusCategory.COMPLETED && issue.getCompletedAt() == null) {
                    issue.setCompletedAt(LocalDateTime.now());
                    logActivity(issue, actor, IssueActivityType.COMPLETED, null, newStatus.getName());
                    // … et le Brain OS rafraîchit le relevé du cycle porteur. Publié sous la même garde
                    // « une seule fois », consommé après commit — cf. BrainIngestionListener.
                    events.publishEvent(new IssueCompletedEvent(
                        workspaceSlug, project.getWorkspace().getId(), project.getId(), issue.getId(), userId));
                } else if (newStatus.getCategory() != IssueStatusCategory.COMPLETED && issue.getCompletedAt() != null) {
                    issue.setCompletedAt(null);
                    logActivity(issue, actor, IssueActivityType.REOPENED, old, newStatus.getName());
                } else {
                    logActivity(issue, actor, IssueActivityType.STATUS_CHANGED, old, newStatus.getName());
                }
                notificationService.notifyStatusChanged(issue, actor, newStatus.getName());
            }
        }
        if (request.getTypeId() != null) {
            IssueType newType = issueTypeRepository.findById(request.getTypeId())
                .filter(t -> t.getProject().getId().equals(project.getId()))
                .orElseThrow(() -> new ResourceNotFoundException("Type not found"));
            String old = issue.getType() != null ? issue.getType().getName() : null;
            issue.setType(newType);
            logActivity(issue, actor, IssueActivityType.TYPE_CHANGED, old, newType.getName());
        }
        if (request.getAssigneeId() != null) {
            User newAssignee = resolveUser(request.getAssigneeId());
            String old = issue.getAssignee() != null ? issue.getAssignee().getEmail() : null;
            issue.setAssignee(newAssignee);
            issue.setAssignedBy(actor);
            logActivity(issue, actor, IssueActivityType.ASSIGNEE_CHANGED, old, newAssignee.getEmail());
            // (Ré)assignation : à valider par l'assigné, sauf self-assign (accepté d'office).
            if (newAssignee.getId().equals(actor.getId())) {
                issue.setAssignmentStatus(AssignmentStatus.ACCEPTED);
            } else {
                issue.setAssignmentStatus(AssignmentStatus.PENDING);
                notificationService.notifyAssigned(issue, actor);
            }
        } else if (Boolean.TRUE.equals(request.getUnassign()) && issue.getAssignee() != null) {
            // Retirer l'assigné : un assigneeId à null ne dit rien dans un patch partiel (« Undo » d'une assignation, R77).
            String old = issue.getAssignee().getEmail();
            issue.setAssignee(null);
            issue.setAssignedBy(null);
            issue.setAssignmentStatus(null);
            logActivity(issue, actor, IssueActivityType.ASSIGNEE_CHANGED, old, null);
        }
        if (request.getParentId() != null) {
            Issue newParent = resolveIssue(request.getParentId(), project.getId());
            String old = issue.getParent() != null ? issue.getParent().getId().toString() : null;
            issue.setParent(newParent);
            logActivity(issue, actor, IssueActivityType.PARENT_CHANGED, old, newParent.getId().toString());
        }
        if (request.getStartDate() != null) {
            issue.setStartDate(LocalDate.parse(request.getStartDate()));
            logActivity(issue, actor, IssueActivityType.START_DATE_CHANGED, null, request.getStartDate());
        }
        if (request.getDueDate() != null) {
            issue.setDueDate(LocalDate.parse(request.getDueDate()));
            logActivity(issue, actor, IssueActivityType.DUE_DATE_CHANGED, null, request.getDueDate());
        } else if (Boolean.TRUE.equals(request.getClearDueDate()) && issue.getDueDate() != null) {
            String old = issue.getDueDate().toString();
            issue.setDueDate(null);
            logActivity(issue, actor, IssueActivityType.DUE_DATE_CHANGED, old, null);
        }
        if (request.getPosition() != null) {
            issue.setPosition(request.getPosition());
        }
        if (request.getStoryPoints() != null) {
            // 0 = retirer l'estimation (null en base) ; >0 = valeur
            issue.setStoryPoints(request.getStoryPoints() == 0 ? null : request.getStoryPoints());
        }
        if (request.getLabelIds() != null) {
            List<ProjectLabel> newLabels = new ArrayList<>(projectLabelRepository.findAllById(request.getLabelIds()));
            Set<Long> oldIds = issue.getLabels().stream().map(ProjectLabel::getId).collect(Collectors.toSet());
            Set<Long> newIds = newLabels.stream().map(ProjectLabel::getId).collect(Collectors.toSet());
            for (ProjectLabel added : newLabels) {
                if (!oldIds.contains(added.getId())) {
                    logActivity(issue, actor, IssueActivityType.LABEL_ADDED, null, added.getName());
                }
            }
            for (ProjectLabel removed : issue.getLabels()) {
                if (!newIds.contains(removed.getId())) {
                    logActivity(issue, actor, IssueActivityType.LABEL_REMOVED, removed.getName(), null);
                }
            }
            // Appliquer le delta sur la collection gérée : retirer UNIQUEMENT les labels
            // absents de la nouvelle sélection, ajouter UNIQUEMENT les nouveaux. Combiné au
            // mapping Set (cf. Issue#labels), Hibernate émet des INSERT/DELETE ligne à ligne
            // et ne touche pas aux labels inchangés — plus de violation de PK composite.
            issue.getLabels().removeIf(l -> !newIds.contains(l.getId()));
            for (ProjectLabel added : newLabels) {
                if (!oldIds.contains(added.getId())) {
                    issue.getLabels().add(added);
                }
            }
        }

        issue = issueRepository.save(issue);
        IssueResponse updated = toResponse(issue);
        // Effets de bord best-effort : une panne de messagerie temps réel (relais STOMP) ou de Slack ne
        // doit JAMAIS faire échouer — ni rollback — l'édition de l'issue. Sans ces gardes, un connecteur
        // Slack mal en point ou un broker indisponible remontait en 500 sur un simple ajout de label,
        // affiché à tort comme un refus de droits (ISS-06).
        try {
            publishIssueEvent("updated", issue.getProject().getId(), issue.getId(), updated);
        } catch (Exception e) {
            log.warn("Publication temps réel 'issue.updated' échouée (non bloquant) : {}", e.getMessage());
        }
        if (positionOnly) return updated;
        publishWebhook(project, WebhookEventType.ISSUE_UPDATED, userId, Map.of("issue", updated), issue.getId());
        try {
            slackService.notifyEvent(issue.getProject().getWorkspace().getId(), "issue.updated",
                "✏️ Issue *" + issue.getProject().getIdentifier() + "-" + issue.getSequenceNumber() + "* updated: " + issue.getTitle());
        } catch (Exception e) {
            log.warn("Notification Slack 'issue.updated' échouée (non bloquant) : {}", e.getMessage());
        }
        return updated;
    }

    /** Liste les sous-tâches (issues enfants) d'une issue. */
    @Transactional
    public List<IssueResponse> listChildren(String workspaceSlug, Long projectId, Long issueId, Long userId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanView(project, userId); // projet privé : membres invités + OWNER/ADMIN
        resolveIssue(issueId, project.getId()); // valide l'appartenance au projet
        return issueRepository.findByParentIdOrderBySequenceNumberAsc(issueId).stream()
            .map(this::toResponse)
            .toList();
    }

    // =========================================================================
    // Checklist (PROD-2.3)
    // =========================================================================

    @Transactional
    public List<ChecklistItemResponse> listChecklist(String slug, Long projectId, Long issueId, Long userId) {
        resolveChecklistScope(slug, projectId, issueId, userId);
        return checklistRepository.findByIssueIdOrderByPositionAscIdAsc(issueId).stream()
            .map(ChecklistItemResponse::from)
            .toList();
    }

    @Transactional
    public ChecklistItemResponse addChecklistItem(String slug, Long projectId, Long issueId, Long userId,
                                                  CreateChecklistItemRequest request) {
        assertWritableChecklistScope(slug, projectId, issueId, userId);
        IssueChecklistItem item = IssueChecklistItem.builder()
            .issueId(issueId)
            .content(request.getContent().trim())
            .done(false)
            .position((int) checklistRepository.countByIssueId(issueId))
            .build();
        // Écrite par un agent, ou rédigée par un modèle : un contenu du dehors pour qui la lit, sauf pour la mission qui l'a
        // écrite (V142).
        item.written(DelegatedAgent.writingOrigin(), DelegatedAgent.writingRun().orElse(null));
        return ChecklistItemResponse.from(checklistRepository.save(item));
    }

    /** Ce que la session d'une mission lit quand elle recoche une ligne qu'une personne a décochée (V143). */
    public static final String UNCHECKED_BY_A_PERSON = "A person unchecked this item, so only a person can check it again. "
        + "Say in your summary that you think it is done.";

    /**
     * Met à jour une ligne de la checklist. La cocher ou la décocher entre à l'activité de l'issue, avec son texte : par
     * la personne, ou par l'agent d'une mission qui coche ce qu'il a fait, en son nom. Qui l'a cochée, et ce qu'une
     * personne a décoché, restent sur la ligne (V143).
     */
    @Transactional
    public ChecklistItemResponse updateChecklistItem(String slug, Long projectId, Long issueId, Long itemId,
                                                     Long userId, UpdateChecklistItemRequest request) {
        Issue issue = assertWritableChecklistScope(slug, projectId, issueId, userId);
        IssueChecklistItem item = checklistRepository.findByIdAndIssueId(itemId, issueId)
            .orElseThrow(() -> new ResourceNotFoundException("Checklist item not found"));
        if (request.getContent() != null && !request.getContent().isBlank()
            && !request.getContent().trim().equals(item.getContent())) {
            // Comme le texte d'une tâche : la marque reste, et le run ne reste que si sa mission seule l'écrit (V142).
            item.written(DelegatedAgent.writingOrigin(), DelegatedAgent.writingRun().orElse(null));
            item.setContent(request.getContent().trim());
        }
        boolean toggled = request.getDone() != null && request.getDone() != item.isDone();
        Long mission = DelegatedAgent.missionRun().orElse(null);
        // Ce qu'une personne a décoché, seule une personne le recoche : la session d'une mission ne le fait pas (V143).
        if (toggled && request.getDone() && item.isUncheckedByPerson() && mission != null) {
            throw new BusinessException(UNCHECKED_BY_A_PERSON);
        }
        if (toggled) {
            item.toggled(request.getDone(), !DelegatedAgent.agentWrites(), mission);
            logActivity(issue, resolveUser(userId),
                request.getDone() ? IssueActivityType.CHECKLIST_CHECKED : IssueActivityType.CHECKLIST_UNCHECKED,
                null, item.getContent());
        }
        if (request.getPosition() != null) {
            item.setPosition(request.getPosition());
        }
        IssueChecklistItem saved = checklistRepository.save(item);
        // L'agent d'une mission coche ce qu'il dit avoir fait : il le déclare, et le dossier de la mission le garde comme
        // tel, à distinguer de ce qu'une personne coche (R212, point 8 de la séance n°30).
        if (toggled) {
            DelegatedAgent.missionRun().ifPresent(runId -> events.publishEvent(new ChecklistDeclared(runId, saved)));
        }
        return ChecklistItemResponse.from(saved);
    }

    /** Une ligne de la liste cochée, ou décochée, par l'agent d'une mission, dans la session déléguée de cette mission. */
    public record ChecklistDeclared(Long runId, IssueChecklistItem item) {
    }

    @Transactional
    public void deleteChecklistItem(String slug, Long projectId, Long issueId, Long itemId, Long userId) {
        assertWritableChecklistScope(slug, projectId, issueId, userId);
        IssueChecklistItem item = checklistRepository.findByIdAndIssueId(itemId, issueId)
            .orElseThrow(() -> new ResourceNotFoundException("Checklist item not found"));
        checklistRepository.delete(item);
    }

    /** Vérifie projet + appartenance workspace + issue, pour les opérations de checklist. */
    private void resolveChecklistScope(String slug, Long projectId, Long issueId, Long userId) {
        Project project = resolveProject(slug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanView(project, userId); // projet privé : membres invités + OWNER/ADMIN
        resolveIssue(issueId, project.getId());
    }

    // =========================================================================
    // Time tracking — worklogs (BE-ISS-012)
    // =========================================================================

    @Transactional(readOnly = true)
    public List<WorklogResponse> listWorklogs(String slug, Long projectId, Long issueId, Long userId) {
        resolveChecklistScope(slug, projectId, issueId, userId);
        return worklogRepository.findByIssueIdOrderByLoggedAtDescIdDesc(issueId).stream()
            .map(w -> WorklogResponse.from(w, toUserSummary(w.getUser())))
            .toList();
    }

    @Transactional
    public WorklogResponse addWorklog(String slug, Long projectId, Long issueId, Long userId, LogWorkRequest request) {
        assertWritableChecklistScope(slug, projectId, issueId, userId);
        User author = resolveUser(userId);
        LocalDate loggedAt = (request.getLoggedAt() != null && !request.getLoggedAt().isBlank())
            ? LocalDate.parse(request.getLoggedAt())
            : LocalDate.now();
        IssueWorklog worklog = IssueWorklog.builder()
            .issueId(issueId)
            .user(author)
            .minutes(request.getMinutes())
            .description(request.getDescription() != null && !request.getDescription().isBlank()
                ? request.getDescription().trim() : null)
            .loggedAt(loggedAt)
            .build();
        return WorklogResponse.from(worklogRepository.save(worklog), toUserSummary(author));
    }

    @Transactional
    public void deleteWorklog(String slug, Long projectId, Long issueId, Long worklogId, Long userId) {
        assertWritableChecklistScope(slug, projectId, issueId, userId);
        IssueWorklog worklog = worklogRepository.findByIdAndIssueId(worklogId, issueId)
            .orElseThrow(() -> new ResourceNotFoundException("Time entry not found"));
        // Seul l'auteur de l'entrée peut la supprimer (cohérent avec les commentaires).
        if (!worklog.getUser().getId().equals(userId)) {
            throw new BusinessException("You can only delete your own time entries");
        }
        worklogRepository.delete(worklog);
    }

    /**
     * Supprime une issue.
     */
    @Transactional
    public void deleteIssue(String workspaceSlug, Long projectId, Long issueId, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);
        Issue issue = resolveIssue(issueId, project.getId());
        // Capture avant suppression pour la notif Slack
        String issueRef   = project.getIdentifier() + "-" + issue.getSequenceNumber();
        String issueTitle = issue.getTitle();
        Long   workspaceId = project.getWorkspace().getId();
        Map<String, Object> deleted = issueRef(project, issue);
        issueRepository.delete(issue);
        publishIssueEvent("deleted", project.getId(), issueId, null);
        publishWebhook(project, WebhookEventType.ISSUE_DELETED, userId, Map.of("issue", deleted), null);
        slackService.notifyEvent(workspaceId, "issue.deleted", "🗑️ Issue *" + issueRef + "* deleted: " + issueTitle);
        log.info("Issue {} supprimée du projet {}", issueId, projectId);
    }

    /** Archive ou désarchive une issue (masquée des vues par défaut quand archivée). */
    @Transactional
    public IssueResponse setArchived(String workspaceSlug, Long projectId, Long issueId, boolean archived, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);
        Issue issue = resolveIssue(issueId, project.getId());
        issue.setArchivedAt(archived ? java.time.LocalDateTime.now() : null);
        // Une issue archivée ne reste pas épinglée.
        if (archived) issue.setPinned(false);
        issue = issueRepository.save(issue);
        IssueResponse updated = toResponse(issue);
        publishIssueEvent("updated", project.getId(), issueId, updated);
        publishWebhook(project, WebhookEventType.ISSUE_UPDATED, userId, Map.of("issue", updated), issueId);
        return updated;
    }

    /** Épingle / dépingle une issue (remontée en tête de board/liste). */
    @Transactional
    public IssueResponse setPinned(String workspaceSlug, Long projectId, Long issueId, boolean pinned, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);
        Issue issue = resolveIssue(issueId, project.getId());
        issue.setPinned(pinned);
        issue = issueRepository.save(issue);
        IssueResponse updated = toResponse(issue);
        publishIssueEvent("updated", project.getId(), issueId, updated);
        return updated;
    }

    /**
     * Événement pour les webhooks sortants du workspace (OSS-6.2). Leurs envois sont écrits avant le commit de
     * cette transaction, puis envoyés hors transaction ; {@code issueId} donne le lien vers l'issue.
     */
    private void publishWebhook(Project project, WebhookEventType type, Long actorId, Object data, Long issueId) {
        String path = issueId == null ? null
            : "/" + project.getWorkspace().getSlug() + "/projects/" + project.getId() + "/issues/" + issueId;
        events.publishEvent(new WorkspaceWebhookEvent(project.getWorkspace().getId(), type, actorId, data, path));
    }

    /** Référence courte d'une issue (événement sur une issue supprimée, ou dont le détail est ailleurs). */
    private static Map<String, Object> issueRef(Project project, Issue issue) {
        Map<String, Object> ref = new LinkedHashMap<>();
        ref.put("id", issue.getId());
        ref.put("identifier", project.getIdentifier() + "-" + issue.getSequenceNumber());
        ref.put("title", issue.getTitle());
        ref.put("projectId", project.getId());
        return ref;
    }

    /** La requête ne fait que déplacer l'issue dans sa colonne (glisser-déposer). */
    static boolean isPositionOnly(UpdateIssueRequest r) {
        return r.getPosition() != null && r.getTitle() == null && r.getDescription() == null
            && r.getPriority() == null && r.getStatusId() == null && r.getTypeId() == null
            && r.getAssigneeId() == null && r.getParentId() == null && r.getStartDate() == null
            && r.getDueDate() == null && r.getStoryPoints() == null && r.getLabelIds() == null
            && !Boolean.TRUE.equals(r.getUnassign()) && !Boolean.TRUE.equals(r.getClearDueDate());
    }

    /** Diffuse un événement issue en temps réel sur le topic projet (best-effort). */
    private void publishIssueEvent(String action, Long projectId, Long issueId, IssueResponse issue) {
        try {
            messagingTemplate.convertAndSend(
                "/topic/projects." + projectId,
                IssueRealtimeEvent.builder()
                    .action(action)
                    .projectId(projectId)
                    .issueId(issueId)
                    .issue(issue)
                    .build()
            );
        } catch (Exception ex) {
            log.warn("Publication temps réel issue échouée (projet {}): {}", projectId, ex.getMessage());
        }
    }

    // =========================================================================
    // Statuts
    // =========================================================================

    @Transactional
    public List<IssueStatusResponse> listStatuses(String workspaceSlug, Long projectId, Long userId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        List<IssueStatus> statuses = issueStatusRepository.findByProjectIdOrderByPosition(project.getId());
        if (statuses.isEmpty()) {
            log.info("Aucun statut trouvé pour le projet {} — initialisation par défaut", projectId);
            seedDefaultStatusesAndTypes(project);
            statuses = issueStatusRepository.findByProjectIdOrderByPosition(project.getId());
        }
        return statuses.stream().map(this::toStatusResponse).toList();
    }

    @Transactional
    public IssueStatusResponse createStatus(String workspaceSlug, Long projectId,
                                            CreateIssueStatusRequest request, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);

        if (issueStatusRepository.existsByProjectIdAndName(project.getId(), request.getName())) {
            throw new BusinessException("A status '" + request.getName() + "' already exists in this project");
        }

        IssueStatusCategory category = IssueStatusCategory.valueOf(request.getCategory().toUpperCase());
        short position = request.getPosition() != null ? request.getPosition()
            : (short) issueStatusRepository.findByProjectIdOrderByPosition(project.getId()).size();

        IssueStatus status = buildStatus(project, request.getName(), request.getColor(), category, position, false);
        return toStatusResponse(issueStatusRepository.save(status));
    }

    @Transactional
    public IssueStatusResponse updateStatus(String workspaceSlug, Long projectId, Long statusId,
                                            UpdateIssueStatusRequest request, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);

        IssueStatus status = issueStatusRepository.findById(statusId)
            .filter(s -> s.getProject().getId().equals(project.getId()))
            .orElseThrow(() -> new ResourceNotFoundException("Status not found"));

        if (request.getName() != null) status.setName(request.getName());
        if (request.getColor() != null) status.setColor(request.getColor());
        if (request.getPosition() != null) status.setPosition(request.getPosition());
        if (request.getIsDefault() != null && Boolean.TRUE.equals(request.getIsDefault())) {
            // Retire l'ancien default
            issueStatusRepository.findByProjectIdAndIsDefaultTrue(project.getId())
                .ifPresent(prev -> { prev.setDefault(false); issueStatusRepository.save(prev); });
            status.setDefault(true);
        }
        return toStatusResponse(issueStatusRepository.save(status));
    }

    @Transactional
    public void deleteStatus(String workspaceSlug, Long projectId, Long statusId, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);
        IssueStatus status = issueStatusRepository.findById(statusId)
            .filter(s -> s.getProject().getId().equals(project.getId()))
            .orElseThrow(() -> new ResourceNotFoundException("Status not found"));
        if (status.isDefault()) {
            throw new BusinessException("The default status can't be deleted");
        }
        issueStatusRepository.delete(status);
    }

    /**
     * Réordonne les statuts d'un projet en une seule transaction.
     * Typiquement déclenché par un drag & drop de colonne kanban.
     */
    @Transactional
    public List<IssueStatusResponse> reorderStatuses(String workspaceSlug, Long projectId,
                                                      ReorderStatusesRequest request, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);

        for (ReorderStatusesRequest.StatusPosition sp : request.getStatuses()) {
            IssueStatus status = issueStatusRepository.findById(sp.getId())
                .filter(s -> s.getProject().getId().equals(project.getId()))
                .orElseThrow(() -> new ResourceNotFoundException("Status not found: " + sp.getId()));
            status.setPosition(sp.getPosition());
            issueStatusRepository.save(status);
        }

        return issueStatusRepository.findByProjectIdOrderByPosition(project.getId()).stream()
            .map(this::toStatusResponse)
            .toList();
    }

    // =========================================================================
    // Types
    // =========================================================================

    @Transactional(readOnly = true)
    public List<IssueTypeResponse> listTypes(String workspaceSlug, Long projectId, Long userId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanView(project, userId); // projet privé : membres invités + OWNER/ADMIN
        return issueTypeRepository.findByProjectIdOrderByName(project.getId()).stream()
            .map(this::toTypeResponse)
            .toList();
    }

    // =========================================================================
    // Commentaires
    // =========================================================================

    @Transactional(readOnly = true)
    public List<IssueCommentResponse> listComments(String workspaceSlug, Long projectId, Long issueId, Long userId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanView(project, userId); // projet privé : membres invités + OWNER/ADMIN
        resolveIssue(issueId, project.getId());
        return commentRepository.findByIssueIdOrderByCreatedAtAsc(issueId).stream()
            .map(this::toCommentResponse)
            .toList();
    }

    @Transactional
    public IssueCommentResponse addComment(String workspaceSlug, Long projectId, Long issueId,
                                           CreateIssueCommentRequest request, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);
        Issue issue = resolveIssue(issueId, project.getId());
        User author = resolveUser(userId);

        IssueComment comment = IssueComment.builder()
            .issue(issue)
            .author(author)
            .content(request.getContent())
            // Écrit par un agent pour la personne (une mission, l'agent à l'essai, Cortex) : le commentaire le dit, avec le
            // modèle qui le faisait parler (R123 : « Cortex · qwen3:8b »).
            .via(clip(DelegatedAgent.current().orElse(null), ACTIVITY_VIA_MAX))
            .model(agentModel(DelegatedAgent.current().orElse(null)))
            // Un agent l'écrit (le serveur MCP, la session d'une mission, l'agent à l'essai) : un contenu du dehors pour qui
            .build();
        // Un agent l'écrit (le serveur MCP, la session d'une mission, l'agent à l'essai) : un contenu du dehors pour qui lit
        // le fil (ADR-032), sauf pour la mission qui l'a écrit (V142).
        comment.written(DelegatedAgent.writingOrigin(), DelegatedAgent.writingRun().orElse(null));
        comment = commentRepository.save(comment);
        logActivity(issue, author, IssueActivityType.COMMENT_ADDED, null, null);
        IssueCommentResponse created = toCommentResponse(comment);
        publishWebhook(project, WebhookEventType.COMMENT_CREATED, userId,
            Map.of("comment", created, "issue", issueRef(project, issue)), issue.getId());
        notificationService.notifyCommented(issue, author, comment);
        slackService.notifyEvent(project.getWorkspace().getId(), "comment.created",
            "💬 New comment from " + author.getDisplayName() + " on *" + project.getIdentifier() + "-" + issue.getSequenceNumber() + "*");

        // Mentions : @email ou @partie-locale-email, résolues contre les membres du workspace
        List<User> mentioned = resolveMentions(request.getContent(), project.getWorkspace().getId());
        if (!mentioned.isEmpty()) {
            notificationService.notifyMentions(issue, author, mentioned, request.getContent());
        }
        return created;
    }

    /** Motif de mention : @ suivi d'un token email ou de sa partie locale (ex. @pierre.michel ou @a@b.com) */
    private static final Pattern MENTION_PATTERN = Pattern.compile("@([A-Za-z0-9._%+-]+(?:@[A-Za-z0-9.-]+\\.[A-Za-z]{2,})?)");

    /** Résout les @mentions d'un texte contre les membres du workspace (par email complet ou partie locale). */
    private List<User> resolveMentions(String content, Long workspaceId) {
        if (content == null || content.indexOf('@') < 0) return List.of();
        Matcher matcher = MENTION_PATTERN.matcher(content);
        Set<String> tokens = new HashSet<>();
        while (matcher.find()) tokens.add(matcher.group(1).toLowerCase());
        if (tokens.isEmpty()) return List.of();

        List<User> result = new ArrayList<>();
        Set<Long> seen = new HashSet<>();
        for (WorkspaceMember wm : workspaceMemberRepository.findByWorkspaceId(workspaceId)) {
            User u = wm.getUser();
            if (u.getEmail() == null) continue;
            String email = u.getEmail().toLowerCase();
            String local = email.contains("@") ? email.substring(0, email.indexOf('@')) : email;
            if ((tokens.contains(email) || tokens.contains(local)) && seen.add(u.getId())) {
                result.add(u);
            }
        }
        return result;
    }

    @Transactional
    public IssueCommentResponse updateComment(String workspaceSlug, Long projectId, Long issueId,
                                              Long commentId, CreateIssueCommentRequest request, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);
        resolveIssue(issueId, project.getId());

        IssueComment comment = commentRepository.findById(commentId)
            .filter(c -> c.getIssue().getId().equals(issueId))
            .orElseThrow(() -> new ResourceNotFoundException("Comment not found"));

        if (!comment.getAuthor().getId().equals(userId)) {
            throw new BusinessException("You can only edit your own comments");
        }
        // Un agent qui en change le texte le marque, pour de bon (ADR-032) ; le run ne reste que si sa mission seule
        // l'écrit (V142).
        if (!java.util.Objects.equals(comment.getContent(), request.getContent())) {
            comment.written(DelegatedAgent.writingOrigin(), DelegatedAgent.writingRun().orElse(null));
        }
        comment.setContent(request.getContent());
        comment.setEdited(true);
        return toCommentResponse(commentRepository.save(comment));
    }

    @Transactional
    public void deleteComment(String workspaceSlug, Long projectId, Long issueId, Long commentId, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);
        Issue issue = resolveIssue(issueId, project.getId());

        IssueComment comment = commentRepository.findById(commentId)
            .filter(c -> c.getIssue().getId().equals(issueId))
            .orElseThrow(() -> new ResourceNotFoundException("Comment not found"));
        if (!comment.getAuthor().getId().equals(userId)) {
            throw new BusinessException("You can only delete your own comments");
        }
        commentRepository.delete(comment);
        logActivity(issue, resolveUser(userId), IssueActivityType.COMMENT_DELETED, null, null);
    }

    // =========================================================================
    // Activité
    // =========================================================================

    @Transactional(readOnly = true)
    public List<IssueActivityResponse> listActivity(String workspaceSlug, Long projectId, Long issueId, Long userId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanView(project, userId); // projet privé : membres invités + OWNER/ADMIN
        resolveIssue(issueId, project.getId());
        List<IssueActivity> activities = activityRepository.findByIssueIdOrderByCreatedAtAsc(issueId);
        return activities.stream().map(this::toActivityResponse).toList();
    }

    // =========================================================================
    // Relations
    // =========================================================================

    @Transactional(readOnly = true)
    public List<IssueRelationResponse> listRelations(String workspaceSlug, Long projectId, Long issueId, Long userId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanView(project, userId); // projet privé : membres invités + OWNER/ADMIN
        Issue issue = resolveIssue(issueId, project.getId());
        return relationRepository.findByIssueId(issue.getId()).stream()
            .map(r -> toRelationResponse(r, issue.getId()))
            .toList();
    }

    /**
     * Les issues qui bloquent celle-ci, quel que soit le sens où la relation a été posée : « A bloque B » se lit depuis B
     * comme « B est bloquée par A ». Sert à Cortex pour dire pourquoi une issue est bloquée (R52, séance n°8).
     */
    @Transactional(readOnly = true)
    public List<IssueSummaryResponse> listBlockers(String workspaceSlug, Long projectId, Long issueId, Long userId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanView(project, userId);
        Issue issue = resolveIssue(issueId, project.getId());
        // Une fois chacune : « A bloquée par B » et « B bloque A » peuvent avoir été posées toutes les deux.
        Map<Long, IssueSummaryResponse> blockers = new LinkedHashMap<>();
        relationRepository.findByIssueId(issue.getId()).stream()
            .filter(r -> blocks(r, issue.getId()))
            .map(r -> r.getSource().getId().equals(issue.getId()) ? r.getTarget() : r.getSource())
            .forEach(other -> blockers.putIfAbsent(other.getId(), toIssueSummary(other)));
        return List.copyOf(blockers.values());
    }

    /** Vrai si la relation fait de l'autre issue un bloqueur de {@code issueId}. */
    private static boolean blocks(IssueRelation r, Long issueId) {
        boolean isSource = r.getSource().getId().equals(issueId);
        return isSource ? r.getRelationType() == IssueRelationType.BLOCKED_BY : r.getRelationType() == IssueRelationType.BLOCKS;
    }

    /**
     * Les liens entre les issues du projet, en une lecture (la vue du workflow, R166) : ses relations, et ses sous-issues
     * avec leur parent, que la liste des issues ne porte pas. Gardée comme cette liste : le projet de l'espace, un membre de
     * l'espace, un projet qu'il voit.
     */
    @Transactional(readOnly = true)
    public ProjectIssueRelationsResponse listProjectRelations(String workspaceSlug, Long projectId, Long userId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanView(project, userId); // projet privé : membres invités + OWNER/ADMIN
        List<ProjectIssueRelationsResponse.Relation> relations = relationRepository.findByProjectId(project.getId()).stream()
            .map(this::toProjectRelation)
            .toList();
        List<ProjectIssueRelationsResponse.SubIssue> subIssues = issueRepository.findSubIssues(project.getId()).stream()
            .map(child -> new ProjectIssueRelationsResponse.SubIssue(toIssueSummary(child.getParent()), toIssueSummary(child)))
            .toList();
        return new ProjectIssueRelationsResponse(relations, subIssues);
    }

    /**
     * Pose un lien entre deux issues du projet. Il entre à l'activité des deux, chacune le disant de son côté (« bloque
     * WEB-12 », « bloquée par WEB-11 »), et le topic du projet l'annonce après le commit, comme les autres changements.
     */
    @Transactional
    public IssueRelationResponse addRelation(String workspaceSlug, Long projectId, Long issueId,
                                              CreateIssueRelationRequest request, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);
        Issue source = resolveIssue(issueId, project.getId());
        Issue target = resolveIssue(request.getTargetIssueId(), project.getId());

        IssueRelationType type;
        try {
            type = IssueRelationType.valueOf(request.getRelationType());
        } catch (IllegalArgumentException e) {
            throw new BusinessException("Invalid relation type: " + request.getRelationType());
        }

        if (relationRepository.existsBySourceIdAndTargetIdAndRelationType(source.getId(), target.getId(), type)) {
            throw new BusinessException("This relation already exists");
        }

        User actor = resolveUser(userId);
        IssueRelation relation = IssueRelation.builder()
            .source(source)
            .target(target)
            .relationType(type)
            .createdBy(actor)
            .build();
        relation = relationRepository.save(relation);
        logActivity(source, actor, IssueActivityType.RELATION_ADDED, null, sourceView(type) + " " + keyOf(target));
        logActivity(target, actor, IssueActivityType.RELATION_ADDED, null, targetView(type) + " " + keyOf(source));
        announceRelation(RELATION_ADDED_EVENT, project.getId(), source.getId(), toProjectRelation(relation));
        return toRelationResponse(relation, source.getId());
    }

    /**
     * Retire un lien. L'issue du chemin doit être de ce projet, et le lien la toucher : un lien d'un autre projet, ou d'un
     * autre espace, ne se retire pas d'ici. Le retrait entre à l'activité des deux issues, et le topic du projet l'annonce.
     */
    @Transactional
    public void deleteRelation(String workspaceSlug, Long projectId, Long issueId, Long relationId, Long userId) {
        Project project = resolveWritableProject(workspaceSlug, projectId, userId);
        Issue issue = resolveIssue(issueId, project.getId());
        IssueRelation relation = relationRepository.findWithEndsById(relationId)
            .filter(r -> r.getSource().getId().equals(issue.getId()) || r.getTarget().getId().equals(issue.getId()))
            .orElseThrow(() -> new ResourceNotFoundException("Relation not found"));
        ProjectIssueRelationsResponse.Relation removed = toProjectRelation(relation);
        User actor = resolveUser(userId);
        relationRepository.delete(relation);
        IssueRelationType type = relation.getRelationType();
        logActivity(relation.getSource(), actor, IssueActivityType.RELATION_REMOVED,
            sourceView(type) + " " + keyOf(relation.getTarget()), null);
        logActivity(relation.getTarget(), actor, IssueActivityType.RELATION_REMOVED,
            targetView(type) + " " + keyOf(relation.getSource()), null);
        announceRelation(RELATION_REMOVED_EVENT, project.getId(), issue.getId(), removed);
    }

    /** Les événements temps réel d'un lien posé ou retiré, sur le topic du projet. */
    static final String RELATION_ADDED_EVENT = "relation.added";
    static final String RELATION_REMOVED_EVENT = "relation.removed";

    /** Le lien vu de sa source, tel que l'activité le garde : {@code BLOCKS}, {@code BLOCKED_BY}, {@code DUPLICATE_OF}... */
    static String sourceView(IssueRelationType type) {
        return type == IssueRelationType.DUPLICATE ? "DUPLICATE_OF" : type.name();
    }

    /** Le lien vu de sa cible : « A bloque B » se lit depuis B « bloquée par A », « A doublon de B » : « B doublée par A ». */
    static String targetView(IssueRelationType type) {
        return switch (type) {
            case BLOCKS -> IssueRelationType.BLOCKED_BY.name();
            case BLOCKED_BY -> IssueRelationType.BLOCKS.name();
            case DUPLICATE -> "DUPLICATED_BY";
            case RELATES_TO -> IssueRelationType.RELATES_TO.name();
        };
    }

    /** La clé d'une issue, « WEB-12 ». */
    private static String keyOf(Issue issue) {
        return issue.getProject().getIdentifier() + "-" + issue.getSequenceNumber();
    }

    /** Annonce un lien posé ou retiré sur le topic du projet, après le commit : la relecture trouve ce qui vient d'être écrit. */
    private void announceRelation(String action, Long projectId, Long issueId, ProjectIssueRelationsResponse.Relation relation) {
        afterCommit(() -> {
            try {
                messagingTemplate.convertAndSend("/topic/projects." + projectId, IssueRealtimeEvent.builder()
                    .action(action)
                    .projectId(projectId)
                    .issueId(issueId)
                    .relation(relation)
                    .build());
            } catch (Exception ex) {
                log.warn("Publication temps réel d'un lien échouée (projet {}): {}", projectId, ex.getMessage());
            }
        });
    }

    // =========================================================================
    // Helpers privés
    // =========================================================================

    private Project resolveProject(String workspaceSlug, Long projectId) {
        return workspaceRepository.findBySlug(workspaceSlug)
            .flatMap(ws -> projectRepository.findByIdAndWorkspaceId(projectId, ws.getId()))
            .orElseThrow(() -> new ResourceNotFoundException("Project not found"));
    }

    private Issue resolveIssue(Long issueId, Long projectId) {
        return issueRepository.findById(issueId)
            .filter(i -> i.getProject().getId().equals(projectId))
            .orElseThrow(() -> new ResourceNotFoundException("Issue not found"));
    }

    private User resolveUser(Long userId) {
        return userRepository.findById(userId)
            .orElseThrow(() -> new ResourceNotFoundException("User not found"));
    }

    private void assertWorkspaceMember(Long workspaceId, Long userId) {
        if (!workspaceMemberRepository.existsByWorkspaceIdAndUserId(workspaceId, userId)) {
            throw new BusinessException("Access denied");
        }
    }

    /**
     * Prologue commun à toutes les opérations d'<b>écriture</b> d'issue : résout le projet, vérifie
     * l'appartenance workspace, puis le <b>droit d'écriture</b> ({@code VIEWER} = lecture seule ; projet
     * privé invisible → 404). Source unique de la garde d'écriture (TF-RBAC-WRITE).
     */
    private Project resolveWritableProject(String workspaceSlug, Long projectId, Long userId) {
        Project project = resolveProject(workspaceSlug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanWrite(project, userId);
        return project;
    }

    /** Idem {@link #resolveChecklistScope} + <b>droit d'écriture</b> (VIEWER exclu ; privé invisible → 404) ; rend l'issue. */
    private Issue assertWritableChecklistScope(String slug, Long projectId, Long issueId, Long userId) {
        Project project = resolveProject(slug, projectId);
        assertWorkspaceMember(project.getWorkspace().getId(), userId);
        visibilityGuard.assertCanWrite(project, userId);
        return resolveIssue(issueId, project.getId());
    }

    @Transactional
    protected int incrementAndGetSequence(Long projectId) {
        IssueSequenceCounter counter = sequenceCounterRepository.findByProjectIdForUpdate(projectId)
            .orElseThrow(() -> new BusinessException("This project's sequence counter is missing"));
        int next = counter.getLastNumber() + 1;
        counter.setLastNumber(next);
        sequenceCounterRepository.save(counter);
        return next;
    }

    /**
     * Une issue déléguée sans assigné (décision J4 de l'atelier design) : la personne qui délègue en devient l'assignée,
     * acceptée d'office comme une auto-assignation, et l'historique le garde. Une issue déjà assignée garde son assigné.
     */
    @Transactional
    public void assignDelegatorIfUnassigned(Issue issue, User delegator) {
        if (issue.getAssignee() != null || delegator == null) return;
        issue.setAssignee(delegator);
        issue.setAssignedBy(delegator);
        issue.setAssignmentStatus(AssignmentStatus.ACCEPTED);
        logActivity(issue, delegator, IssueActivityType.ASSIGNEE_CHANGED, null, delegator.getEmail());
        issueRepository.save(issue);
    }

    /**
     * Garde une action sur l'issue. Faite par l'agent d'une mission, au nom de la personne qui l'a déléguée (session
     * déléguée, ADR-013), elle garde aussi le nom de l'agent : l'activité dit qui a fait quoi.
     */
    private void logActivity(Issue issue, User actor, IssueActivityType action, String oldValue, String newValue) {
        logActivity(issue, actor, action, oldValue, newValue, DelegatedAgent.current().orElse(null));
    }

    /**
     * Garde une action sur l'issue, avec l'agent par qui elle est passée ({@code via}, null quand la personne a agi
     * seule) : Cortex pour une issue créée depuis sa carte, l'agent d'une mission pour ce qu'il fait au nom de la personne
     * qui l'a déléguée (la pull request qu'il ouvre). Les valeurs sont coupées à la taille de leur colonne.
     */
    @Transactional
    public void logActivity(Issue issue, User actor, IssueActivityType action, String oldValue, String newValue, String via) {
        IssueActivity activity = IssueActivity.builder()
            .issue(issue)
            .actor(actor)
            .action(action)
            .oldValue(clip(oldValue, ACTIVITY_VALUE_MAX))
            .newValue(clip(newValue, ACTIVITY_VALUE_MAX))
            .via(clip(via, ACTIVITY_VIA_MAX))
            .model(agentModel(via))
            .build();
        activityRepository.save(activity);
        announceActivity(issue);
    }

    /**
     * L'activité de l'issue a bougé : la fiche ouverte de l'issue se relit ({@code activity} sur le topic du projet). Le
     * commentaire qu'un agent laisse pendant sa mission n'apparaissait qu'en rouvrant l'issue (rejeu de la 1.8.0,
     * 02/11/2026). Publié après le commit, pour que la relecture trouve ce qui vient d'être écrit ; hors transaction,
     * tout de suite.
     */
    private void announceActivity(Issue issue) {
        if (issue.getId() == null || issue.getProject() == null || issue.getProject().getId() == null) return;
        Long projectId = issue.getProject().getId();
        Long issueId = issue.getId();
        afterCommit(() -> publishIssueEvent(ACTIVITY_EVENT, projectId, issueId, null));
    }

    /** Après le commit de la transaction en cours ; hors transaction, tout de suite. */
    private static void afterCommit(Runnable task) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    task.run();
                }
            });
        } else {
            task.run();
        }
    }

    /** L'événement temps réel d'une activité de l'issue : sans l'issue, que la fiche ouverte relit. */
    static final String ACTIVITY_EVENT = "activity";

    /** Tailles des colonnes {@code old_value}/{@code new_value} et {@code via} d'{@code issue_activity}. */
    private static final int ACTIVITY_VALUE_MAX = 500;
    private static final int ACTIVITY_VIA_MAX = 60;
    /** La taille de {@code issue_comments.model} et de {@code issue_activity.model} (V119). */
    private static final int MODEL_MAX = 128;

    /**
     * Le modèle d'un agent qui agit pour la personne (Cortex dans la conversation : celui qui a répondu, R123), gardé avec
     * ce qu'il écrit ; null quand la personne agit seule ({@code via} nul), ou quand l'agent ne dit pas son modèle.
     */
    private static String agentModel(String via) {
        return via == null ? null : clip(DelegatedAgent.model().orElse(null), MODEL_MAX);
    }

    private static String clip(String value, int max) {
        return value == null || value.length() <= max ? value : value.substring(0, max);
    }

    // =========================================================================
    // Mapping vers DTO
    // =========================================================================

    public IssueResponse toResponse(Issue issue) {
        return IssueResponse.builder()
            .id(issue.getId())
            .sequenceNumber(issue.getSequenceNumber())
            .identifier(issue.getProject().getIdentifier() + "-" + issue.getSequenceNumber())
            .projectId(issue.getProject().getId())
            .projectName(issue.getProject().getName())
            .title(issue.getTitle())
            .description(issue.getDescription())
            .priority(issue.getPriority())
            .status(toStatusResponse(issue.getStatus()))
            .type(issue.getType() != null ? toTypeResponse(issue.getType()) : null)
            .assignee(issue.getAssignee() != null ? toUserSummary(issue.getAssignee()) : null)
            .reporter(toUserSummary(issue.getReporter()))
            .assignmentStatus(issue.getAssignmentStatus() != null ? issue.getAssignmentStatus().name() : null)
            .parent(issue.getParent() != null ? toIssueSummary(issue.getParent()) : null)
            .childCount(issue.getChildren().size())
            .startDate(issue.getStartDate())
            .dueDate(issue.getDueDate())
            .completedAt(issue.getCompletedAt())
            .position(issue.getPosition())
            .storyPoints(issue.getStoryPoints())
            .labels(issue.getLabels().stream()
                .map(l -> ProjectLabelResponse.builder()
                    .id(l.getId())
                    .name(l.getName())
                    .color(l.getColor())
                    .build())
                .toList())
            .commentCount(issue.getComments().size())
            .archived(issue.getArchivedAt() != null)
            .pinned(Boolean.TRUE.equals(issue.getPinned()))
            .createdAt(issue.getCreatedAt())
            .updatedAt(issue.getUpdatedAt())
            .origin(issue.textOriginFor(DelegatedAgent.writingRun().orElse(null)))
            .imported(issue.getImportedFrom() != null)
            .projectOrigin(issue.getProject().getOrigin())
            .build();
    }

    private IssueSummaryResponse toIssueSummary(Issue issue) {
        return IssueSummaryResponse.builder()
            .id(issue.getId())
            .sequenceNumber(issue.getSequenceNumber())
            .identifier(issue.getProject().getIdentifier() + "-" + issue.getSequenceNumber())
            .title(issue.getTitle())
            .status(toStatusResponse(issue.getStatus()))
            .origin(issue.textOriginFor(DelegatedAgent.writingRun().orElse(null)))
            .imported(issue.getImportedFrom() != null)
            .build();
    }

    public IssueStatusResponse toStatusResponse(IssueStatus s) {
        return IssueStatusResponse.builder()
            .id(s.getId())
            .name(s.getName())
            .color(s.getColor())
            .category(s.getCategory())
            .position(s.getPosition())
            .isDefault(s.isDefault())
            .build();
    }

    public IssueTypeResponse toTypeResponse(IssueType t) {
        return IssueTypeResponse.builder()
            .id(t.getId())
            .name(t.getName())
            .color(t.getColor())
            .icon(t.getIcon())
            .isDefault(t.isDefault())
            .build();
    }

    private IssueCommentResponse toCommentResponse(IssueComment c) {
        return IssueCommentResponse.builder()
            .id(c.getId())
            .author(toUserSummary(c.getAuthor()))
            .content(c.getContent())
            .via(c.getVia())
            .model(c.getModel())
            .isEdited(c.isEdited())
            .createdAt(c.getCreatedAt())
            .updatedAt(c.getUpdatedAt())
            .origin(c.originFor(DelegatedAgent.writingRun().orElse(null)))
            .build();
    }

    private IssueActivityResponse toActivityResponse(IssueActivity a) {
        return IssueActivityResponse.builder()
            .id(a.getId())
            .actor(a.getActor() != null ? toUserSummary(a.getActor()) : null)
            .action(a.getAction())
            .oldValue(a.getOldValue())
            .newValue(a.getNewValue())
            .via(a.getVia())
            .model(a.getModel())
            .createdAt(a.getCreatedAt())
            .build();
    }

    private IssueRelationResponse toRelationResponse(IssueRelation r, Long perspectiveIssueId) {
        // "issue" = l'issue du point de vue de l'appelant, "relatedIssue" = l'autre
        boolean isSource = r.getSource().getId().equals(perspectiveIssueId);
        Issue self    = isSource ? r.getSource() : r.getTarget();
        Issue related = isSource ? r.getTarget() : r.getSource();
        return IssueRelationResponse.builder()
            .id(r.getId())
            .relationType(r.getRelationType())
            .issue(toIssueSummary(self))
            .relatedIssue(toIssueSummary(related))
            .fromTarget(!isSource)
            .createdBy(toUserSummary(r.getCreatedBy()))
            .createdAt(r.getCreatedAt())
            .build();
    }

    /** Une relation telle qu'elle a été posée, de la source vers la cible, pour la lecture des liens du projet. */
    private ProjectIssueRelationsResponse.Relation toProjectRelation(IssueRelation r) {
        return new ProjectIssueRelationsResponse.Relation(r.getId(), r.getRelationType(), toIssueSummary(r.getSource()),
            toIssueSummary(r.getTarget()), toUserSummary(r.getCreatedBy()), r.getCreatedAt());
    }

    public UserSummaryResponse toUserSummaryPublic(User u) {
        return toUserSummary(u);
    }

    private UserSummaryResponse toUserSummary(User u) {
        return UserSummaryResponse.builder()
            .id(u.getId())
            .email(u.getEmail())
            .displayName(u.getDisplayName())
            .avatarUrl(u.getAvatarUrl())
            .build();
    }
}
