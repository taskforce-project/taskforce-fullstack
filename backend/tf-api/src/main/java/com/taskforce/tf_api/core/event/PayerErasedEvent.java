package com.taskforce.tf_api.core.event;

/**
 * Le compte de la propriétaire d'une équipe qui payait par Stripe a été effacé (purge RGPD) : son client Stripe, sa
 * carte et son adresse, et l'abonnement qu'il payait, sont à effacer chez Stripe. La purge l'écrit dans sa transaction
 * ({@code stripe_erasures}, V141) et publie cet événement ; le paiement des équipes (modules/billing) l'efface chez Stripe
 * après le commit, puis le reprend tant que Stripe ne l'a pas fait.
 *
 * @param erasureId la ligne de {@code stripe_erasures} à effacer chez Stripe
 */
public record PayerErasedEvent(long erasureId) {
}
