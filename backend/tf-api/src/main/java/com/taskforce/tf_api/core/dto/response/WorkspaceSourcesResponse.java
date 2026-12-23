package com.taskforce.tf_api.core.dto.response;

import java.time.LocalDateTime;
import java.util.List;

/**
 * Les sources de l'espace telles que l'écran des règles et des sources les montre (ADR-032).
 *
 * @param sources les sources, la plus ancienne d'abord
 * @param canEdit l'appelant peut en ajouter et en retirer : propriétaire ou administrateur de l'espace
 * @param max     ce qu'un espace garde de sources, au plus
 */
public record WorkspaceSourcesResponse(List<WorkspaceSourceView> sources, boolean canEdit, int max) {

    /**
     * Une source.
     *
     * @param id      son identifiant, pour la retirer
     * @param url     l'adresse
     * @param note    pourquoi elle y est ; null sans note
     * @param addedBy qui l'a donnée : son nom affiché, sinon son adresse ; null quand cette personne n'existe plus
     * @param addedAt quand
     */
    public record WorkspaceSourceView(Long id, String url, String note, String addedBy, LocalDateTime addedAt) {}
}
