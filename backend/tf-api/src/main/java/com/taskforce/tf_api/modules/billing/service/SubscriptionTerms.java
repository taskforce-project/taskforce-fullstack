package com.taskforce.tf_api.modules.billing.service;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Optional;

import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;

/**
 * Ce qu'un abonnement donne à son équipe, selon son statut : si elle paie (l'offre TEAM), jusqu'à quand elle est active
 * ({@code paid_until}), et quand il se renouvelle.
 *
 * <ul>
 *   <li><b>Il se renouvelle</b> ({@code active}, sans résiliation) : actif jusqu'à la fin de la période, plus
 *   {@link #RENEWAL_MARGIN}, et la licence n'a pas de fin : l'app dit « Renews on », et aucun avis de fin ne vient
 *   chaque mois (relecture de #592). La marge couvre un webhook de renouvellement en retard : sans elle, l'équipe
 *   cesserait d'être active entre la fin de la période et son arrivée.</li>
 *   <li><b>Il est résilié</b> (à la fin de la période, ou à une date) : actif jusqu'à cette fin, que la licence porte et
 *   que l'app annonce.</li>
 *   <li><b>Un paiement a échoué</b> ({@code past_due}) : Stripe relance seul ; actif encore {@link #PAYMENT_GRACE}
 *   depuis le début de la période impayée, puis fini. La licence porte cette fin, et l'app l'annonce tout de suite. Un
 *   paiement qui passe le remet à « il se renouvelle ». Stripe ouvre les périodes suivantes même impayées : elles ne
 *   regagnent aucun jour ({@link TeamSubscriptions}, qui garde la fin la plus proche).</li>
 *   <li><b>Les relances sont épuisées</b> ({@code unpaid}) : fini tout de suite, comme Stripe le demande (« révoquez
 *   l'accès »). Payer la facture ouverte dans le portail le remet à « il se renouvelle ».</li>
 *   <li><b>Il est arrêté</b> ({@code canceled}, ou {@code paused}, qui n'arrive qu'avec un essai Stripe, que le service
 *   n'emploie pas : l'essai est une licence, sans carte) : fini à sa date d'arrêt.</li>
 *   <li><b>Il n'a pas commencé</b> ({@code incomplete}, {@code incomplete_expired}), ou un statut inconnu : rien ne change.</li>
 * </ul>
 *
 * @param paying    l'équipe paie : son offre devient TEAM, ses sièges suivent l'abonnement
 * @param paidUntil la fin de la période couverte (UTC)
 * @param renewsAt  le prochain renouvellement (UTC), quand il se renouvelle
 */
public record SubscriptionTerms(boolean paying, LocalDateTime paidUntil, LocalDateTime renewsAt) {

    static final Duration RENEWAL_MARGIN = Duration.ofDays(7);
    static final Duration PAYMENT_GRACE = Duration.ofDays(14);

    /** Les termes d'un abonnement à cet instant ; vide quand son statut ne change rien à l'équipe. */
    public static Optional<SubscriptionTerms> of(StripeSubscription subscription, Instant now) {
        String status = subscription.status() == null ? "" : subscription.status();
        switch (status) {
            case "active", "trialing" -> {
                if (subscription.periodEnd() == null) {
                    return Optional.empty();
                }
                if (subscription.cancelAt() == null && !subscription.cancelAtPeriodEnd()) {
                    return Optional.of(new SubscriptionTerms(true, utc(subscription.periodEnd().plus(RENEWAL_MARGIN)),
                        utc(subscription.periodEnd())));
                }
                Instant end = subscription.cancelAt() != null ? subscription.cancelAt() : subscription.periodEnd();
                return Optional.of(new SubscriptionTerms(true, utc(end), null));
            }
            case "past_due" -> {
                Instant unpaidSince = subscription.periodStart() != null ? subscription.periodStart() : now;
                return Optional.of(new SubscriptionTerms(true, utc(unpaidSince.plus(PAYMENT_GRACE)), null));
            }
            case "unpaid" -> {
                return Optional.of(new SubscriptionTerms(false, utc(now), null));
            }
            case "canceled", "paused" -> {
                Instant end = subscription.endedAt() != null ? subscription.endedAt() : now;
                return Optional.of(new SubscriptionTerms(false, utc(end), null));
            }
            default -> {
                return Optional.empty();
            }
        }
    }

    private static LocalDateTime utc(Instant instant) {
        return LocalDateTime.ofInstant(instant, ZoneOffset.UTC);
    }
}
