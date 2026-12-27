package com.taskforce.tf_api.core.model;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;

import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.annotations.UpdateTimestamp;
import org.hibernate.type.SqlTypes;

import com.taskforce.tf_api.core.enums.IssuePriority;

import jakarta.persistence.CascadeType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.JoinTable;
import jakarta.persistence.ManyToMany;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.OneToMany;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import lombok.AccessLevel;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * Issue appartenant à un projet.
 * Identifiée par project.identifier + sequence_number (ex: WEB-42).
 */
@Entity
@Table(
    name = "issues",
    indexes = {
        @Index(name = "idx_issues_project_id",  columnList = "project_id"),
        @Index(name = "idx_issues_status_id",   columnList = "status_id"),
        @Index(name = "idx_issues_type_id",     columnList = "type_id"),
        @Index(name = "idx_issues_assignee_id", columnList = "assignee_id"),
        @Index(name = "idx_issues_reporter_id", columnList = "reporter_id"),
        @Index(name = "idx_issues_parent_id",   columnList = "parent_id"),
        @Index(name = "idx_issues_priority",    columnList = "priority"),
        @Index(name = "idx_issues_due_date",    columnList = "due_date"),
        @Index(name = "idx_issues_created_at",  columnList = "created_at")
    },
    uniqueConstraints = {
        @UniqueConstraint(name = "uq_issue_sequence", columnNames = {"project_id", "sequence_number"})
    }
)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class Issue {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "project_id", nullable = false)
    private Project project;

    @Column(name = "sequence_number", nullable = false)
    private Integer sequenceNumber;

    @Column(nullable = false, length = 500)
    private String title;

    @Column(columnDefinition = "TEXT")
    private String description;

    @Enumerated(EnumType.STRING)
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Column(nullable = false)
    @Builder.Default
    private IssuePriority priority = IssuePriority.NONE;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "status_id", nullable = false)
    private IssueStatus status;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "type_id")
    private IssueType type;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "assignee_id")
    private User assignee;

    /** Acceptation de l'assignation courante : PENDING (à valider) | ACCEPTED. Null = pas d'assigné
     *  ou assignation historique (avant la feature) → pas de prompt d'acceptation. */
    @Enumerated(EnumType.STRING)
    @Column(name = "assignment_status", length = 20)
    private AssignmentStatus assignmentStatus;

    /** Auteur de l'assignation courante (pour le prévenir en cas de refus). */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "assignment_assigned_by_id")
    private User assignedBy;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "reporter_id", nullable = false)
    private User reporter;

    /** Issue parente — null si issue de premier niveau */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "parent_id")
    private Issue parent;

    /** Sous-issues directes */
    @OneToMany(mappedBy = "parent", fetch = FetchType.LAZY)
    @Builder.Default
    private List<Issue> children = new ArrayList<>();

    /** Position d'affichage dans la colonne kanban (0-based, croissant) */
    @Column(nullable = false)
    @Builder.Default
    private Integer position = 0;

    @Column(name = "start_date")
    private LocalDate startDate;

    @Column(name = "due_date")
    private LocalDate dueDate;

    /** Estimation d'effort (story points), null si non estimé */
    @Column(name = "story_points")
    private Integer storyPoints;

    /**
     * L'outil de l'entreprise d'où l'import a tiré l'issue (la clé de son connecteur), null pour une issue écrite dans
     * TaskForce. Son texte a été écrit par n'importe qui dans cet outil : Cortex le lit comme un contenu du dehors
     * (séance n°22, R158).
     */
    @Column(name = "imported_from", length = 64)
    private String importedFrom;

    /**
     * Un agent a écrit son texte par TaskForce : par le serveur MCP, ou par la session déléguée d'une mission. Comme celui
     * d'une issue importée, ce texte est un contenu du dehors : ses adresses ne deviennent pas des sources, et sa mission
     * part avec untrusted (ADR-032 ; R159 de #570). La marque reste quand un membre change ensuite la tâche. Ne se lit
     * qu'avec {@link #textFromTitles}, par {@link #writtenOrigin()}.
     */
    @Column(name = "written_by_agent", nullable = false)
    @Builder.Default
    @Getter(AccessLevel.NONE)
    @Setter(AccessLevel.NONE)
    private boolean writtenByAgent = false;

    /**
     * Un modèle a rédigé son texte depuis des titres seuls dont l'un était marqué, et une personne l'a approuvé (la spec
     * d'une issue, V142) : l'état léger ({@link TextOrigin#TITLES}). Ne se lit qu'avec {@link #writtenByAgent}, par
     * {@link #writtenOrigin()}.
     */
    @Column(name = "text_from_titles", nullable = false)
    @Builder.Default
    @Getter(AccessLevel.NONE)
    @Setter(AccessLevel.NONE)
    private boolean textFromTitles = false;

    /**
     * La mission qui a seule écrit le texte marqué, ou null : un texte qu'un agent hors d'une mission, deux missions, ou une
     * personne après elle, ont écrit n'en a pas (V142, {@link TextOrigin#runAfter}). Pour la mission qui l'a écrit, ce
     * texte est le sien, pas un contenu du dehors.
     */
    @Column(name = "text_written_by_run_id")
    @Setter(AccessLevel.NONE)
    private Long textWrittenByRunId;

    /** Renseigné quand le statut passe en catégorie COMPLETED */
    @Column(name = "completed_at")
    private LocalDateTime completedAt;

    /** Renseigné quand l'issue est archivée (masquée des vues par défaut) — null si active */
    @Column(name = "archived_at")
    private LocalDateTime archivedAt;

    /** Épinglée en tête de liste/board */
    @Column(name = "pinned", nullable = false)
    @Builder.Default
    private Boolean pinned = false;

    @ManyToMany(fetch = FetchType.LAZY)
    @JoinTable(
        name = "issue_label_assignments",
        joinColumns        = @JoinColumn(name = "issue_id"),
        inverseJoinColumns = @JoinColumn(name = "label_id")
    )
    // Set (et non List/bag) : le mapping correct pour un many-to-many à PK composite.
    // Un bag force Hibernate à DELETE-all puis réinsérer toute la collection à chaque
    // changement, ce qui violait la PK de issue_label_assignments (500 au changement de
    // label). Un Set émet des INSERT/DELETE ligne à ligne. LinkedHashSet = ordre stable.
    @Builder.Default
    private Set<ProjectLabel> labels = new LinkedHashSet<>();

    @OneToMany(mappedBy = "issue", cascade = CascadeType.ALL, orphanRemoval = true)
    @Builder.Default
    private List<IssueComment> comments = new ArrayList<>();

    /**
     * Ce que les agents et les modèles ont mis dans son texte (V140, V142) : {@link TextOrigin#TEXT} quand un agent l'a
     * écrit, {@link TextOrigin#TITLES} quand un modèle l'a rédigé depuis des titres marqués. Sans l'import, que
     * {@link #getImportedFrom()} dit à part.
     */
    public TextOrigin writtenOrigin() {
        return writtenByAgent ? TextOrigin.TEXT : textFromTitles ? TextOrigin.TITLES : TextOrigin.PEOPLE;
    }

    /** D'où vient son texte, pour qui le lit : un import ({@link TextOrigin#TEXT}), ou ce qu'en dit {@link #writtenOrigin()}. */
    public TextOrigin textOrigin() {
        return importedFrom != null ? TextOrigin.TEXT : writtenOrigin();
    }

    /**
     * D'où vient son texte pour la mission {@code run} : le sien quand elle seule l'a écrit ({@link #textWrittenByRunId}),
     * sinon {@link #textOrigin()}.
     */
    public TextOrigin textOriginFor(Long run) {
        return run != null && run.equals(textWrittenByRunId) && importedFrom == null ? TextOrigin.PEOPLE : textOrigin();
    }

    /**
     * Son titre ou sa description vient de changer, au niveau {@code level}, par la mission {@code writer} (nulle pour une
     * personne ou un agent hors d'une mission). Le niveau ne descend jamais ; le run ne reste que si sa mission seule
     * l'écrit ({@link TextOrigin#runAfter}).
     */
    public void textWritten(TextOrigin level, Long writer) {
        textWrittenByRunId = TextOrigin.runAfter(textOrigin(), textWrittenByRunId, level == TextOrigin.TEXT ? writer : null);
        if (level == TextOrigin.TEXT) writtenByAgent = true;
        else if (level == TextOrigin.TITLES) textFromTitles = true;
    }

    /**
     * Si un agent a écrit l'un de ses commentaires par TaskForce (V140, ADR-032) : sa mission lit le fil avec elle, un
     * contenu du dehors qu'elle a en main dès son début.
     */
    public boolean commentedByAgent() {
        return commentedByAgentBesides(comment -> false);
    }

    /**
     * Comme {@link #commentedByAgent()}, sans les commentaires que {@code own} reconnaît : ceux que l'agent qui lit le fil
     * a écrits lui-même (R159 de #598, M2).
     */
    public boolean commentedByAgentBesides(Predicate<IssueComment> own) {
        return comments.stream().anyMatch(comment -> comment.origin().marked() && !own.test(comment));
    }

    @OneToMany(mappedBy = "issue", cascade = CascadeType.ALL, orphanRemoval = true)
    @Builder.Default
    private List<IssueActivity> activities = new ArrayList<>();

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;
}
