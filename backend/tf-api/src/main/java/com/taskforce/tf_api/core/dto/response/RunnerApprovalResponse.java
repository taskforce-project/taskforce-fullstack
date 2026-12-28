package com.taskforce.tf_api.core.dto.response;

import java.time.LocalDateTime;

/**
 * État d'une demande de validation, tel que le runner le lit jusqu'à la décision (OSS-5.4). {@code scope} dit la portée
 * d'un accord : {@code ONCE}, ou {@code MISSION} quand la personne l'accorde pour le reste de la mission (R46).
 *
 * @param summaryLength ce que la demande a gardé du texte de l'action, en unités UTF-16 comme le runner les compte : le
 *                      runner refuse l'action quand ce n'est pas tout, la personne n'en lirait qu'une partie (R159 de #567,
 *                      M3) ; nul seulement dans une réponse construite sans demande
 * @param choice        pour une poussée qui couvre la pull request (B2) : {@code PUSH_AND_OPEN} ou {@code PUSH_ONLY}, ce
 *                      que la personne a choisi ; nul tant qu'elle n'a pas répondu, ou pour une autre demande
 */
public record RunnerApprovalResponse(Long approvalId, String status, LocalDateTime expiresAt, String scope,
                                     Integer summaryLength, String choice) {

    /** Sans la longueur gardée (un test, une réponse sans demande). */
    public RunnerApprovalResponse(Long approvalId, String status, LocalDateTime expiresAt, String scope) {
        this(approvalId, status, expiresAt, scope, null, null);
    }

    /** Sans le choix d'une livraison (une demande qui ne couvre rien). */
    public RunnerApprovalResponse(Long approvalId, String status, LocalDateTime expiresAt, String scope, Integer summaryLength) {
        this(approvalId, status, expiresAt, scope, summaryLength, null);
    }
}
