package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.taskforce.tf_api.core.event.PayerErasedEvent;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Ce qu'un compte effacé laisse à effacer chez Stripe simulé, contre un <b>vrai Postgres</b> (V141) : aucun appel réseau.
 * Hors de la transaction de l'essai, comme après le commit d'une purge ; chaque essai efface ses lignes.
 */
@Import(ErasedPayerSubscriptions.class)
@Transactional(propagation = Propagation.NOT_SUPPORTED)
@DisplayName("ErasedPayerSubscriptions : le client Stripe d'un compte effacé s'efface chez Stripe, repris jusqu'au succès")
class ErasedPayerSubscriptionsTest extends AbstractIntegrationTest {

    @Autowired private ErasedPayerSubscriptions erased;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactions;

    @MockitoBean private StripeGateway stripe;

    @AfterEach
    void forget() {
        jdbc.update("DELETE FROM stripe_erasures WHERE stripe_customer_id LIKE 'cus_erase%' "
            + "OR stripe_subscription_id LIKE 'sub_erase%'");
    }

    /** Une ligne écrite par la purge, validée. */
    private long erasure(String customer, String subscription) {
        return jdbc.queryForObject("INSERT INTO stripe_erasures (stripe_customer_id, stripe_subscription_id, created_at) "
            + "VALUES (?, ?, now()) RETURNING id", Long.class, customer, subscription);
    }

    private Map<String, Object> row(long id) {
        return jdbc.queryForList("SELECT attempts, tried_at FROM stripe_erasures WHERE id = ?", id).stream().findFirst()
            .orElse(null);
    }

    @Test
    @DisplayName("après le commit de la purge, le client s'efface chez Stripe (ses cartes, ses abonnements), et la ligne avec")
    void the_customer_is_deleted() {
        long id = erasure("cus_erase_1", "sub_erase_1");
        assertThat(erased.pending("sub_erase_1")).isTrue();

        erased.erase(new PayerErasedEvent(id));

        verify(stripe).deleteCustomer("cus_erase_1");
        verify(stripe, never()).cancelNow(anyString());
        assertThat(row(id)).isNull();
        assertThat(erased.pending("sub_erase_1")).isFalse();
    }

    @Test
    @DisplayName("sans client connu, l'abonnement s'arrête seul")
    void without_a_customer_the_subscription_stops() {
        long id = erasure(null, "sub_erase_alone");

        erased.erase(new PayerErasedEvent(id));

        verify(stripe).cancelNow("sub_erase_alone");
        assertThat(row(id)).isNull();
    }

    @Test
    @DisplayName("un Stripe qui ne répond pas n'annule rien : la ligne reste, compte l'échec, et la reprise suivante l'efface")
    void a_failure_is_tried_again() {
        long id = erasure("cus_erase_down", "sub_erase_down");
        doThrow(new StripeApiException("Stripe did not answer")).when(stripe).deleteCustomer("cus_erase_down");

        assertThatCode(() -> erased.erase(new PayerErasedEvent(id))).doesNotThrowAnyException();

        assertThat(row(id)).containsEntry("attempts", 1).extractingByKey("tried_at").isNotNull();
        assertThat(erased.pending("sub_erase_down")).isTrue();

        doNothing().when(stripe).deleteCustomer("cus_erase_down");
        erased.retry();

        assertThat(row(id)).isNull();
        assertThat(erased.pending("sub_erase_down")).isFalse();
    }

    @Test
    @DisplayName("une tentative déjà en cours sur la même ligne la laisse : un seul appel à Stripe à la fois")
    void one_attempt_at_a_time() throws Exception {
        long id = erasure("cus_erase_busy", null);
        TransactionTemplate other = new TransactionTemplate(transactions);
        CountDownLatch held = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<?> holder = pool.submit(() -> other.executeWithoutResult(status -> {
                jdbc.query("SELECT id FROM stripe_erasures WHERE id = ? FOR UPDATE", rs -> null, id);
                held.countDown();
                try {
                    release.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }));
            assertThat(held.await(10, TimeUnit.SECONDS)).isTrue();

            erased.attempt(id);

            verify(stripe, never()).deleteCustomer(anyString());
            release.countDown();
            holder.get(10, TimeUnit.SECONDS);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        assertThat(row(id)).containsEntry("attempts", 0);
    }
}
