package com.taskforce.tf_api.core.dto.response;

import java.time.LocalDateTime;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.taskforce.tf_api.core.model.TextOrigin;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class IssueCommentResponse {
    private Long id;
    private UserSummaryResponse author;
    private String content;
    /** L'agent qui l'a écrit au nom de l'auteur (« qwen3:8b », « Claude Code », « Cortex ») ; null quand l'auteur l'a écrit. */
    private String via;
    /** Le modèle qui faisait parler l'agent de {@code via} (« qwen3:8b » pour Cortex, R123) ; null sinon. */
    private String model;
    private boolean isEdited;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;

    /**
     * Le niveau du commentaire (V142), lu pour le run de la session qui le lit : pour ce que le serveur rend à un
     * agent, jamais envoyé au client, jamais reçu de lui.
     */
    @JsonIgnore
    private TextOrigin origin;
}
