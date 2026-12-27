package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import java.util.Map;
import java.util.Optional;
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
import org.slf4j.LoggerFactory;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;

import com.taskforce.tf_api.core.event.PayerErasedEvent;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;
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
            + "OR stripe_subscription_id LIKE 'sub_erase%' OR stripe_checkout_session_id LIKE 'cs_erase%'");
        jdbc.update("DELETE FROM organizations WHERE stripe_subscription_id LIKE 'sub_erase%'");
    }

    /** Une ligne écrite par la purge, validée. */
    private long erasure(String customer, String subscription) {
        return erasure(customer, subscription, null);
    }

    private long erasure(String customer, String subscription, String checkout) {
        return jdbc.queryForObject("INSERT INTO stripe_erasures (stripe_customer_id, stripe_subscription_id, "
            + "stripe_checkout_session_id, created_at) VALUES (?, ?, ?, now()) RETURNING id", Long.class, customer,
            subscription, checkout);
    }

    private static StripeSubscription paidBy(String id, String customer) {
        return new StripeSubscription(id, customer, "active", false, null, null, null, null, 2, "price_month", Map.of());
    }

    @Test
    @DisplayName("la page de paiement restée ouverte se ferme chez Stripe : plus personne ne la paie")
    void the_open_page_is_closed() {
        long id = erasure(null, null, "cs_erase_open");
        when(stripe.checkout("cs_erase_open")).thenReturn(Optional.of(new StripeGateway.CheckoutState("open", null)));
        when(stripe.expireCheckout("cs_erase_open")).thenReturn(true);

        erased.erase(new PayerErasedEvent(id));

        // La ligne n'a qu'une page : rien d'autre chez Stripe, ni client effacé ni abonnement arrêté.
        verify(stripe).checkout("cs_erase_open");
        verify(stripe).expireCheckout("cs_erase_open");
        verifyNoMoreInteractions(stripe);
        assertThat(row(id)).isNull();
    }

    @Test
    @DisplayName("une page payée, avant la purge ou pendant qu'on la fermait : le client qu'elle a payé s'efface, avec son "
        + "abonnement, puis celui de l'équipe")
    void a_paid_page_deletes_its_customer() {
        long before = erasure("cus_erase_team", "sub_erase_team", "cs_erase_paid");
        when(stripe.checkout("cs_erase_paid"))
            .thenReturn(Optional.of(new StripeGateway.CheckoutState("complete", "sub_erase_new")));
        when(stripe.subscription("sub_erase_new")).thenReturn(Optional.of(paidBy("sub_erase_new", "cus_erase_new")));
        long during = erasure(null, null, "cs_erase_race");
        when(stripe.checkout("cs_erase_race")).thenReturn(Optional.of(new StripeGateway.CheckoutState("open", null)),
            Optional.of(new StripeGateway.CheckoutState("complete", "sub_erase_race")));
        when(stripe.expireCheckout("cs_erase_race")).thenReturn(false);
        when(stripe.subscription("sub_erase_race")).thenReturn(Optional.of(paidBy("sub_erase_race", "cus_erase_race")));

        erased.erase(new PayerErasedEvent(before));
        erased.erase(new PayerErasedEvent(during));

        verify(stripe).deleteCustomer("cus_erase_new");
        verify(stripe).deleteCustomer("cus_erase_team");
        verify(stripe).deleteCustomer("cus_erase_race");
        verify(stripe, never()).expireCheckout("cs_erase_paid");
        verify(stripe, never()).cancelNow(anyString());
        assertThat(row(before)).isNull();
        assertThat(row(during)).isNull();
    }

    @Test
    @DisplayName("une page payée dont une équipe porte encore l'abonnement, celle d'une autre : rien ne s'efface chez Stripe")
    void a_paid_page_a_team_still_pays_by_stays() {
        jdbc.update("INSERT INTO organizations (uuid, name, plan, seats, paid_until, stripe_subscription_id, created_at, "
            + "updated_at) VALUES (gen_random_uuid(), 'Still paying', 'TEAM', 2, '2027-03-31', 'sub_erase_kept', now(), now())");
        long id = erasure(null, null, "cs_erase_kept");
        when(stripe.checkout("cs_erase_kept"))
            .thenReturn(Optional.of(new StripeGateway.CheckoutState("complete", "sub_erase_kept")));

        erased.erase(new PayerErasedEvent(id));

        verify(stripe, never()).subscription(anyString());
        verify(stripe, never()).deleteCustomer(anyString());
        verify(stripe, never()).cancelNow(anyString());
        assertThat(row(id)).isNull();
    }

    @Test
    @DisplayName("une journée d'échecs (24 tentatives) : chaque échec devient une erreur au journal, qui dit quoi faire")
    void a_day_of_failures_is_an_error() {
        long id = erasure("cus_erase_stuck_day", "sub_erase_stuck_day");
        jdbc.update("UPDATE stripe_erasures SET attempts = 23 WHERE id = ?", id);
        doThrow(new StripeApiException("Stripe did not answer")).when(stripe).deleteCustomer("cus_erase_stuck_day");
        // Le niveau se lit sur l'événement du journal : la console de l'application ne l'écrit pas.
        Logger logger = (Logger) LoggerFactory.getLogger(ErasedPayerSubscriptions.class);
        ListAppender<ILoggingEvent> logs = new ListAppender<>();
        logs.start();
        logger.addAppender(logs);
        try {
            erased.erase(new PayerErasedEvent(id));
        } finally {
            logger.detachAppender(logs);
        }

        assertThat(row(id)).containsEntry("attempts", 24);
        assertThat(logs.list).anySatisfy(line -> {
            assertThat(line.getLevel()).isEqualTo(Level.ERROR);
            assertThat(line.getFormattedMessage()).contains("cus_erase_stuck_day")
                .contains("is still not deleted after 24 attempts");
        });
    }

    @Test
    @DisplayName("une page que Stripe dit encore ouverte après l'avoir fermée : la ligne reste, et la reprise réessaie")
    void a_page_still_open_is_tried_again() {
        long id = erasure(null, null, "cs_erase_stuck");
        when(stripe.checkout("cs_erase_stuck")).thenReturn(Optional.of(new StripeGateway.CheckoutState("open", null)));
        when(stripe.expireCheckout("cs_erase_stuck")).thenReturn(false);

        erased.erase(new PayerErasedEvent(id));

        assertThat(row(id)).containsEntry("attempts", 1);
        verify(stripe, never()).deleteCustomer(anyString());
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
