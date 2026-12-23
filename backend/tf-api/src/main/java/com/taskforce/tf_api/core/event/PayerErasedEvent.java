package com.taskforce.tf_api.core.event;

/**
 * Le compte de la personne qui payait l'abonnement d'une équipe a été effacé (purge RGPD) : l'abonnement, sa carte et son
 * adresse chez Stripe, s'arrête. Publié dans la transaction de la purge ; le paiement des équipes (modules/billing)
 * l'arrête chez Stripe après le commit.
 *
 * @param stripeSubscriptionId l'abonnement à arrêter
 */
public record PayerErasedEvent(String stripeSubscriptionId) {
}
