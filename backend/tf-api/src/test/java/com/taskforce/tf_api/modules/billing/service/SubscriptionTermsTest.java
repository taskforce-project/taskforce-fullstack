package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.Map;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;

/** Ce qu'un abonnement donne à son équipe, statut par statut. */
@DisplayName("SubscriptionTerms : l'offre, la fin et le renouvellement d'une équipe qui paie")
class SubscriptionTermsTest {

    private static final Instant NOW = Instant.parse("2026-03-10T12:00:00Z");
    private static final Instant START = Instant.parse("2026-03-01T00:00:00Z");
    private static final Instant END = Instant.parse("2026-04-01T00:00:00Z");

    private static StripeSubscription subscription(String status, boolean cancelAtPeriodEnd, Instant cancelAt,
                                                   Instant endedAt) {
        return new StripeSubscription("sub_1", "cus_1", status, cancelAtPeriodEnd, cancelAt, endedAt, START, END, 3,
            "price_month", Map.of());
    }

    private static SubscriptionTerms terms(StripeSubscription subscription) {
        return SubscriptionTerms.of(subscription, NOW).orElseThrow();
    }

    @Test
    @DisplayName("il se renouvelle : actif jusqu'à la fin de la période et sept jours, renouvelé à la fin de la période")
    void a_renewing_subscription() {
        SubscriptionTerms terms = terms(subscription("active", false, null, null));

        assertThat(terms.paying()).isTrue();
        assertThat(terms.paidUntil()).isEqualTo(LocalDateTime.of(2026, 4, 8, 0, 0));
        assertThat(terms.renewsAt()).isEqualTo(LocalDateTime.of(2026, 4, 1, 0, 0));
    }

    @Test
    @DisplayName("en essai (trialing), le premier paiement à la fin de l'offre qui court : l'équipe paie déjà, jusqu'à "
        + "la fin de l'essai et sept jours, renouvelée à sa fin")
    void a_trialing_subscription() {
        SubscriptionTerms terms = terms(subscription("trialing", false, null, null));

        assertThat(terms.paying()).isTrue();
        assertThat(terms.paidUntil()).isEqualTo(LocalDateTime.of(2026, 4, 8, 0, 0));
        assertThat(terms.renewsAt()).isEqualTo(LocalDateTime.of(2026, 4, 1, 0, 0));
    }

    @Test
    @DisplayName("résilié à la fin de la période : actif jusqu'à elle, sans marge, et plus de renouvellement")
    void cancelled_at_the_end_of_the_period() {
        SubscriptionTerms terms = terms(subscription("active", true, null, null));

        assertThat(terms.paying()).isTrue();
        assertThat(terms.paidUntil()).isEqualTo(LocalDateTime.of(2026, 4, 1, 0, 0));
        assertThat(terms.renewsAt()).isNull();
    }

    @Test
    @DisplayName("résilié à une date : actif jusqu'à elle")
    void cancelled_at_a_date() {
        SubscriptionTerms terms = terms(subscription("active", false, Instant.parse("2026-03-20T00:00:00Z"), null));

        assertThat(terms.paidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 20, 0, 0));
        assertThat(terms.renewsAt()).isNull();
    }

    @Test
    @DisplayName("un paiement a échoué : encore quatorze jours depuis le début de la période impayée, puis fini")
    void a_failed_payment() {
        SubscriptionTerms terms = terms(subscription("past_due", false, null, null));

        assertThat(terms.paying()).isTrue();
        assertThat(terms.paidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 15, 0, 0));
        assertThat(terms.renewsAt()).isNull();
    }

    @Test
    @DisplayName("les relances épuisées (unpaid) : fini tout de suite, l'équipe ne paie plus")
    void retries_exhausted() {
        SubscriptionTerms terms = terms(subscription("unpaid", false, null, null));

        assertThat(terms.paying()).isFalse();
        assertThat(terms.paidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 10, 12, 0));
        assertThat(terms.renewsAt()).isNull();
    }

    @Test
    @DisplayName("arrêté : fini à sa date d'arrêt, l'équipe ne paie plus")
    void a_cancelled_subscription() {
        SubscriptionTerms terms = terms(subscription("canceled", true, END, Instant.parse("2026-03-05T08:00:00Z")));

        assertThat(terms.paying()).isFalse();
        assertThat(terms.paidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 5, 8, 0));
        assertThat(terms.renewsAt()).isNull();
    }

    @Test
    @DisplayName("arrêté sans date d'arrêt, ou en pause : fini maintenant")
    void stopped_without_a_date() {
        assertThat(terms(subscription("canceled", false, null, null)).paidUntil())
            .isEqualTo(LocalDateTime.of(2026, 3, 10, 12, 0));
        assertThat(terms(subscription("paused", false, null, null)).paidUntil())
            .isEqualTo(LocalDateTime.of(2026, 3, 10, 12, 0));
    }

    @ParameterizedTest
    @ValueSource(strings = {"incomplete", "incomplete_expired", "something_new", ""})
    @DisplayName("pas commencé, ou un statut inconnu : rien ne change")
    void nothing_changes(String status) {
        assertThat(SubscriptionTerms.of(subscription(status, false, null, null), NOW)).isEmpty();
    }

    @Test
    @DisplayName("actif sans fin de période lisible : rien ne change plutôt qu'une date inventée")
    void active_without_a_period() {
        StripeSubscription noPeriod = new StripeSubscription("sub_1", "cus_1", "active", false, null, null, null, null, 3,
            "price_month", Map.of());

        assertThat(SubscriptionTerms.of(noPeriod, NOW)).isEmpty();
    }

    @Test
    @DisplayName("un statut absent ne change rien non plus")
    void no_status() {
        assertThat(SubscriptionTerms.of(subscription(null, false, null, null), NOW)).isEmpty();
    }
}
