package com.taskforce.tf_api.modules.billing.stripe;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import lombok.extern.slf4j.Slf4j;

/**
 * Ce que le service sait de son compte Stripe, tout de l'environnement (application-prod.yml, application-dev.yml) : la
 * clé secrète ({@code STRIPE_SECRET_KEY}), le secret du webhook ({@code STRIPE_WEBHOOK_SECRET}), les deux prix par siège
 * de l'offre Équipe ({@code STRIPE_PRICE_TEAM_MONTHLY}, {@code STRIPE_PRICE_TEAM_YEARLY}), la TVA automatique
 * ({@code STRIPE_AUTOMATIC_TAX}, éteinte par défaut : elle dépend du statut du vendeur), et la configuration du portail
 * ({@code STRIPE_PORTAL_CONFIGURATION}, facultative). Le CEO les pose sur le serveur ; aucune n'est dans le code.
 *
 * <p>Sans clé, sans prix, sans secret de webhook ou sans l'adresse du front, le paiement n'est pas proposé (503) : sans
 * le secret, chaque webhook serait refusé, et une équipe paierait sans recevoir son offre. Sans lui, les webhooks sont
 * refusés. Le journal dit ce qui manque au démarrage, et le mode (test ou réel), jamais une valeur.</p>
 */
@Slf4j
@Component
@Profile("!desktop")
public class StripeSettings {

    private final String secretKey;
    private final String webhookSecret;
    private final String monthlyPrice;
    private final String yearlyPrice;
    private final boolean automaticTax;
    private final String portalConfiguration;
    private final String frontendUrl;

    public StripeSettings(
        @Value("${billing.stripe.secret-key:}") String secretKey,
        @Value("${billing.stripe.webhook-secret:}") String webhookSecret,
        @Value("${billing.stripe.price-team-monthly:}") String monthlyPrice,
        @Value("${billing.stripe.price-team-yearly:}") String yearlyPrice,
        @Value("${billing.stripe.automatic-tax:false}") boolean automaticTax,
        @Value("${billing.stripe.portal-configuration:}") String portalConfiguration,
        @Value("${app.frontend-url:}") String frontendUrl
    ) {
        this.secretKey = strip(secretKey);
        this.webhookSecret = strip(webhookSecret);
        this.monthlyPrice = strip(monthlyPrice);
        this.yearlyPrice = strip(yearlyPrice);
        this.automaticTax = automaticTax;
        this.portalConfiguration = strip(portalConfiguration);
        this.frontendUrl = strip(frontendUrl).replaceAll("/+$", "");
        if (paymentsReady()) {
            log.info("Stripe billing on, in {} mode, automatic tax {}", mode(), automaticTax ? "on" : "off");
        } else {
            log.warn("Stripe billing off: {} not configured", missing());
        }
        if (this.webhookSecret.isEmpty()) {
            log.warn("Stripe webhooks refused: STRIPE_WEBHOOK_SECRET not configured");
        }
    }

    private static String strip(String value) {
        return value == null ? "" : value.strip();
    }

    /** Checkout et le portail peuvent s'ouvrir : la clé, les deux prix, le secret des webhooks et l'adresse du front sont là. */
    public boolean paymentsReady() {
        return missing().isEmpty();
    }

    /** Les webhooks peuvent se vérifier. */
    public boolean webhooksReady() {
        return !webhookSecret.isEmpty();
    }

    private String missing() {
        StringBuilder missing = new StringBuilder();
        if (secretKey.isEmpty()) missing.append("STRIPE_SECRET_KEY ");
        if (monthlyPrice.isEmpty()) missing.append("STRIPE_PRICE_TEAM_MONTHLY ");
        if (yearlyPrice.isEmpty()) missing.append("STRIPE_PRICE_TEAM_YEARLY ");
        if (webhookSecret.isEmpty()) missing.append("STRIPE_WEBHOOK_SECRET ");
        if (frontendUrl.isEmpty()) missing.append("FRONTEND_URL ");
        return missing.toString().strip().replace(" ", ", ");
    }

    /** Test ou réel, d'après le préfixe de la clé ; jamais la clé elle-même. */
    String mode() {
        return secretKey.startsWith("sk_live_") || secretKey.startsWith("rk_live_") ? "live" : "test";
    }

    /** La clé est une clé réelle : les événements du mode test ne la concernent pas, ni l'inverse. */
    public boolean liveMode() {
        return "live".equals(mode());
    }

    String secretKey() {
        return secretKey;
    }

    public String webhookSecret() {
        return webhookSecret;
    }

    /** Le prix par siège d'une période : mensuel ou annuel. */
    public String priceFor(BillingInterval interval) {
        return interval == BillingInterval.YEAR ? yearlyPrice : monthlyPrice;
    }

    public boolean automaticTax() {
        return automaticTax;
    }

    public String portalConfiguration() {
        return portalConfiguration;
    }

    /** Une page du front du service, où Stripe ramène la personne : la licence, elle, ne naît que du webhook. */
    public String page(String path) {
        return frontendUrl + path;
    }
}
