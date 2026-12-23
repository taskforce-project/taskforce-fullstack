package com.taskforce.tf_api.modules.billing.stripe;

import java.time.Instant;
import java.util.Map;
import java.util.Optional;

/**
 * Ce que le service demande à Stripe : ouvrir un Checkout, le relire ou le fermer, ouvrir le portail client, relire un
 * abonnement, en arrêter un.
 * Une seule implémentation parle au réseau ({@link StripeRestGateway}) ; les essais en simulent une, sans clé ni réseau.
 * Un refus ou une panne de Stripe lève {@link StripeApiException}.
 */
public interface StripeGateway {

    /**
     * Ce qu'un Checkout d'abonnement demande. {@code firstPaymentAt}, quand l'équipe a déjà une offre qui court (un essai,
     * une offre donnée, une période payée héritée) : le premier paiement attend sa fin. {@code expiresAt} : la page ne se
     * paie plus après (Stripe la ferme ; 30 minutes au moins, 24 heures au plus, 24 heures sans elle).
     */
    record CheckoutRequest(
        String priceId,
        int seats,
        String customerId,
        String customerEmail,
        String clientReferenceId,
        Map<String, String> metadata,
        boolean automaticTax,
        String successUrl,
        String cancelUrl,
        Instant firstPaymentAt,
        Instant expiresAt
    ) {
    }

    /** La page de paiement que Stripe a ouverte. */
    record Checkout(String id, String url) {
    }

    /**
     * Une page de paiement telle qu'elle est à présent : ouverte ({@code open}), payée ({@code complete}) ou fermée
     * ({@code expired}), et l'abonnement qu'elle a créé une fois payée.
     */
    record CheckoutState(String status, String subscriptionId) {
        public boolean open() {
            return "open".equals(status);
        }

        public boolean paid() {
            return "complete".equals(status) && subscriptionId != null;
        }
    }

    Checkout createCheckout(CheckoutRequest request);

    /** La page de paiement telle qu'elle est à présent ; vide si Stripe ne la connaît pas. */
    Optional<CheckoutState> checkout(String sessionId);

    /**
     * Ferme une page de paiement ouverte : plus personne ne paie par elle. Faux si elle ne l'était plus : payée ou fermée
     * entre-temps.
     */
    boolean expireCheckout(String sessionId);

    /** La page du portail client de ce client, et l'adresse où il ramène la personne. */
    String createPortal(String customerId, String returnUrl, String configuration);

    /** L'abonnement tel qu'il est à présent ; vide s'il n'existe pas (un autre compte, un abonnement effacé). */
    Optional<StripeSubscription> subscription(String subscriptionId);

    /** Un prix, s'il existe dans ce compte Stripe. */
    Optional<StripePrice> price(String priceId);

    /** Arrête l'abonnement tout de suite, sans prorata : plus aucun paiement ne part. */
    void cancelNow(String subscriptionId);

    /**
     * Efface le client chez Stripe, sans retour : ses cartes, et ses abonnements qui couraient s'arrêtent tout de suite.
     * Rien si Stripe ne le connaît pas, ou plus.
     */
    void deleteCustomer(String customerId);
}
