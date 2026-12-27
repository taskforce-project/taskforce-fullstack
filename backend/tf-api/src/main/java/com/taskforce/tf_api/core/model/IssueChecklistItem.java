package com.taskforce.tf_api.core.model;

import java.time.LocalDateTime;

import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import lombok.AccessLevel;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * Item de checklist d'une issue (PROD-2.3). Scopé par issue, ordonné par {@code position}.
 */
@Entity
@Table(
    name = "issue_checklist_items",
    indexes = @Index(name = "idx_issue_checklist_items_issue_id", columnList = "issue_id")
)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class IssueChecklistItem {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "issue_id", nullable = false)
    private Long issueId;

    @Column(nullable = false, length = 500)
    private String content;

    @Column(name = "is_done", nullable = false)
    private boolean done;

    @Column(nullable = false)
    private int position;

    /**
     * D'où vient cette ligne (V142) : un agent l'a écrite par TaskForce, ou un modèle l'a rédigée et une personne l'a
     * approuvée (le découpage d'une spec, au niveau de son brouillon). Comme le texte d'une tâche, c'est un contenu du
     * dehors pour qui la lit (ADR-032), et le niveau ne descend jamais. Seul le serveur le pose, par {@link #written}.
     */
    @Enumerated(EnumType.STRING)
    @Column(name = "origin", nullable = false, length = 10)
    @Builder.Default
    @Setter(AccessLevel.NONE)
    private TextOrigin origin = TextOrigin.PEOPLE;

    /** La mission qui a seule écrit la ligne marquée, ou null (V142, comme pour le texte d'une issue). */
    @Column(name = "written_by_run_id")
    @Setter(AccessLevel.NONE)
    private Long writtenByRunId;

    /** D'où vient cette ligne pour la mission {@code run} : la sienne quand elle seule l'a écrite. */
    public TextOrigin originFor(Long run) {
        return run != null && run.equals(writtenByRunId) ? TextOrigin.PEOPLE : origin;
    }

    /**
     * Son texte vient d'être écrit, au niveau {@code level}, par la mission {@code writer} (nulle pour une personne ou un
     * agent hors d'une mission) : comme le texte d'une issue ({@link Issue#textWritten}).
     */
    public void written(TextOrigin level, Long writer) {
        writtenByRunId = TextOrigin.runAfter(origin, writtenByRunId, level == TextOrigin.TEXT ? writer : null);
        origin = origin.worst(level);
    }

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;
}
