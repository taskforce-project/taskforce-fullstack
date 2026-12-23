package com.taskforce.tf_api.modules.billing.service;

import java.time.Clock;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;

import com.taskforce.tf_api.core.event.PayerErasedEvent;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;

import lombok.extern.slf4j.Slf4j;

/**
 * Ce qui reste à effacer chez Stripe d'un compte effacé ({@code stripe_erasures}, V141) : le client Stripe de la
 * propriétaire d'une équipe, avec sa carte et son adresse, et l'abonnement qu'il payait ; la dernière page de paiement
 * que la personne avait ouverte, qui se ferme, et, payée, le client qu'elle a payé. La purge l'écrit dans sa
 * transaction ({@link PayerErasedEvent}) ; il s'efface chez Stripe aussitôt après le commit, puis à chaque reprise tant
 * que Stripe ne l'a pas fait : un Stripe qui ne répond pas, ou un service arrêté entre le commit et l'appel, ne laissent
 * plus seulement une ligne de journal.
 *
 * <p>Effacer le client retire ses cartes et arrête tout de suite ses abonnements, sans retour
 * (docs.stripe.com/api/customers/delete) ; sans client connu, l'abonnement s'arrête seul. Tant que la ligne est là,
 * l'abonnement ne se relie à aucune équipe ({@link #pending}) : l'héritière de l'équipe ne paierait pas avec la carte
 * de la personne effacée, et ne verrait pas ses factures dans le portail.</p>
 */
@Slf4j
@Component
@Profile("!desktop")
public class ErasedPayerSubscriptions {

    /** Au-delà, chaque échec est une erreur au journal : une journée de reprises sans succès demande quelqu'un. */
    static final int ALERT_AFTER = 24;

    private final StripeGateway stripe;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final Clock clock;

    @Autowired
    public ErasedPayerSubscriptions(StripeGateway stripe, JdbcTemplate jdbc, PlatformTransactionManager transactions) {
        this(stripe, jdbc, transactions, Clock.systemUTC());
    }

    ErasedPayerSubscriptions(StripeGateway stripe, JdbcTemplate jdbc, PlatformTransactionManager transactions, Clock clock) {
        this.stripe = stripe;
        this.jdbc = jdbc;
        // Une transaction à elle, même appelée après le commit de la purge, dont la transaction est finie mais encore liée.
        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.clock = clock;
    }

    /** Après le commit de la purge : l'effacement chez Stripe, tout de suite. */
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void erase(PayerErasedEvent event) {
        attempt(event.erasureId());
    }

    /** Toutes les heures : ce qui n'a pas encore pu s'effacer chez Stripe. */
    @Scheduled(initialDelayString = "${taskforce.billing.erasure-retry:PT1H}",
        fixedDelayString = "${taskforce.billing.erasure-retry:PT1H}")
    public void retry() {
        jdbc.queryForList("SELECT id FROM stripe_erasures ORDER BY id", Long.class).forEach(this::attempt);
    }

    /** Un abonnement d'un compte effacé que Stripe n'a pas encore arrêté. */
    public boolean pending(String subscriptionId) {
        return Boolean.TRUE.equals(jdbc.queryForObject(
            "SELECT EXISTS (SELECT 1 FROM stripe_erasures WHERE stripe_subscription_id = ?)", Boolean.class, subscriptionId));
    }

    /**
     * Une tentative. La ligne reste verrouillée le temps de l'appel, et une tentative déjà en cours (la reprise et le
     * commit au même moment) la laisse. Rien ne lève : un échec compte, et la reprise suivante réessaie.
     */
    void attempt(long id) {
        try {
            transaction.executeWithoutResult(status -> once(id));
        } catch (RuntimeException e) {
            log.error("Stripe erasure {} could not be tried: {}", id, e.getMessage());
        }
    }

    private void once(long id) {
        List<Erasure> found = jdbc.query("SELECT stripe_customer_id, stripe_subscription_id, stripe_checkout_session_id, "
            + "attempts FROM stripe_erasures WHERE id = ? FOR UPDATE SKIP LOCKED",
            (rs, n) -> new Erasure(rs.getString(1), rs.getString(2), rs.getString(3), rs.getInt(4)), id);
        if (found.isEmpty()) {
            return;
        }
        Erasure erasure = found.getFirst();
        try {
            if (erasure.checkout() != null) {
                close(erasure.checkout());
            }
            if (erasure.customer() != null) {
                stripe.deleteCustomer(erasure.customer());
            } else if (erasure.subscription() != null) {
                stripe.cancelNow(erasure.subscription());
            }
        } catch (RuntimeException e) {
            int attempts = erasure.attempts() + 1;
            jdbc.update("UPDATE stripe_erasures SET attempts = ?, tried_at = ? WHERE id = ?", attempts,
                LocalDateTime.now(clock), id);
            if (attempts >= ALERT_AFTER) {
                log.error("Stripe customer {} (subscription {}, Checkout session {}) of an erased account is still not "
                    + "deleted after {} attempts: delete it, and expire the session, in the Stripe dashboard ({})",
                    erasure.customer(), erasure.subscription(), erasure.checkout(), attempts, e.getMessage());
            } else {
                log.warn("Stripe customer {} (subscription {}, Checkout session {}) of an erased account could not be "
                    + "deleted yet, tried again within the hour ({})", erasure.customer(), erasure.subscription(),
                    erasure.checkout(), e.getMessage());
            }
            return;
        }
        jdbc.update("DELETE FROM stripe_erasures WHERE id = ?", id);
        log.info("Stripe customer {} (subscription {}, Checkout session {}) of an erased account deleted at Stripe",
            erasure.customer(), erasure.subscription(), erasure.checkout());
    }

    /**
     * La dernière page de paiement d'un compte effacé : ouverte, elle se ferme chez Stripe. Payée, avant la purge ou
     * pendant qu'on la fermait, le client qu'elle a payé s'efface, et ses abonnements avec lui : sa carte ne paierait plus
     * pour une équipe passée à une autre, ni pour rien. Sauf si une équipe porte encore son abonnement : la purge efface
     * ceux de l'équipe dont la personne est la propriétaire, et une équipe qui le porte encore paie par lui sans elle.
     * Une page que Stripe dit encore ouverte après l'avoir fermée est un échec, repris.
     */
    private void close(String session) {
        Optional<StripeGateway.CheckoutState> state = stripe.checkout(session);
        if (state.isPresent() && state.get().open() && !stripe.expireCheckout(session)) {
            state = stripe.checkout(session);
            if (state.isPresent() && state.get().open()) {
                throw new StripeApiException("Stripe did not close the Checkout session " + session);
            }
        }
        if (state.isEmpty() || !state.get().paid()) {
            return;
        }
        String subscription = state.get().subscriptionId();
        Integer teams = jdbc.queryForObject("SELECT count(*) FROM organizations WHERE stripe_subscription_id = ?",
            Integer.class, subscription);
        if (teams != null && teams > 0) {
            log.info("Checkout session {} of an erased account paid subscription {}, which a team still pays by: kept",
                session, subscription);
            return;
        }
        Optional<StripeSubscription> paid = stripe.subscription(subscription);
        if (paid.isPresent() && paid.get().customerId() != null) {
            stripe.deleteCustomer(paid.get().customerId());
        } else if (paid.isPresent()) {
            stripe.cancelNow(subscription);
        }
    }

    private record Erasure(String customer, String subscription, String checkout, int attempts) {
    }
}
