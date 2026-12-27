package com.taskforce.tf_api.core.model;

import java.time.LocalDateTime;

import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import lombok.AccessLevel;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

@Entity
@Table(
    name = "issue_comments",
    indexes = {
        @Index(name = "idx_issue_comments_issue_id", columnList = "issue_id")
    }
)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class IssueComment {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "issue_id", nullable = false)
    private Issue issue;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "author_id", nullable = false)
    private User author;

    @Column(columnDefinition = "TEXT", nullable = false)
    private String content;

    /** L'agent qui l'a écrit au nom de l'auteur (V116) : un modèle, l'agent d'une mission, Cortex ; null sinon. */
    @Column(length = 60)
    private String via;

    /** Le modèle qui faisait parler l'agent de {@code via} quand il l'a écrit (« qwen3:8b » pour Cortex, V119) ; null sinon. */
    @Column(length = 128)
    private String model;

    /**
     * Un agent l'a écrit par TaskForce : par le serveur MCP, ou par la session déléguée d'une mission (V140). Une mission lit
     * le fil de sa tâche avec elle, et Cortex celui d'une issue qu'il lit : comme le texte d'une tâche qu'un agent a écrit,
     * c'est un contenu du dehors (ADR-032). La marque reste quand son auteur le change ensuite. Ne se lit que par
     * {@link #origin()}.
     */
    @Column(name = "written_by_agent", nullable = false)
    @Builder.Default
    @Getter(AccessLevel.NONE)
    @Setter(AccessLevel.NONE)
    private boolean writtenByAgent = false;

    /** La mission qui a seule écrit ce commentaire marqué, ou null (V142, comme pour le texte d'une issue). */
    @Column(name = "written_by_run_id")
    @Setter(AccessLevel.NONE)
    private Long writtenByRunId;

    /** D'où vient ce commentaire : {@link TextOrigin#TEXT} quand un agent l'a écrit, sinon des personnes. */
    public TextOrigin origin() {
        return writtenByAgent ? TextOrigin.TEXT : TextOrigin.PEOPLE;
    }

    /** D'où vient ce commentaire pour la mission {@code run} : le sien quand elle seule l'a écrit. */
    public TextOrigin originFor(Long run) {
        return run != null && run.equals(writtenByRunId) ? TextOrigin.PEOPLE : origin();
    }

    /**
     * Son texte vient d'être écrit, au niveau {@code level}, par la mission {@code writer} (nulle pour une personne ou un
     * agent hors d'une mission) : comme le texte d'une issue ({@link Issue#textWritten}). Un commentaire n'a pas d'état
     * léger : un niveau marqué le marque en entier.
     */
    public void written(TextOrigin level, Long writer) {
        writtenByRunId = TextOrigin.runAfter(origin(), writtenByRunId, level == TextOrigin.TEXT ? writer : null);
        if (level.marked()) writtenByAgent = true;
    }

    @Column(name = "is_edited", nullable = false)
    @Builder.Default
    private boolean isEdited = false;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;
}
