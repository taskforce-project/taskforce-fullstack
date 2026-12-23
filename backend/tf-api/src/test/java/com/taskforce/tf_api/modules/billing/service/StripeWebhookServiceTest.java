package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.InOrder;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;

/** Les événements de Stripe, un par un, avec un Stripe simulé : aucun appel réseau. */
@DisplayName("StripeWebhookService : chaque événement une fois, l'abonnement relu chez Stripe")
class StripeWebhookServiceTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Instant NOW = Instant.parse("2026-03-10T12:00:00Z");

    private final StripeGateway stripe = mock(StripeGateway.class);
    private final StripeEventLog events = mock(StripeEventLog.class);
    private final TeamSubscriptions teams = mock(TeamSubscriptions.class);
    private final StripeWebhookService service =
        new StripeWebhookService(stripe, events, teams, Clock.fixed(NOW, ZoneOffset.UTC));

    private static JsonNode json(String text) throws Exception {
        return JSON.readTree(text.replace('\'', '"'));
    }

    private static JsonNode event(String type, String object) throws Exception {
        return json("{'id':'evt_1','object':'event','type':'" + type + "','data':{'object':" + object + "}}");
    }

    private static final StripeSubscription ACTIVE = new StripeSubscription("sub_1", "cus_1", "active", false, null, null,
        Instant.parse("2026-03-01T00:00:00Z"), Instant.parse("2026-04-01T00:00:00Z"), 3, "price_m", Map.of());

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', quoteCharacter = '"', textBlock = """
        checkout.session.completed    | {'object':'checkout.session','mode':'subscription','subscription':'sub_1'}
        checkout.session.completed    | {'object':'checkout.session','mode':'subscription','subscription':{'id':'sub_1'}}
        customer.subscription.created | {'id':'sub_1','object':'subscription'}
        customer.subscription.updated | {'id':'sub_1','object':'subscription'}
        customer.subscription.deleted | {'id':'sub_1','object':'subscription'}
        invoice.paid                  | {'object':'invoice','subscription':'sub_1'}
        invoice.payment_failed        | {'object':'invoice','parent':{'subscription_details':{'subscription':'sub_1'}}}
        """)
    @DisplayName("chaque événement suivi dit son abonnement")
    void each_followed_event_names_its_subscription(String type, String object) throws Exception {
        assertThat(StripeWebhookService.subscriptionOf(type, json(object))).contains("sub_1");
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', quoteCharacter = '"', textBlock = """
        checkout.session.completed | {'object':'checkout.session','mode':'payment','payment_intent':'pi_1'}
        invoice.paid               | {'object':'invoice','subscription':null}
        customer.created           | {'id':'cus_1','object':'customer'}
        charge.refunded            | {'id':'ch_1','object':'charge'}
        """)
    @DisplayName("un paiement unique, une facture hors abonnement, un autre événement : pas d'abonnement")
    void other_events_name_none(String type, String object) throws Exception {
        assertThat(StripeWebhookService.subscriptionOf(type, json(object))).isEmpty();
    }

    @Test
    @DisplayName("un événement d'abonnement : verrou, pas encore noté, relu chez Stripe, écrit sur l'équipe, puis noté")
    void an_event_is_applied() throws Exception {
        when(stripe.subscription("sub_1")).thenReturn(Optional.of(ACTIVE));
        when(teams.apply(ACTIVE, NOW)).thenReturn(true);

        StripeWebhookService.Outcome outcome =
            service.handle(event("customer.subscription.updated", "{'id':'sub_1','object':'subscription','status':'past_due'}"));

        assertThat(outcome).isEqualTo(StripeWebhookService.Outcome.APPLIED);
        InOrder order = inOrder(events, stripe, teams);
        order.verify(events).lock("sub_1");
        order.verify(events).handled("evt_1");
        order.verify(stripe).subscription("sub_1");
        // L'état relu chez Stripe, pas celui de l'événement, qui peut être plus vieux qu'un autre déjà traité.
        order.verify(teams).apply(ACTIVE, NOW);
        order.verify(events).firstTime("evt_1", "customer.subscription.updated", LocalDateTime.of(2026, 3, 10, 12, 0));
    }

    @Test
    @DisplayName("un événement déjà traité ne fait rien de plus : ni relecture, ni écriture")
    void a_duplicate_does_nothing() throws Exception {
        when(events.handled("evt_1")).thenReturn(true);
        when(events.firstTime(anyString(), anyString(), any())).thenReturn(false);

        assertThat(service.handle(event("invoice.paid", "{'object':'invoice','subscription':'sub_1'}")))
            .isEqualTo(StripeWebhookService.Outcome.DUPLICATE);
        assertThat(service.handle(event("customer.created", "{'id':'cus_1','object':'customer'}")))
            .isEqualTo(StripeWebhookService.Outcome.DUPLICATE);
        verifyNoInteractions(stripe, teams);
    }

    @Test
    @DisplayName("un autre événement est noté et ignoré, sans verrou ni appel à Stripe")
    void another_event_is_ignored() throws Exception {
        when(events.firstTime(anyString(), anyString(), any())).thenReturn(true);

        assertThat(service.handle(event("customer.created", "{'id':'cus_1','object':'customer'}")))
            .isEqualTo(StripeWebhookService.Outcome.IGNORED);
        verify(events, never()).lock(anyString());
        verifyNoInteractions(stripe, teams);
    }

    @Test
    @DisplayName("un abonnement que Stripe ne connaît pas, ou qui n'est pas celui d'une équipe : ignoré")
    void an_unknown_subscription_is_ignored() throws Exception {
        when(events.firstTime(anyString(), anyString(), any())).thenReturn(true);
        when(stripe.subscription("sub_1")).thenReturn(Optional.empty()).thenReturn(Optional.of(ACTIVE));
        when(teams.apply(ACTIVE, NOW)).thenReturn(false);
        JsonNode event = event("customer.subscription.created", "{'id':'sub_1','object':'subscription'}");

        assertThat(service.handle(event)).isEqualTo(StripeWebhookService.Outcome.IGNORED);
        verify(teams, never()).apply(any(), any());
        // Inconnu : pas noté, pour qu'il se traite une fois renvoyé ; relu, l'abonnement d'un autre produit l'est.
        verify(events, never()).firstTime(anyString(), anyString(), any());
        assertThat(service.handle(event)).isEqualTo(StripeWebhookService.Outcome.IGNORED);
        verify(events).firstTime(anyString(), anyString(), any());
    }

    @Test
    @DisplayName("Stripe ne répond pas : l'erreur remonte, la transaction s'annule et l'événement n'est pas noté")
    void a_stripe_failure_goes_up() throws Exception {
        when(events.firstTime(anyString(), anyString(), any())).thenReturn(true);
        when(stripe.subscription("sub_1")).thenThrow(new StripeApiException("Stripe did not answer"));

        assertThatThrownBy(() -> service.handle(event("invoice.paid", "{'object':'invoice','subscription':'sub_1'}")))
            .isInstanceOf(StripeApiException.class);
        verifyNoInteractions(teams);
        verify(events, never()).firstTime(anyString(), anyString(), any());
    }

    @Test
    @DisplayName("ce qui n'a ni identifiant ni type n'est pas un événement")
    void not_an_event() throws Exception {
        assertThatThrownBy(() -> service.handle(json("{'object':'event','type':'invoice.paid'}")))
            .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.handle(json("{'id':'evt_1','object':'event'}")))
            .isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(events, stripe, teams);
    }
}
