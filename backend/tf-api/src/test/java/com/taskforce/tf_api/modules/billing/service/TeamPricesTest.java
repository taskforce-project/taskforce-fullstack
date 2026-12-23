package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

import com.taskforce.tf_api.modules.billing.stripe.BillingInterval;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripePrice;
import com.taskforce.tf_api.modules.billing.stripe.StripeSettings;

/** Les prix d'un siège que l'app montre : ceux que Stripe facture, relus chez lui, ou aucun s'ils ne vont pas. */
@ExtendWith(OutputCaptureExtension.class)
@DisplayName("TeamPrices : ce que coûte un siège, lu chez Stripe")
class TeamPricesTest {

    private final StripeGateway stripe = mock(StripeGateway.class);
    private Instant now = Instant.parse("2026-12-23T10:00:00Z");

    private static StripeSettings settings(boolean automaticTax) {
        return new StripeSettings("sk_test_x", "whsec_throwaway", "price_month", "price_year", automaticTax, "", "https://app.example");
    }

    private TeamPrices prices(boolean automaticTax) {
        Clock clock = new Clock() {
            @Override public ZoneOffset getZone() {
                return ZoneOffset.UTC;
            }

            @Override public Clock withZone(java.time.ZoneId zone) {
                return this;
            }

            @Override public Instant instant() {
                return now;
            }
        };
        return new TeamPrices(settings(automaticTax), stripe, clock);
    }

    private static StripePrice price(String id, long amount, BillingInterval interval) {
        return new StripePrice(id, true, "eur", amount, interval, "per_unit", "licensed", "exclusive");
    }

    private void stripeHas(StripePrice monthly, StripePrice yearly) {
        when(stripe.price("price_month")).thenReturn(Optional.ofNullable(monthly));
        when(stripe.price("price_year")).thenReturn(Optional.ofNullable(yearly));
    }

    @Test
    @DisplayName("les deux prix d'une offre d'équipe se montrent, lus une fois")
    void the_prices_are_read_once() {
        stripeHas(price("price_month", 1200, BillingInterval.MONTH), price("price_year", 12000, BillingInterval.YEAR));
        TeamPrices prices = prices(false);

        assertThat(prices.current()).contains(new TeamPrices.Prices("eur", 1200, 12000, null));
        assertThat(prices.current()).isPresent();
        verify(stripe, times(1)).price("price_month");
    }

    @Test
    @DisplayName("la TVA se dit comme Stripe l'appliquera : ajoutée, comprise, ou rien sans réglage clair")
    void the_vat_is_told_as_stripe_applies_it(CapturedOutput output) {
        stripeHas(price("price_month", 1200, BillingInterval.MONTH), price("price_year", 12000, BillingInterval.YEAR));
        assertThat(prices(true).current()).hasValueSatisfying(p -> assertThat(p.vat()).isEqualTo(TeamPrices.Vat.ADDED));

        StripePrice inclusive = new StripePrice("price_month", true, "eur", 1440L, BillingInterval.MONTH, "per_unit",
            "licensed", "inclusive");
        StripePrice inclusiveYear = new StripePrice("price_year", true, "eur", 14400L, BillingInterval.YEAR, "per_unit",
            "licensed", "inclusive");
        stripeHas(inclusive, inclusiveYear);
        assertThat(prices(true).current()).hasValueSatisfying(p -> assertThat(p.vat()).isEqualTo(TeamPrices.Vat.INCLUDED));

        StripePrice unspecified = new StripePrice("price_year", true, "eur", 14400L, BillingInterval.YEAR, "per_unit",
            "licensed", "unspecified");
        stripeHas(inclusive, unspecified);
        assertThat(prices(true).current()).hasValueSatisfying(p -> assertThat(p.vat()).isNull());
        assertThat(output).contains("do not say whether VAT is added or included");

        // Sans TVA automatique, Stripe n'en ajoute pas : l'app n'en dit rien, quel que soit le réglage des prix.
        assertThat(prices(false).current()).hasValueSatisfying(p -> assertThat(p.vat()).isNull());
    }

