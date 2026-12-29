package com.taskforce.tf_api.core.dto.response;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.taskforce.tf_api.core.model.IssueChecklistItem;
import com.taskforce.tf_api.core.model.TextOrigin;
import com.taskforce.tf_api.core.security.DelegatedAgent;

import lombok.Builder;
import lombok.Data;

@Data
@Builder
public class ChecklistItemResponse {

    private Long id;
    private String content;
    private boolean done;
    private int position;

    /**
     * La mission dont l'agent a coché la ligne (V143), tant qu'elle reste cochée : une déclaration de l'agent, qu'une
     * personne n'a pas vérifiée. Nulle pour ce qu'une personne a coché, et pour une ligne d'avant V143.
     */
    private Long checkedByRunId;

    /**
     * Un agent a coché la ligne (V144), tant qu'elle reste cochée : celui d'une mission, ou un agent hors d'une mission, par
     * le serveur MCP. Ce qu'il déclare, qu'une personne n'a pas vérifié.
     */
    private boolean checkedByAgent;

    /** Une personne a décoché la ligne (V143) : seule une personne la recoche. */
    private boolean uncheckedByPerson;

    /**
     * Le niveau de la ligne (V142), lu pour le run de la session qui le lit : pour ce que le serveur rend à un
     * agent, jamais envoyé au client, jamais reçu de lui.
     */
    @JsonIgnore
    private TextOrigin origin;

    /**
     * La case de la ligne, telle qu'un modèle la lit : cochée par une personne, cochée par un agent (ce qu'il déclare,
     * V143 et V144), ou vide.
     */
    public String box() {
        if (!done) return "[ ]";
        return checkedByAgent || checkedByRunId != null ? "[x, checked by an agent]" : "[x]";
    }

    public static ChecklistItemResponse from(IssueChecklistItem item) {
        return ChecklistItemResponse.builder()
            .id(item.getId())
            .content(item.getContent())
            .done(item.isDone())
            .position(item.getPosition())
            .checkedByRunId(item.getCheckedByRunId())
            .checkedByAgent(item.isCheckedByAgent() || item.getCheckedByRunId() != null)
            .uncheckedByPerson(item.isUncheckedByPerson())
            .origin(item.originFor(DelegatedAgent.writingRun().orElse(null)))
            .build();
    }
}
