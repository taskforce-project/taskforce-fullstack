package com.taskforce.tf_api.core.dto.response;

import java.time.LocalDateTime;
import java.util.List;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.taskforce.tf_api.core.enums.ProjectStatus;
import com.taskforce.tf_api.core.model.TextOrigin;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * DTO de réponse pour un projet
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ProjectResponse {

    private Long id;
    private String name;
    private String identifier;
    private String description;
    private ProjectStatus status;
    private boolean isPublic;

    /** Vrai si le projet est dans les favoris de l'utilisateur courant */
    @JsonProperty("isFavorite")
    private boolean isFavorite;

    /** Résumé du workspace */
    private Long workspaceId;
    private String workspaceSlug;

    /** Créateur */
    private Long createdById;
    private String createdByName;

    /** Statistiques (calculées à la volée, 0 en l'absence d'issues — Étape 3) */
    private int memberCount;
    private int totalIssues;
    private int openIssues;

    /** Membres (liste courte, max 5 pour l'affichage avatar group) */
    private List<ProjectMemberResponse> members;

    /** Labels */
    private List<ProjectLabelResponse> labels;

    /** URL de l'icône/logo du projet (image uploadée ou emoji unicode) */
    private String iconUrl;

    /** Couleur d'accent (classe Tailwind, ex: "bg-shape-blue") */
    private String color;

    /** Mode « montée en compétence » (PROD-1.8 Phase 3) */
    private boolean growthMode;

    /** Fournisseur du dépôt de code lié ("github", ...), ou null si aucun (TF-AGENT-DELIVERY) */
    private String repoProvider;

    /** Dépôt de code lié ("owner/name"), ou null si aucun */
    private String repoFullName;

    /** Commande de test que le runner lance après l'agent (S1), ou null */
    private String testCommand;

    private LocalDateTime createdAt;

    /**
     * Le niveau du nom et de la description du projet (V142), pour ce que le serveur rend à un agent : jamais envoyé au
     * client, jamais reçu de lui.
     */
    @JsonIgnore
    private TextOrigin origin;
    private LocalDateTime updatedAt;
}
