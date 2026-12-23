package com.taskforce.tf_api.modules.billing.stripe;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** Les réglages de Stripe, tirés pour l'essai : aucune vraie clé. */
@DisplayName("StripeSettings : ce que le service sait de son compte Stripe")
class StripeSettingsTest {

    private static StripeSettings settings(String key, String webhook, String monthly, String yearly, String front) {
        return new StripeSettings(key, webhook, monthly, yearly, false, null, front);
    }

    @Test
    @DisplayName("la clé, les deux prix et l'adresse du front : le paiement est proposé")
    void payments_ready() {
        assertThat(settings("sk_test_1", "whsec_1", "price_m", "price_y", "https://app.example").paymentsReady()).isTrue();
    }

    @Test
    @DisplayName("il en manque un : pas de paiement")
    void payments_not_ready() {
        assertThat(settings("", "whsec_1", "price_m", "price_y", "https://app.example").paymentsReady()).isFalse();
        assertThat(settings("sk_test_1", "whsec_1", " ", "price_y", "https://app.example").paymentsReady()).isFalse();
        assertThat(settings("sk_test_1", "whsec_1", "price_m", null, "https://app.example").paymentsReady()).isFalse();
        assertThat(settings("sk_test_1", "whsec_1", "price_m", "price_y", "").paymentsReady()).isFalse();
        // Sans le secret des webhooks, une équipe paierait sans que son paiement arrive jamais au service.
        assertThat(settings("sk_test_1", " ", "price_m", "price_y", "https://app.example").paymentsReady()).isFalse();
    }

    @Test
    @DisplayName("les webhooks se vérifient dès que leur secret est là, avec ou sans le reste")
    void webhooks_ready() {
        assertThat(settings("", "whsec_1", "", "", "").webhooksReady()).isTrue();
        assertThat(settings("sk_test_1", " ", "price_m", "price_y", "https://app.example").webhooksReady()).isFalse();
    }

    @Test
    @DisplayName("le mode se lit sur le préfixe de la clé")
    void the_mode() {
        assertThat(settings("sk_test_1", "", "", "", "").mode()).isEqualTo("test");
        assertThat(settings("rk_test_1", "", "", "", "").mode()).isEqualTo("test");
        assertThat(settings("sk_live_1", "", "", "", "").mode()).isEqualTo("live");
        assertThat(settings("rk_live_1", "", "", "", "").mode()).isEqualTo("live");
    }

    @Test
    @DisplayName("le prix d'une période, sans ses blancs")
    void the_prices() {
        StripeSettings settings = settings("sk_test_1", "", " price_m ", "price_y", "https://app.example");

        assertThat(settings.priceFor(BillingInterval.MONTH)).isEqualTo("price_m");
        assertThat(settings.priceFor(BillingInterval.YEAR)).isEqualTo("price_y");
    }

    @Test
    @DisplayName("une page du front, sans double barre quand l'adresse finit par une barre")
    void a_page() {
        assertThat(settings("", "", "", "", "https://app.example/").page("/billing/done"))
            .isEqualTo("https://app.example/billing/done");
    }

    @Test
    @DisplayName("la TVA automatique et la configuration du portail se lisent telles quelles")
    void tax_and_portal() {
        StripeSettings settings = new StripeSettings("sk_test_1", "", "p", "q", true, " bpc_1 ", "https://app.example");

        assertThat(settings.automaticTax()).isTrue();
        assertThat(settings.portalConfiguration()).isEqualTo("bpc_1");
    }
}
