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
     * Le niveau de la ligne (V142), lu pour le run de la session qui le lit : pour ce que le serveur rend à un
     * agent, jamais envoyé au client, jamais reçu de lui.
     */
    @JsonIgnore
    private TextOrigin origin;

    public static ChecklistItemResponse from(IssueChecklistItem item) {
        return ChecklistItemResponse.builder()
            .id(item.getId())
            .content(item.getContent())
            .done(item.isDone())
            .position(item.getPosition())
            .origin(item.originFor(DelegatedAgent.writingRun().orElse(null)))
            .build();
    }
}