    @Test
    @DisplayName("des prix qui ne sont pas ceux d'une offre d'équipe ne se montrent pas, et le journal dit pourquoi")
    void prices_of_another_kind_are_not_shown(CapturedOutput output) {
        StripePrice year = price("price_year", 12000, BillingInterval.YEAR);
        record Case(StripePrice monthly, String why) {
        }
        for (Case c : new Case[] {
            new Case(new StripePrice("price_month", false, "eur", 1200L, BillingInterval.MONTH, "per_unit", "licensed",
                "exclusive"), "the monthly price is archived"),
            new Case(price("price_month", 12000, BillingInterval.YEAR), "the monthly price is not charged every month"),
            new Case(new StripePrice("price_month", true, "eur", null, BillingInterval.MONTH, "tiered", "licensed",
                "exclusive"), "the monthly price has no amount per seat"),
            new Case(new StripePrice("price_month", true, "eur", 0L, BillingInterval.MONTH, "per_unit", "licensed",
                "exclusive"), "the monthly price has no amount per seat"),
            new Case(new StripePrice("price_month", true, "eur", 1200L, BillingInterval.MONTH, "per_unit", "metered",
                "exclusive"), "the monthly price is not charged by the number of seats"),
            new Case(new StripePrice("price_month", true, "usd", 1200L, BillingInterval.MONTH, "per_unit", "licensed",
                "exclusive"), "the two prices are not in the same currency"),
            new Case(new StripePrice("price_month", true, "", 1200L, BillingInterval.MONTH, "per_unit", "licensed",
                "exclusive"), "the monthly price has no currency"),
            new Case(null, "the monthly price price_month is not one of this Stripe account"),
        }) {
            stripeHas(c.monthly(), year);
            assertThat(prices(false).current()).as(c.why()).isEmpty();
            assertThat(output).as(c.why()).contains(c.why());
        }
        stripeHas(price("price_month", 1200, BillingInterval.MONTH), null);
        assertThat(prices(false).current()).isEmpty();
        assertThat(output).contains("the yearly price price_year is not one of this Stripe account");
    }

    @Test
    @DisplayName("Stripe injoignable : rien à montrer, et la lecture se refait cinq minutes plus tard, pas avant")
    void stripe_unreachable_is_tried_again_later(CapturedOutput output) {
        when(stripe.price("price_month")).thenThrow(new StripeApiException("Stripe did not answer"))
            .thenReturn(Optional.of(price("price_month", 1200, BillingInterval.MONTH)));
        when(stripe.price("price_year")).thenReturn(Optional.of(price("price_year", 12000, BillingInterval.YEAR)));
        TeamPrices prices = prices(false);

        assertThat(prices.current()).isEmpty();
        assertThat(output).contains("could not be read at Stripe");
        now = now.plus(TeamPrices.RETRY).minusSeconds(1);
        assertThat(prices.current()).isEmpty();
        verify(stripe, times(1)).price("price_month");
        now = now.plusSeconds(1);
        assertThat(prices.current()).isPresent();
    }

    @Test
    @DisplayName("sans les réglages du paiement, rien ne se demande à Stripe")
    void without_settings_nothing_is_asked() {
        TeamPrices prices = new TeamPrices(new StripeSettings("", "", "", "", false, "", ""), stripe);

        prices.readAtStart();

        assertThat(prices.current()).isEmpty();
        verify(stripe, never()).price(anyString());
    }

    @Test
    @DisplayName("au démarrage, les prix se lisent tout de suite")
    void the_prices_are_read_at_start() {
        stripeHas(price("price_month", 1200, BillingInterval.MONTH), price("price_year", 12000, BillingInterval.YEAR));

        prices(false).readAtStart();

        verify(stripe).price("price_year");
    }
}
