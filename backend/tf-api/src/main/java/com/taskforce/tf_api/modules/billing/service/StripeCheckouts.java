package com.taskforce.tf_api.modules.billing.service;

import java.time.LocalDateTime;
import java.util.Optional;

import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import lombok.RequiredArgsConstructor;

/**
 * La dernière page de paiement que chaque personne a ouverte (V141, {@code stripe_checkouts}), et le verrou de ses
 * demandes de paiement. Dans la transaction de {@link TeamBilling#checkout} : la page suivante ferme celle-ci d'abord.
 */
@Component
@Profile("!desktop")
@RequiredArgsConstructor
public class StripeCheckouts {

    private final JdbcTemplate jdbc;

    /**
     * Une demande de paiement à la fois pour cette personne, jusqu'à la fin de la transaction : deux demandes ensemble
     * (un double clic, deux ordinateurs) passent l'une après l'autre, et la seconde ferme la page de la première.
     */
    public void lock(Long userId) {
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", rs -> null, "checkout:" + userId);
    }

    /** La dernière page de paiement que cette personne a ouverte. */
    public Optional<String> last(Long userId) {
        return jdbc.query("SELECT session_id FROM stripe_checkouts WHERE user_id = ?",
            rs -> rs.next() ? Optional.of(rs.getString(1)) : Optional.<String>empty(), userId);
    }

    /** Retient la page que cette personne vient d'ouvrir, à la place de la précédente. */
    public void remember(Long userId, String sessionId, LocalDateTime now) {
        jdbc.update("INSERT INTO stripe_checkouts (user_id, session_id, opened_at) VALUES (?, ?, ?) "
            + "ON CONFLICT (user_id) DO UPDATE SET session_id = EXCLUDED.session_id, opened_at = EXCLUDED.opened_at",
            userId, sessionId, now);
    }
}
