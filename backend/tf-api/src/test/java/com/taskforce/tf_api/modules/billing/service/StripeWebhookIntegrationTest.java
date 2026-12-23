package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;
import com.taskforce.tf_api.modules.licensing.domain.Organization;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationPlan;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationRepository;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Les webhooks contre un <b>vrai Postgres</b>, transactions validées : un événement noté une fois, un événement dont le
 * traitement échoue que Stripe peut relivrer, et deux événements d'un même abonnement qui passent l'un après l'autre.
 * Stripe est simulé : aucun appel réseau.
 */
@Import({StripeWebhookService.class, StripeEventLog.class, TeamSubscriptions.class, ErasedPayerSubscriptions.class})
@Transactional(propagation = Propagation.NOT_SUPPORTED)
@TestPropertySource(properties = "spring.datasource.hikari.maximum-pool-size=6")
@DisplayName("StripeWebhookService : les événements et leurs transactions (intégration Postgres)")
class StripeWebhookIntegrationTest extends AbstractIntegrationTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired private StripeWebhookService webhooks;
    @Autowired private StripeEventLog events;
    @Autowired private OrganizationRepository organizations;
    @Autowired private JdbcTemplate jdbc;

    @MockitoBean private StripeGateway stripe;

    private final String run = UUID.randomUUID().toString().substring(0, 8);
    private final List<Long> teams = new ArrayList<>();

    @AfterEach
    void cleanUp() {
        jdbc.update("DELETE FROM stripe_events WHERE id LIKE ?", "evt_" + run + "%");
        teams.forEach(organizations::deleteById);
    }

    private String sub(String name) {
        return "sub_" + run + "_" + name;
    }

    private Organization team(String subscriptionId) {
        Organization team = organizations.save(Organization.builder().uuid(UUID.randomUUID()).name("Engines")
            .plan(OrganizationPlan.TEAM).seats(2).paidUntil(LocalDateTime.of(2026, 3, 31, 0, 0))
            .stripeSubscriptionId(subscriptionId).subscriptionStatus("active").build());
        teams.add(team.getId());
        return team;
    }

    /** Un événement tel que Stripe le livre : l'abonnement lui-même, ou la facture qui le nomme (API 2025-03-31.basil). */
    private JsonNode event(String id, String type, String subscriptionId) throws Exception {
        String object = type.startsWith("invoice.")
            ? "{'id':'in_" + run + "_" + id + "','object':'invoice','parent':{'subscription_details':{'subscription':'"
                + subscriptionId + "'}}}"
            : "{'id':'" + subscriptionId + "','object':'subscription'}";
        return JSON.readTree(("{'id':'evt_" + run + "_" + id + "','object':'event','type':'" + type + "',"
            + "'data':{'object':" + object + "}}").replace('\'', '"'));
    }

    private static StripeSubscription active(String id, int seats) {
        Instant now = Instant.now();
        return new StripeSubscription(id, "cus_" + id, "active", false, null, null, now.minusSeconds(86_400),
            now.plusSeconds(30 * 86_400L), seats, "price_month", Map.of());
    }

    private int noted(String id) {
        Integer count = jdbc.queryForObject("SELECT count(*) FROM stripe_events WHERE id = ?", Integer.class,
            "evt_" + run + "_" + id);
        return count == null ? 0 : count;
    }

    @Test
    @DisplayName("un événement se note une fois : la seconde livraison ne note rien")
    void an_event_is_noted_once() {
        LocalDateTime now = LocalDateTime.now();

        assertThat(events.firstTime("evt_" + run + "_once", "invoice.paid", now)).isTrue();
        assertThat(events.firstTime("evt_" + run + "_once", "invoice.paid", now)).isFalse();
        assertThat(noted("once")).isEqualTo(1);
    }

    @Test
    @DisplayName("un événement appliqué puis relivré : la seconde fois, rien ne se relit ni ne s'écrit")
    void a_redelivered_event_is_a_duplicate() throws Exception {
        Organization engines = team(sub("dup"));
        when(stripe.subscription(sub("dup"))).thenReturn(Optional.of(active(sub("dup"), 4)));
        JsonNode event = event("dup", "customer.subscription.updated", sub("dup"));

        assertThat(webhooks.handle(event)).isEqualTo(StripeWebhookService.Outcome.APPLIED);
        assertThat(organizations.findById(engines.getId()).orElseThrow().getSeats()).isEqualTo(4);
        when(stripe.subscription(sub("dup"))).thenReturn(Optional.of(active(sub("dup"), 9)));

        assertThat(webhooks.handle(event)).isEqualTo(StripeWebhookService.Outcome.DUPLICATE);
        assertThat(organizations.findById(engines.getId()).orElseThrow().getSeats()).isEqualTo(4);
    }

    @Test
    @DisplayName("Stripe ne répond pas : rien n'est noté, et la livraison suivante de Stripe s'applique")
    void a_failed_event_can_be_delivered_again() throws Exception {
        Organization engines = team(sub("retry"));
        when(stripe.subscription(sub("retry")))
            .thenThrow(new StripeApiException("Stripe did not answer"))
            .thenReturn(Optional.of(active(sub("retry"), 7)));
        JsonNode event = event("retry", "invoice.paid", sub("retry"));

        assertThatThrownBy(() -> webhooks.handle(event)).isInstanceOf(StripeApiException.class);
        assertThat(noted("retry")).isZero();

        assertThat(webhooks.handle(event)).isEqualTo(StripeWebhookService.Outcome.APPLIED);
        assertThat(noted("retry")).isEqualTo(1);
        assertThat(organizations.findById(engines.getId()).orElseThrow().getSeats()).isEqualTo(7);
    }

    @Test
    @DisplayName("deux événements d'un même abonnement, livrés ensemble, passent l'un après l'autre")
    void two_events_of_one_subscription_take_turns() throws Exception {
        team(sub("turns"));
        AtomicInteger inFlight = new AtomicInteger();
        AtomicInteger most = new AtomicInteger();
        when(stripe.subscription(anyString())).thenAnswer(call -> {
            most.accumulateAndGet(inFlight.incrementAndGet(), Math::max);
            Thread.sleep(300);
            inFlight.decrementAndGet();
            return Optional.of(active(sub("turns"), 3));
        });
        JsonNode created = event("turns_1", "customer.subscription.created", sub("turns"));
        JsonNode updated = event("turns_2", "customer.subscription.updated", sub("turns"));
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<StripeWebhookService.Outcome> first = pool.submit(() -> { start.await(); return webhooks.handle(created); });
            Future<StripeWebhookService.Outcome> second = pool.submit(() -> { start.await(); return webhooks.handle(updated); });
            start.countDown();

            assertThat(first.get(10, TimeUnit.SECONDS)).isEqualTo(StripeWebhookService.Outcome.APPLIED);
            assertThat(second.get(10, TimeUnit.SECONDS)).isEqualTo(StripeWebhookService.Outcome.APPLIED);
        } finally {
            pool.shutdownNow();
        }
        // Le verrou de l'abonnement : jamais deux relectures à la fois, la seconde lit ce que la première a écrit.
        assertThat(most.get()).isEqualTo(1);
    }

    @Test
    @DisplayName("la même livraison deux fois à la fois : l'une s'applique, l'autre est un doublon")
    void the_same_event_twice_at_once() throws Exception {
        team(sub("twice"));
        when(stripe.subscription(anyString())).thenAnswer(call -> {
            Thread.sleep(200);
            return Optional.of(active(sub("twice"), 3));
        });
        JsonNode event = event("twice", "invoice.paid", sub("twice"));
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<StripeWebhookService.Outcome> one = pool.submit(() -> { start.await(); return webhooks.handle(event); });
            Future<StripeWebhookService.Outcome> two = pool.submit(() -> { start.await(); return webhooks.handle(event); });
            start.countDown();

            assertThat(List.of(one.get(10, TimeUnit.SECONDS), two.get(10, TimeUnit.SECONDS)))
                .containsExactlyInAnyOrder(StripeWebhookService.Outcome.APPLIED, StripeWebhookService.Outcome.DUPLICATE);
        } finally {
            pool.shutdownNow();
        }
        assertThat(noted("twice")).isEqualTo(1);
    }

    @Test
    @DisplayName("les événements reçus avant l'instant donné s'oublient, pas les autres")
    void old_events_are_forgotten() {
        events.firstTime("evt_" + run + "_old", "invoice.paid", LocalDateTime.of(2026, 1, 1, 0, 0));
        events.firstTime("evt_" + run + "_new", "invoice.paid", LocalDateTime.of(2026, 3, 1, 0, 0));

        assertThat(events.forgetBefore(LocalDateTime.of(2026, 2, 1, 0, 0))).isGreaterThanOrEqualTo(1);

        assertThat(noted("old")).isZero();
        assertThat(noted("new")).isEqualTo(1);
    }
}
