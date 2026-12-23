package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.taskforce.tf_api.core.event.PayerErasedEvent;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;

/** L'abonnement d'un compte effacé, arrêté chez Stripe simulé : aucun appel réseau. */
@DisplayName("ErasedPayerSubscriptions : l'abonnement d'un compte effacé s'arrête chez Stripe")
class ErasedPayerSubscriptionsTest {

    private final StripeGateway stripe = mock(StripeGateway.class);
    private final ErasedPayerSubscriptions subscriptions = new ErasedPayerSubscriptions(stripe);

    @Test
    @DisplayName("l'abonnement s'arrête tout de suite")
    void the_subscription_stops() {
        subscriptions.stop(new PayerErasedEvent("sub_1"));

        verify(stripe).cancelNow("sub_1");
    }

    @Test
    @DisplayName("un Stripe qui ne répond pas n'annule pas la purge : le journal dit de l'arrêter à la main")
    void a_failure_does_not_undo_the_purge() {
        doThrow(new StripeApiException("Stripe did not answer")).when(stripe).cancelNow("sub_1");

        assertThatCode(() -> subscriptions.stop(new PayerErasedEvent("sub_1"))).doesNotThrowAnyException();
    }
}
