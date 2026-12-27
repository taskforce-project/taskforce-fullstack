package com.taskforce.tf_api.core.model;

import com.taskforce.tf_api.shared.audit.AuditableEntity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/** Une conversation Cortex (fil de discussion) d'un utilisateur dans un workspace. */
@Entity
@Table(name = "ai_conversation")
@Getter
@Setter
@NoArgsConstructor
public class AiConversation extends AuditableEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "workspace_id", nullable = false)
    private Long workspaceId;

    @Column(name = "user_id", nullable = false)
    private Long userId;

    @Column(nullable = false, length = 200)
    private String title = "New conversation";

    /** Résumé glissant des échanges anciens (compression de contexte). Null tant qu'aucune compression. */
    @Column(columnDefinition = "TEXT")
    private String summary;

    /** Filigrane : id du dernier message déjà intégré au résumé (les messages d'id supérieur restent verbatim). */
    @Column(name = "summary_upto_id")
    private Long summaryUptoId;

    /**
     * Le niveau de ce que le résumé condense (V142), le pire de ses messages et du résumé d'avant : ce que Cortex écrit
     * pendant qu'il part au modèle le prend. Null pour un résumé d'avant, qui compte comme un contenu du dehors.
     */
    @Enumerated(EnumType.STRING)
    @Column(name = "summary_origin", length = 10)
    private TextOrigin summaryOrigin;

    /**
     * Le projet où elle travaille (R135) : celui du volet ouvert quand elle a commencé, puis celui que la personne choisit.
     * La barre de gauche la range sous lui (R121). Null sans projet.
     */
    @Column(name = "project_id")
    private Long projectId;
}
