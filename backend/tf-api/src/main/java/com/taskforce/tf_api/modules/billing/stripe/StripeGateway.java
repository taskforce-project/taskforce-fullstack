package com.taskforce.tf_api.modules.billing.stripe;

import java.util.Map;
import java.util.Optional;

/**
 * Ce que le service demande à Stripe : ouvrir un Checkout, ouvrir le portail client, relire un abonnement, en arrêter un.
 * Une seule implémentation parle au réseau ({@link StripeRestGateway}) ; les essais en simulent une, sans clé ni réseau.
 * Un refus ou une panne de Stripe lève {@link StripeApiException}.
 */
public interface StripeGateway {

    /** Ce qu'un Checkout d'abonnement demande. */
    record CheckoutRequest(
        String priceId,
        int seats,
        String customerId,
        String customerEmail,
        String clientReferenceId,
        Map<String, String> metadata,
        boolean automaticTax,
        String successUrl,
        String cancelUrl
    ) {
    }

    /** La page de paiement que Stripe a ouverte. */
    record Checkout(String id, String url) {
    }

    Checkout createCheckout(CheckoutRequest request);

    /** La page du portail client de ce client, et l'adresse où il ramène la personne. */
    String createPortal(String customerId, String returnUrl, String configuration);

    /** L'abonnement tel qu'il est à présent ; vide s'il n'existe pas (un autre compte, un abonnement effacé). */
    Optional<StripeSubscription> subscription(String subscriptionId);

    /** Arrête l'abonnement tout de suite, sans prorata : plus aucun paiement ne part. */
    void cancelNow(String subscriptionId);
}
