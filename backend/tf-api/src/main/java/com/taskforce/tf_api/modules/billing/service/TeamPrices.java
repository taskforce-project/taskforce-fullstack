package com.taskforce.tf_api.modules.billing.service;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.annotation.Profile;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import com.taskforce.tf_api.modules.billing.stripe.BillingInterval;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripePrice;
import com.taskforce.tf_api.modules.billing.stripe.StripeSettings;

import lombok.extern.slf4j.Slf4j;

/**
 * Ce que coûte un siège, tel que Stripe le facture : les deux prix que le service a dans ses réglages
 * ({@code STRIPE_PRICE_TEAM_MONTHLY}, {@code STRIPE_PRICE_TEAM_YEARLY}), relus chez Stripe au démarrage, pour que l'app
 * montre ce que la page de paiement demandera, et non un montant écrit dans l'interface. La TVA s'y dit comme Stripe
 * l'appliquera : ajoutée ou comprise quand la TVA automatique est allumée ({@code STRIPE_AUTOMATIC_TAX}), rien sinon.
 *
 * <p>Deux prix qui ne sont pas ceux d'une offre d'équipe (archivés, inversés, par paliers, mesurés, ou en deux devises)
 * ne se montrent pas : le journal dit pourquoi, et l'app dit seulement que Stripe montrera le montant avant le paiement.
 * Lus une fois, ils se gardent : un prix Stripe ne change pas de montant. Stripe injoignable, la lecture se refait au plus
 * toutes les {@link #RETRY}.</p>
 */
@Slf4j
@Service
@Profile("!desktop")
public class TeamPrices {

    static final Duration RETRY = Duration.ofMinutes(5);

    /** La TVA, comme Stripe l'appliquera : ajoutée au prix, ou comprise dedans. */
    public enum Vat {
        ADDED,
        INCLUDED
    }

    /**
     * Les prix d'un siège, en centimes de leur devise.
     *
     * @param vat vide quand la TVA automatique est éteinte, ou que les prix ne disent pas comment elle s'y applique
     */
    public record Prices(String currency, long monthly, long yearly, Vat vat) {
    }

    private final StripeSettings settings;
    private final StripeGateway stripe;
    private final Clock clock;
    private Prices prices;
    private Instant triedAt;

    @Autowired
    public TeamPrices(StripeSettings settings, StripeGateway stripe) {
        this(settings, stripe, Clock.systemUTC());
    }

    TeamPrices(StripeSettings settings, StripeGateway stripe, Clock clock) {
        this.settings = settings;
        this.stripe = stripe;
        this.clock = clock;
    }

    /** Au démarrage : des prix mal réglés se disent au journal tout de suite, pas au premier client. */
    @EventListener(ApplicationReadyEvent.class)
    public void readAtStart() {
        if (settings.paymentsReady()) {
            current();
        }
    }

    /** Les prix d'un siège, s'ils sont lus et sont ceux d'une offre d'équipe. */
    public synchronized Optional<Prices> current() {
        if (prices != null) {
            return Optional.of(prices);
        }
        Instant now = clock.instant();
        if (!settings.paymentsReady() || (triedAt != null && now.isBefore(triedAt.plus(RETRY)))) {
            return Optional.empty();
        }
        triedAt = now;
        String monthlyId = settings.priceFor(BillingInterval.MONTH);
        String yearlyId = settings.priceFor(BillingInterval.YEAR);
        Optional<StripePrice> monthly;
        Optional<StripePrice> yearly;
        try {
            monthly = stripe.price(monthlyId);
            yearly = stripe.price(yearlyId);
        } catch (StripeApiException e) {
            log.warn("The team prices could not be read at Stripe, tried again within {} minutes: {}", RETRY.toMinutes(),
                e.getMessage());
            return Optional.empty();
        }
        List<String> problems = new ArrayList<>();
        check("monthly", monthlyId, monthly, BillingInterval.MONTH, problems);
        check("yearly", yearlyId, yearly, BillingInterval.YEAR, problems);
        if (problems.isEmpty() && !monthly.get().currency().equals(yearly.get().currency())) {
            problems.add("the two prices are not in the same currency");
        }
        if (!problems.isEmpty()) {
            log.warn("The team prices at Stripe are not shown in the app: {}. Check STRIPE_PRICE_TEAM_MONTHLY and "
                + "STRIPE_PRICE_TEAM_YEARLY", String.join("; ", problems));
            return Optional.empty();
        }
        prices = new Prices(monthly.get().currency(), monthly.get().unitAmount(), yearly.get().unitAmount(),
            vat(monthly.get(), yearly.get()));
        log.info("Team prices read at Stripe: {} {} a month, {} a year per seat", prices.monthly(), prices.currency(),
            prices.yearly());
        return Optional.of(prices);
    }

    /** Ce qui manque à un prix pour être celui d'une offre d'équipe, dit au journal. */
    private static void check(String name, String id, Optional<StripePrice> found, BillingInterval interval,
                              List<String> problems) {
        if (found.isEmpty()) {
            problems.add("the " + name + " price " + id + " is not one of this Stripe account");
            return;
        }
        StripePrice price = found.get();
        if (!price.active()) {
            problems.add("the " + name + " price is archived");
        }
        if (price.interval() != interval) {
            problems.add("the " + name + " price is not charged every " + interval.name().toLowerCase());
        }
        if (!"per_unit".equals(price.billingScheme()) || price.unitAmount() == null || price.unitAmount() <= 0) {
            problems.add("the " + name + " price has no amount per seat");
        }
        if (!"licensed".equals(price.usageType())) {
            problems.add("the " + name + " price is not charged by the number of seats");
        }
        if (price.currency().isBlank()) {
            problems.add("the " + name + " price has no currency");
        }
    }

    /** La TVA comme Stripe l'appliquera ; sans réglage clair sur les deux prix, l'app n'en dit rien. */
    private Vat vat(StripePrice monthly, StripePrice yearly) {
        if (!settings.automaticTax()) {
            return null;
        }
        if (monthly.taxBehavior().equals(yearly.taxBehavior())) {
            switch (monthly.taxBehavior()) {
                case "exclusive" -> {
                    return Vat.ADDED;
                }
                case "inclusive" -> {
                    return Vat.INCLUDED;
                }
                default -> {
                }
            }
        }
        log.warn("The team prices do not say whether VAT is added or included: set the tax behavior of both prices in the "
            + "Stripe dashboard. The app says nothing about VAT until then");
        return null;
    }
}
