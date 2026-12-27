package com.taskforce.tf_api.modules.billing.service;

import java.time.Clock;
import java.time.LocalDateTime;
import java.util.Optional;
import java.util.Set;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.databind.JsonNode;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;

import lombok.extern.slf4j.Slf4j;

/**
 * Les webhooks de Stripe, une fois leur signature vérifiée (conception, §4.3) : chaque événement traité une fois, et
 * celui qui touche un abonnement le relit chez Stripe avant de l'écrire sur son équipe. Relu, l'abonnement dit ce qu'il
 * est à présent : l'ordre dans lequel Stripe livre ses événements ne compte pas, ni un événement manqué. La licence ne
 * naît que d'ici, jamais de la page où Stripe ramène la personne après avoir payé.
 *
 * <p>Les événements suivis : {@code checkout.session.completed}, {@code customer.subscription.created},
 * {@code .updated}, {@code .deleted}, {@code invoice.paid} et {@code invoice.payment_failed}. Les autres sont notés et
 * ignorés. Factures, reçus et relances partent de Stripe : le service n'écrit aucun de ces e-mails.</p>
 */
@Slf4j
@Service
@Profile("!desktop")
public class StripeWebhookService {

    /** Ce qu'est devenu un événement. */
    public enum Outcome {
        /** Son abonnement s'est écrit sur son équipe. */
        APPLIED,
        /** Déjà traité : rien de plus. */
        DUPLICATE,
        /** Noté sans effet : un autre événement, ou l'abonnement d'un autre produit. */
        IGNORED
    }

    static final Set<String> SUBSCRIPTION_EVENTS = Set.of(
        "checkout.session.completed",
        "customer.subscription.created",
        "customer.subscription.updated",
        "customer.subscription.deleted",
        "invoice.paid",
        "invoice.payment_failed");

    private final StripeGateway stripe;
    private final StripeEventLog events;
    private final TeamSubscriptions teams;
    private final Clock clock;

    @Autowired
    public StripeWebhookService(StripeGateway stripe, StripeEventLog events, TeamSubscriptions teams) {
        this(stripe, events, teams, Clock.systemUTC());
    }

    StripeWebhookService(StripeGateway stripe, StripeEventLog events, TeamSubscriptions teams, Clock clock) {
        this.stripe = stripe;
        this.events = events;
        this.teams = teams;
        this.clock = clock;
    }

    /**
     * Un événement vérifié. Celui d'un abonnement ne se note qu'une fois l'abonnement relu et écrit : une panne de Stripe
     * lève et la transaction s'annule, Stripe relivre ; un abonnement que Stripe ne connaît pas (une clé de l'autre mode,
     * un autre compte) n'est pas noté non plus, et l'événement renvoyé depuis le tableau de bord, une fois la clé
     * corrigée, se traite.
     */
    @Transactional
    public Outcome handle(JsonNode event) {
        String id = event.path("id").asText("");
        String type = event.path("type").asText("");
        if (id.isBlank() || type.isBlank()) {
            throw new IllegalArgumentException("Not a Stripe event");
        }
        Optional<String> subscription = subscriptionOf(type, event.path("data").path("object"));
        if (subscription.isEmpty()) {
            if (!events.firstTime(id, type, LocalDateTime.now(clock))) {
                log.debug("Stripe event {} ({}) already handled", id, type);
                return Outcome.DUPLICATE;
            }
            return Outcome.IGNORED;
        }
        events.lock(subscription.get());
        if (events.handled(id)) {
            log.debug("Stripe event {} ({}) already handled", id, type);
            return Outcome.DUPLICATE;
        }
        Optional<StripeSubscription> current = stripe.subscription(subscription.get());
        if (current.isEmpty()) {
            log.warn("Stripe event {} ({}) is about subscription {}, which Stripe does not know: not noted, send it again "
                + "once the key is the right one", id, type, subscription.get());
            return Outcome.IGNORED;
        }
        boolean applied = teams.apply(current.get(), clock.instant());
        events.firstTime(id, type, LocalDateTime.now(clock));
        return applied ? Outcome.APPLIED : Outcome.IGNORED;
    }

    /**
     * L'abonnement dont parle un événement suivi : la session d'un Checkout d'abonnement, l'abonnement lui-même, ou la
     * facture d'un abonnement (sur la facture jusqu'à la version d'API 2025-03-31, dans {@code parent} depuis).
     */
    static Optional<String> subscriptionOf(String type, JsonNode object) {
        if (!SUBSCRIPTION_EVENTS.contains(type)) {
            return Optional.empty();
        }
        if (type.startsWith("customer.subscription.")) {
            return id(object);
        }
        if (type.equals("checkout.session.completed")) {
            return "subscription".equals(object.path("mode").asText()) ? id(object.path("subscription")) : Optional.empty();
        }
        return id(object.path("subscription"))
            .or(() -> id(object.path("parent").path("subscription_details").path("subscription")));
    }

    /** L'identifiant d'un objet : écrit tel quel, ou l'objet entier quand Stripe l'a développé. */
    private static Optional<String> id(JsonNode node) {
        String id = node.isObject() ? node.path("id").asText("") : node.asText("");
        return id.isBlank() ? Optional.empty() : Optional.of(id);
    }
}
