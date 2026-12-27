package com.taskforce.tf_api.core.dto.response;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.taskforce.tf_api.core.model.TextOrigin;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/** Représentation allégée d'une issue (utilisée dans parent, relations) */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class IssueSummaryResponse {
    private Long id;
    private Integer sequenceNumber;
    private String identifier;
    private String title;
    private IssueStatusResponse status;

    /** Le niveau de son texte (V142), lu pour le run de la session, dont elle rend le titre : pour le serveur seul. */
    @JsonIgnore
    private TextOrigin origin;

    /** Importée d'un outil de l'entreprise, ou d'un fichier (V126) : pour le serveur seul, comme son niveau. */
    @JsonIgnore
    private boolean imported;
}
