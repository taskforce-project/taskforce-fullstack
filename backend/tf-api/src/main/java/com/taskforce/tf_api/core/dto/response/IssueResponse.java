package com.taskforce.tf_api.core.dto.response;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.taskforce.tf_api.core.enums.IssuePriority;
import com.taskforce.tf_api.core.model.TextOrigin;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class IssueResponse {
    private Long id;

    /** ex: 42 */
    private Integer sequenceNumber;

    /** ex: "WEB-42" */
    private String identifier;

    /** Projet d'appartenance (utile pour les vues cross-projets comme My Work) */
    private Long projectId;
    private String projectName;

    private String title;
    private String description;
    private IssuePriority priority;
    private IssueStatusResponse status;
    private IssueTypeResponse type;

    private UserSummaryResponse assignee;
    private UserSummaryResponse reporter;

    /** Acceptation de l'assignation courante : "PENDING" | "ACCEPTED" | null (pas d'assigné / historique). */
    private String assignmentStatus;

    /** null si issue de premier niveau */
    private IssueSummaryResponse parent;
    private int childCount;

    private LocalDate startDate;
    private LocalDate dueDate;
    private LocalDateTime completedAt;

    /** Position dans la colonne kanban */
    private Integer position;

    /** Estimation d'effort (story points), null si non estimé */
    private Integer storyPoints;

    private List<ProjectLabelResponse> labels;

    private int commentCount;

    /** true si l'issue est archivée (masquée des vues par défaut) */
    private boolean archived;
    /** true si l'issue est épinglée en tête */
    private boolean pinned;

    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;

    /**
     * Le niveau de son titre et de sa description (V142), lu pour le run de la session qui le lit : pour ce que le
     * serveur rend à un agent, jamais envoyé au client, jamais reçu de lui.
     */
    @JsonIgnore
    private TextOrigin origin;

    /** Importée d'un outil de l'entreprise (V126) : pour le serveur seul, comme son niveau. */
    @JsonIgnore
    private boolean imported;

    /** Le niveau de son projet (V142), dont elle rend le nom : pour le serveur seul, comme son niveau. */
    @JsonIgnore
    private TextOrigin projectOrigin;
}
