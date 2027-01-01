package com.taskforce.tf_api.core.service.delivery;

import com.taskforce.tf_api.core.dto.request.RunnerResultRequest;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;

/**
 * Résultat d'un {@code poll} : état courant du run + résultat quand il est terminé (TF-AGENT-DELIVERY).
 *
 * @param status    RUNNING (en cours), DONE (terminé) ou FAILED
 * @param summary   résumé produit (quand DONE)
 * @param resultUrl lien du résultat selon la tâche : PR, doc... (quand DONE)
 * @param error     message d'échec (quand FAILED)
 */
public record DeliveryPoll(
    DeliveryRunStatus status,
    String summary,
    String resultUrl,
    String error,
    /** Ce que la mission a consommé, tel que Claude Code l'annonce au runner ; null quand personne ne l'a dit. */
    RunnerResultRequest.Usage usage
) {

    /** Un résultat sans consommation : un autre fournisseur, une mission arrêtée, un runner plus ancien. */
    public DeliveryPoll(DeliveryRunStatus status, String summary, String resultUrl, String error) {
        this(status, summary, resultUrl, error, null);
    }
}
