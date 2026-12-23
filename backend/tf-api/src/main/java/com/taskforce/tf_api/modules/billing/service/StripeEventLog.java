package com.taskforce.tf_api.modules.billing.service;

import java.time.LocalDateTime;

import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import lombok.RequiredArgsConstructor;

/**
 * Les événements de Stripe déjà traités (V141, {@code stripe_events}) et le verrou d'un abonnement. Dans la transaction
 * du webhook : un traitement qui échoue n'est pas noté, et Stripe le relivre.
 */
@Component
@Profile("!desktop")
@RequiredArgsConstructor
public class StripeEventLog {

    private final JdbcTemplate jdbc;

    /**
     * Un abonnement à la fois, jusqu'à la fin de la transaction : deux événements qui le touchent, livrés ensemble, passent
     * l'un après l'autre, et le second relit ce que le premier a écrit.
     */
    public void lock(String subscriptionId) {
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", rs -> null, "stripe:" + subscriptionId);
    }

    /**
     * Note l'événement ; faux s'il l'était déjà. Deux livraisons du même événement en même temps : la seconde attend la
     * transaction de la première, puis ne note rien.
     */
    public boolean firstTime(String eventId, String type, LocalDateTime now) {
        return jdbc.update("INSERT INTO stripe_events (id, type, received_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING",
            eventId, type, now) == 1;
    }

    /**
     * L'événement est déjà noté. Sous le verrou de son abonnement : une seconde livraison du même événement attend la
     * transaction de la première, puis le voit noté.
     */
    public boolean handled(String eventId) {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM stripe_events WHERE id = ?)",
            Boolean.class, eventId));
    }

    /** Oublie les événements reçus avant cet instant : Stripe ne les relivrera plus. */
    public int forgetBefore(LocalDateTime before) {
        return jdbc.update("DELETE FROM stripe_events WHERE received_at < ?", before);
    }
}
