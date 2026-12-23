package com.taskforce.tf_api.modules.billing.service;

import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

import com.taskforce.tf_api.core.event.PayerErasedEvent;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * L'abonnement d'une personne dont le compte a été effacé s'arrête chez Stripe, tout de suite et sans prorata : plus aucun
 * paiement ne part de sa carte. Après le commit de la purge, comme la suppression de son identité dans Keycloak : un
 * Stripe qui ne répond pas n'annule pas la purge, et le journal dit d'arrêter l'abonnement dans le tableau de bord.
 */
@Slf4j
@Component
@Profile("!desktop")
@RequiredArgsConstructor
public class ErasedPayerSubscriptions {

    private final StripeGateway stripe;

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void stop(PayerErasedEvent event) {
        try {
            stripe.cancelNow(event.stripeSubscriptionId());
            log.info("Stripe subscription {} stopped: the account that paid it was erased", event.stripeSubscriptionId());
        } catch (RuntimeException e) {
            log.error("Stripe subscription {} of an erased account could not be stopped: cancel it in the Stripe dashboard "
                + "({})", event.stripeSubscriptionId(), e.getMessage());
        }
    }
}
