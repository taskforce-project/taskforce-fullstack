package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.jpa.test.autoconfigure.TestEntityManager;
import org.springframework.context.annotation.Import;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.modules.billing.stripe.BillingInterval;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;
import com.taskforce.tf_api.modules.licensing.domain.Organization;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationMember;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationPlan;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationMemberRepository;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationRepository;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Un abonnement Stripe qui s'écrit sur son équipe, contre un <b>vrai Postgres</b> (V141) : la colonne de chaque donnée,
 * l'unicité des identifiants de Stripe, et l'équipe que chaque abonnement trouve, ou qu'il crée.
 */
@Import({TeamSubscriptions.class, ErasedPayerSubscriptions.class})
@ExtendWith(OutputCaptureExtension.class)
@DisplayName("TeamSubscriptions : l'abonnement et son équipe (intégration Postgres)")
class TeamSubscriptionsIntegrationTest extends AbstractIntegrationTest {

    private static final Instant NOW = Instant.parse("2026-03-10T12:00:00Z");
    private static final Instant START = Instant.parse("2026-03-01T00:00:00Z");
    private static final Instant END = Instant.parse("2026-04-01T00:00:00Z");

    @Autowired private TeamSubscriptions teams;
    @Autowired private OrganizationRepository organizations;
    @Autowired private OrganizationMemberRepository members;
    @Autowired private UserRepository users;
    @Autowired private TestEntityManager entities;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactions;

    @MockitoBean private StripeGateway stripe;

    private User ada;

    @BeforeEach
    void seed() {
        ada = users.save(User.builder().keycloakId("kc-ada-bill").email("ada-bill@it.dev").displayName("Ada").isActive(true).build());
    }

    private Organization team(String name, OrganizationPlan plan, String subscriptionId, String status) {
        return entities.persistFlushFind(Organization.builder().uuid(UUID.randomUUID()).name(name).plan(plan).seats(2)
            .paidUntil(LocalDateTime.of(2026, 3, 31, 0, 0)).stripeSubscriptionId(subscriptionId).subscriptionStatus(status)
            .build());
    }

    /** Le même abonnement, d'un prix à l'année. */
    private static StripeSubscription yearly(StripeSubscription s) {
        return new StripeSubscription(s.id(), s.customerId(), s.status(), s.cancelAtPeriodEnd(), s.cancelAt(), s.endedAt(),
            s.periodStart(), s.periodEnd(), s.quantity(), s.priceId(), s.metadata(), BillingInterval.YEAR);
    }

    private void join(Organization team, User user, OrganizationRole role) {
        members.saveAndFlush(OrganizationMember.builder().organization(team).user(user).role(role).build());
    }

    private static StripeSubscription subscription(String id, String status, int seats, Map<String, String> metadata) {
        return new StripeSubscription(id, "cus_" + id, status, false, null, status.equals("canceled") ? NOW : null, START,
            END, seats, "price_month", metadata);
    }

    private Organization reread(Organization team) {
        entities.flush();
        entities.clear();
        return organizations.findById(team.getId()).orElseThrow();
    }

    @Test
    @DisplayName("un abonnement connu s'écrit sur son équipe : l'offre, les sièges, la fin, le renouvellement, les identifiants")
    void a_known_subscription_writes_its_team() {
        Organization engines = team("Engines", OrganizationPlan.TEAM, "sub_known", "past_due");

        assertThat(teams.apply(yearly(subscription("sub_known", "active", 5, Map.of())), NOW)).isTrue();

        Organization written = reread(engines);
        assertThat(written.getPlan()).isEqualTo(OrganizationPlan.TEAM);
        assertThat(written.getSeats()).isEqualTo(5);
        assertThat(written.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 4, 8, 0, 0));
        assertThat(written.getRenewsAt()).isEqualTo(LocalDateTime.of(2026, 4, 1, 0, 0));
        assertThat(written.getSubscriptionStatus()).isEqualTo("active");
        assertThat(written.getStripeCustomerId()).isEqualTo("cus_sub_known");
        assertThat(written.getSubscriptionInterval()).isEqualTo("YEAR");
        assertThat(written.renews()).isTrue();
        assertThat(written.paymentFailed()).isFalse();
    }

    @Test
    @DisplayName("l'équipe nommée au Checkout prend son premier abonnement : son essai devient l'offre Équipe")
    void the_team_named_at_checkout_takes_it() {
        Organization trial = team("Trial team", OrganizationPlan.TRIAL, null, null);

        assertThat(teams.apply(subscription("sub_first", "active", 3,
            Map.of(StripeSubscription.ORGANIZATION, trial.getUuid().toString())), NOW)).isTrue();

        Organization written = reread(trial);
        assertThat(written.getPlan()).isEqualTo(OrganizationPlan.TEAM);
        assertThat(written.getStripeSubscriptionId()).isEqualTo("sub_first");
        assertThat(written.getSeats()).isEqualTo(3);
    }

    @Test
    @DisplayName("payé pendant l'essai qui court, l'abonnement est en essai (trialing) jusqu'à sa fin : l'équipe le prend, "
        + "et passe à l'offre Équipe")
    void a_trialing_subscription_takes_its_team() {
        Organization trial = team("Trial team", OrganizationPlan.TRIAL, null, null);

        assertThat(teams.apply(subscription("sub_trialing", "trialing", 2,
            Map.of(StripeSubscription.ORGANIZATION, trial.getUuid().toString())), NOW)).isTrue();

        Organization written = reread(trial);
        assertThat(written.getPlan()).isEqualTo(OrganizationPlan.TEAM);
        assertThat(written.getStripeSubscriptionId()).isEqualTo("sub_trialing");
        assertThat(written.getSubscriptionStatus()).isEqualTo("trialing");
        assertThat(written.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 4, 8, 0, 0));
        assertThat(written.getRenewsAt()).isEqualTo(LocalDateTime.of(2026, 4, 1, 0, 0));
        assertThat(written.hasRunningSubscription()).isTrue();
        verify(stripe, never()).cancelNow(anyString());
    }

    @Test
    @DisplayName("un événement d'un abonnement déjà fini qui nomme une équipe sans abonnement ne la relie pas")
    void an_ended_subscription_does_not_link_its_team() {
        Organization granted = team("Granted", OrganizationPlan.GRANTED, null, null);

        assertThat(teams.apply(subscription("sub_ended_named", "canceled", 2,
            Map.of(StripeSubscription.ORGANIZATION, granted.getUuid().toString())), NOW)).isFalse();

        Organization after = reread(granted);
        assertThat(after.getPlan()).isEqualTo(OrganizationPlan.GRANTED);
        assertThat(after.getStripeSubscriptionId()).isNull();
        assertThat(after.getStripeCustomerId()).isNull();
        assertThat(after.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 31, 0, 0));
    }

    @Test
    @DisplayName("un nouvel abonnement qui doit déjà un paiement a sa propre grâce : la fin plus proche d'un autre ne reste pas")
    void a_new_owing_subscription_has_its_own_grace() {
        Organization owing = team("Owing", OrganizationPlan.TEAM, null, "past_due");
        owing.setPaidUntil(LocalDateTime.of(2026, 3, 5, 0, 0));
        entities.flush();

        assertThat(teams.apply(subscription("sub_new_owing", "past_due", 2,
            Map.of(StripeSubscription.ORGANIZATION, owing.getUuid().toString())), NOW)).isTrue();

        // Quatorze jours depuis le début de sa période impayée, et non la fin que l'équipe avait avant lui.
        assertThat(reread(owing).getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 15, 0, 0));
    }

    @Test
    @DisplayName("une équipe qui paie déjà ne prend pas un second abonnement ; une équipe dont l'abonnement a fini, si")
    void one_running_subscription_per_team() {
        Organization paying = team("Paying", OrganizationPlan.TEAM, "sub_running", "active");
        Organization ended = team("Ended", OrganizationPlan.TEAM, "sub_old", "canceled");

        assertThat(teams.apply(subscription("sub_second", "active", 4,
            Map.of(StripeSubscription.ORGANIZATION, paying.getUuid().toString())), NOW)).isFalse();
        assertThat(teams.apply(subscription("sub_again", "active", 4,
            Map.of(StripeSubscription.ORGANIZATION, ended.getUuid().toString())), NOW)).isTrue();

        assertThat(reread(paying).getStripeSubscriptionId()).isEqualTo("sub_running");
        assertThat(reread(paying).getSeats()).isEqualTo(2);
        assertThat(reread(ended).getStripeSubscriptionId()).isEqualTo("sub_again");
        assertThat(reread(ended).getSubscriptionStatus()).isEqualTo("active");
        // Le second ne prélève plus : il s'arrête chez Stripe ; celui que l'équipe a pris court.
        verify(stripe).cancelNow("sub_second");
        verify(stripe, never()).cancelNow("sub_again");
    }

    @Test
    @DisplayName("l'abonnement d'un compte effacé que Stripe n'a pas encore arrêté ne revient pas sur l'équipe qu'il payait")
    void an_erased_payers_subscription_does_not_come_back() {
        // La purge a effacé les identifiants de l'équipe passée à l'héritier, et noté le client à effacer chez Stripe ;
        // l'effacement n'a pas encore pu se faire, et le renouvellement arrive.
        Organization handed = team("Handed over", OrganizationPlan.TEAM, null, null);
        jdbc.update("INSERT INTO stripe_erasures (stripe_customer_id, stripe_subscription_id, created_at) "
            + "VALUES ('cus_sub_erased', 'sub_erased', now())");

        assertThat(teams.apply(subscription("sub_erased", "active", 2,
            Map.of(StripeSubscription.ORGANIZATION, handed.getUuid().toString())), NOW)).isFalse();

        Organization after = reread(handed);
        assertThat(after.getStripeSubscriptionId()).isNull();
        assertThat(after.getStripeCustomerId()).isNull();
        assertThat(after.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 31, 0, 0));
        // Son arrêt est l'affaire de l'effacement qui reprend : pas d'appel ici.
        verify(stripe, never()).cancelNow(anyString());
    }

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    @DisplayName("un renouvellement pendant la purge de la payeuse l'attend, et ne rend pas ses identifiants à l'équipe")
    void a_renewal_during_the_purge_waits_for_it() throws Exception {
        TransactionTemplate committed = new TransactionTemplate(transactions);
        UUID uuid = UUID.randomUUID();
        Long id = committed.execute(status -> organizations.save(Organization.builder().uuid(uuid).name("Race")
            .plan(OrganizationPlan.TEAM).seats(2).paidUntil(LocalDateTime.of(2026, 3, 31, 0, 0))
            .stripeCustomerId("cus_sub_race").stripeSubscriptionId("sub_race").subscriptionStatus("active").build()).getId());
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            // La purge, comme GdprService la fait : l'équipe verrouillée, ses identifiants effacés, le client à effacer.
            Future<?> purge = pool.submit(() -> committed.executeWithoutResult(status -> {
                jdbc.query("SELECT id FROM organizations WHERE id = ? FOR UPDATE", rs -> null, id);
                locked.countDown();
                try {
                    release.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                jdbc.update("UPDATE organizations SET stripe_customer_id = NULL, stripe_subscription_id = NULL, "
                    + "subscription_status = NULL WHERE id = ?", id);
                jdbc.update("INSERT INTO stripe_erasures (stripe_customer_id, stripe_subscription_id, created_at) "
                    + "VALUES ('cus_sub_race', 'sub_race', now())");
            }));
            assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();
            // Le webhook du renouvellement, relu chez Stripe pendant ce temps.
            Future<Boolean> renewal = pool.submit(() -> teams.apply(subscription("sub_race", "active", 2,
                Map.of(StripeSubscription.ORGANIZATION, uuid.toString())), NOW));
            Thread.sleep(500);
            assertThat(renewal.isDone()).as("the renewal waits for the purge").isFalse();

            release.countDown();
            purge.get(10, TimeUnit.SECONDS);

            assertThat(renewal.get(10, TimeUnit.SECONDS)).isFalse();
            assertThat(jdbc.queryForMap("SELECT stripe_customer_id, stripe_subscription_id FROM organizations WHERE id = ?", id))
                .containsEntry("stripe_customer_id", null).containsEntry("stripe_subscription_id", null);
        } finally {
            release.countDown();
            pool.shutdownNow();
            // Hors transaction, tout ce que cet essai a écrit est validé, la personne du @BeforeEach comprise.
            committed.executeWithoutResult(status -> {
                jdbc.update("DELETE FROM stripe_erasures WHERE stripe_subscription_id = 'sub_race'");
                jdbc.update("DELETE FROM organizations WHERE id = ?", id);
                jdbc.update("DELETE FROM users WHERE id = ?", ada.getId());
            });
        }
    }

    @Test
    @DisplayName("la personne qui paie sans équipe la crée en payant, à son nom, et en est la propriétaire")
    void the_payer_creates_her_team() {
        long before = organizations.count();
        assertThat(teams.apply(subscription("sub_new", "active", 2,
            Map.of(StripeSubscription.OWNER, ada.getKeycloakId(), StripeSubscription.TEAM, "  Analytical Engines ")), NOW))
            .isTrue();

        assertThat(members.findWithOrganizationByUserId(ada.getId())).hasValueSatisfying(member -> {
            assertThat(member.getRole()).isEqualTo(OrganizationRole.OWNER);
            Organization created = member.getOrganization();
            assertThat(created.getName()).isEqualTo("Analytical Engines");
            assertThat(created.getPlan()).isEqualTo(OrganizationPlan.TEAM);
            assertThat(created.getSeats()).isEqualTo(2);
            assertThat(created.getStripeSubscriptionId()).isEqualTo("sub_new");
            assertThat(created.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 4, 8, 0, 0));
        });
        // Le webhook suivant du même abonnement la retrouve : pas de seconde équipe.
        assertThat(teams.apply(subscription("sub_new", "active", 3, Map.of(StripeSubscription.OWNER,
            ada.getKeycloakId())), NOW)).isTrue();
        assertThat(organizations.findByStripeSubscriptionId("sub_new")).hasValueSatisfying(team ->
            assertThat(team.getSeats()).isEqualTo(3));
        assertThat(organizations.count()).isEqualTo(before + 1);
    }

    @Test
    @DisplayName("une équipe créée sans nom donné s'appelle « Team » ; un nom trop long est coupé à 120 caractères")
    void the_name_of_a_created_team() {
        assertThat(TeamSubscriptions.name(null)).isEqualTo("Team");
        assertThat(TeamSubscriptions.name("   ")).isEqualTo("Team");
        assertThat(TeamSubscriptions.name("x".repeat(130))).hasSize(120);
    }

    @Test
    @DisplayName("la personne a une équipe depuis, dont elle est la propriétaire, sans abonnement : l'abonnement va à celle-ci")
    void the_payer_team_since_takes_it() {
        Organization granted = team("Granted", OrganizationPlan.GRANTED, null, null);
        join(granted, ada, OrganizationRole.OWNER);
        long before = organizations.count();

        assertThat(teams.apply(subscription("sub_owner_since", "active", 6,
            Map.of(StripeSubscription.OWNER, ada.getKeycloakId(), StripeSubscription.TEAM, "Another name")), NOW)).isTrue();

        Organization written = reread(granted);
        assertThat(written.getStripeSubscriptionId()).isEqualTo("sub_owner_since");
        assertThat(written.getName()).isEqualTo("Granted");
        assertThat(organizations.count()).isEqualTo(before);
    }

    @Test
    @DisplayName("admin depuis de l'équipe d'une autre : seule la propriétaire paie, l'abonnement s'arrête chez Stripe")
    void an_admin_does_not_pay_for_the_team() {
        Organization others = team("Others", OrganizationPlan.GRANTED, null, null);
        join(others, ada, OrganizationRole.ADMIN);
        long before = organizations.count();

        assertThat(teams.apply(subscription("sub_admin", "active", 6,
            Map.of(StripeSubscription.OWNER, ada.getKeycloakId(), StripeSubscription.TEAM, "Another name")), NOW)).isFalse();

        assertThat(reread(others).getStripeSubscriptionId()).isNull();
        assertThat(organizations.count()).isEqualTo(before);
        verify(stripe).cancelNow("sub_admin");
    }

    @Test
    @DisplayName("membre d'une équipe sans la gérer, ou compte purgé : l'abonnement n'est relié à rien")
    void a_member_or_a_purged_account_links_nothing() {
        Organization other = team("Other", OrganizationPlan.TRIAL, null, null);
        join(other, ada, OrganizationRole.MEMBER);
        User gone = users.save(User.builder().keycloakId("kc-gone-bill").email(User.purgedEmail(99_001L))
            .displayName("Deleted").isActive(false).build());
        long before = organizations.count();

        assertThat(teams.apply(subscription("sub_member", "active", 2,
            Map.of(StripeSubscription.OWNER, ada.getKeycloakId())), NOW)).isFalse();
        assertThat(teams.apply(subscription("sub_gone", "active", 2,
            Map.of(StripeSubscription.OWNER, gone.getKeycloakId())), NOW)).isFalse();
        assertThat(teams.apply(subscription("sub_nobody", "active", 2,
            Map.of(StripeSubscription.OWNER, "kc-nobody")), NOW)).isFalse();

        assertThat(reread(other).getStripeSubscriptionId()).isNull();
        assertThat(organizations.count()).isEqualTo(before);
        // Payés depuis un Checkout du service, sans équipe pour les prendre : arrêtés chez Stripe. Celui du compte purgé
        // s'arrête avec son client, qui s'efface : la carte et l'adresse que la page lui a données ne restent pas.
        verify(stripe).cancelNow("sub_member");
        verify(stripe).deleteCustomer("cus_sub_gone");
        verify(stripe, never()).cancelNow("sub_gone");
        verify(stripe).cancelNow("sub_nobody");
        verify(stripe, never()).deleteCustomer("cus_sub_nobody");
    }

    @Test
    @DisplayName("l'équipe nommée prend l'abonnement que sa propriétaire a payé, pas celui d'une personne qui ne l'est pas, ou "
        + "plus ; et la page d'une équipe ne crée pas d'équipe à la place")
    void the_named_team_takes_only_what_its_owner_paid() {
        Organization owned = team("Owned", OrganizationPlan.TRIAL, null, null);
        join(owned, ada, OrganizationRole.OWNER);
        User bob = users.save(User.builder().keycloakId("kc-bob-bill").email("bob-bill@it.dev").displayName("Bob")
            .isActive(true).build());
        Organization bobs = team("Bob's", OrganizationPlan.TRIAL, null, null);
        join(bobs, bob, OrganizationRole.OWNER);
        User carol = users.save(User.builder().keycloakId("kc-carol-bill").email("carol-bill@it.dev").displayName("Carol")
            .isActive(true).build());
        long before = organizations.count();

        assertThat(teams.apply(subscription("sub_by_owner", "active", 2, Map.of(StripeSubscription.ORGANIZATION,
            owned.getUuid().toString(), StripeSubscription.OWNER, ada.getKeycloakId())), NOW)).isTrue();
        // Ada paie la page de l'équipe de Bob, et Carol, sans équipe, celle d'une équipe qu'elle n'a plus.
        assertThat(teams.apply(subscription("sub_not_owner", "active", 2, Map.of(StripeSubscription.ORGANIZATION,
            bobs.getUuid().toString(), StripeSubscription.OWNER, ada.getKeycloakId())), NOW)).isFalse();
        assertThat(teams.apply(subscription("sub_no_longer", "active", 2, Map.of(StripeSubscription.ORGANIZATION,
            bobs.getUuid().toString(), StripeSubscription.OWNER, carol.getKeycloakId())), NOW)).isFalse();

        assertThat(reread(owned).getStripeSubscriptionId()).isEqualTo("sub_by_owner");
        assertThat(reread(bobs).getStripeSubscriptionId()).isNull();
        assertThat(organizations.count()).isEqualTo(before);
        verify(stripe).cancelNow("sub_not_owner");
        verify(stripe).cancelNow("sub_no_longer");
        verify(stripe, never()).cancelNow("sub_by_owner");
        verify(stripe, never()).deleteCustomer(anyString());
    }

    @Test
    @DisplayName("la page d'une équipe payée après l'effacement de sa propriétaire : l'héritière ne la prend pas, et le client "
        + "que la page a créé s'efface chez Stripe, avec l'abonnement")
    void a_page_paid_after_the_purge_goes_to_no_heir() {
        Organization handed = team("Handed over", OrganizationPlan.TRIAL, null, null);
        User heir = users.save(User.builder().keycloakId("kc-heir-bill").email("heir-bill@it.dev").displayName("Heir")
            .isActive(true).build());
        join(handed, heir, OrganizationRole.OWNER);
        User erased = users.save(User.builder().keycloakId("kc-erased-bill").email(User.purgedEmail(99_002L))
            .displayName("Deleted").isActive(false).build());

        assertThat(teams.apply(subscription("sub_after_purge", "active", 2, Map.of(StripeSubscription.ORGANIZATION,
            handed.getUuid().toString(), StripeSubscription.OWNER, erased.getKeycloakId())), NOW)).isFalse();

        Organization after = reread(handed);
        assertThat(after.getStripeSubscriptionId()).isNull();
        assertThat(after.getStripeCustomerId()).isNull();
        assertThat(after.getPlan()).isEqualTo(OrganizationPlan.TRIAL);
        verify(stripe).deleteCustomer("cus_sub_after_purge");
        verify(stripe, never()).cancelNow(anyString());
    }

    @Test
    @DisplayName("l'équipe nommée au Checkout n'existe plus : son abonnement payé s'arrête chez Stripe")
    void a_paid_subscription_for_a_team_that_is_gone() {
        assertThat(teams.apply(subscription("sub_orphan", "active", 2,
            Map.of(StripeSubscription.ORGANIZATION, UUID.randomUUID().toString())), NOW)).isFalse();

        verify(stripe).cancelNow("sub_orphan");
    }

    @Test
    @DisplayName("un abonnement d'un autre produit, ou un abonnement arrêté jamais relié : rien n'est créé")
    void foreign_or_ended_subscriptions_create_nothing() {
        long before = organizations.count();
        assertThat(teams.apply(subscription("sub_foreign", "active", 1, Map.of()), NOW)).isFalse();
        assertThat(teams.apply(subscription("sub_ended", "canceled", 2,
            Map.of(StripeSubscription.OWNER, ada.getKeycloakId())), NOW)).isFalse();
        assertThat(teams.apply(subscription("sub_bad", "active", 2,
            Map.of(StripeSubscription.ORGANIZATION, "not-a-uuid")), NOW)).isFalse();

        assertThat(organizations.count()).isEqualTo(before);
        // Ni un autre produit, ni un abonnement déjà arrêté, ni des métadonnées qu'aucun Checkout du service n'écrit.
        verify(stripe, never()).cancelNow(anyString());
    }

    @Test
    @DisplayName("arrêté : l'équipe garde son offre jusqu'à la date d'arrêt, sans renouvellement")
    void a_cancelled_subscription_ends_its_team() {
        Organization engines = team("Engines", OrganizationPlan.TEAM, "sub_end", "active");

        assertThat(teams.apply(subscription("sub_end", "canceled", 5, Map.of()), NOW)).isTrue();

        Organization written = reread(engines);
        assertThat(written.getPlan()).isEqualTo(OrganizationPlan.TEAM);
        assertThat(written.getSeats()).isEqualTo(2);
        assertThat(written.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 10, 12, 0));
        assertThat(written.getRenewsAt()).isNull();
        assertThat(written.getSubscriptionStatus()).isEqualTo("canceled");
        assertThat(written.hasRunningSubscription()).isFalse();
    }

    @Test
    @DisplayName("un paiement échoué : le statut le dit, la fin arrive quatorze jours après le début de la période")
    void a_failed_payment_is_written() {
        Organization engines = team("Engines", OrganizationPlan.TEAM, "sub_late", "active");

        assertThat(teams.apply(subscription("sub_late", "past_due", 2, Map.of()), NOW)).isTrue();

        Organization written = reread(engines);
        assertThat(written.paymentFailed()).isTrue();
        assertThat(written.renews()).isFalse();
        assertThat(written.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 15, 0, 0));
    }

    @Test
    @DisplayName("des périodes impayées de suite ne regagnent aucun jour : une seule grâce de quatorze jours, puis fini")
    void unpaid_periods_regain_no_days() {
        Organization engines = team("Engines", OrganizationPlan.TEAM, "sub_owing", "active");
        Instant april = Instant.parse("2026-04-01T00:00:00Z");
        Instant may = Instant.parse("2026-05-01T00:00:00Z");
        Instant june = Instant.parse("2026-06-01T00:00:00Z");

        // Le renouvellement du 1er mars échoue : quatorze jours, jusqu'au 15 mars.
        assertThat(teams.apply(subscription("sub_owing", "past_due", 2, Map.of()), NOW)).isTrue();
        assertThat(reread(engines).getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 15, 0, 0));
        // Stripe ouvre avril, puis mai, toujours impayés : la fin ne recule pas.
        assertThat(teams.apply(period("sub_owing", "past_due", april, may), april.plusSeconds(60))).isTrue();
        assertThat(reread(engines).getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 15, 0, 0));
        assertThat(teams.apply(period("sub_owing", "past_due", may, june), may.plusSeconds(60))).isTrue();
        assertThat(reread(engines).getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 15, 0, 0));
        // Les relances épuisées : fini, sans rendre de jours non plus.
        assertThat(teams.apply(period("sub_owing", "unpaid", may, june), may.plusSeconds(120))).isTrue();
        Organization written = reread(engines);
        assertThat(written.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 15, 0, 0));
        assertThat(written.activeAt(LocalDateTime.of(2026, 5, 1, 0, 2))).isFalse();

        // Un paiement qui passe le remet à « il se renouvelle » : la période payée compte.
        assertThat(teams.apply(period("sub_owing", "active", may, june), may.plusSeconds(180))).isTrue();
        assertThat(reread(engines).getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 6, 8, 0, 0));
    }

    private static StripeSubscription period(String id, String status, Instant start, Instant end) {
        return new StripeSubscription(id, "cus_" + id, status, false, null, null, start, end, 2, "price_month", Map.of());
    }

    @Test
    @DisplayName("pas encore commencé : seul le statut s'écrit, l'offre et sa fin ne bougent pas")
    void an_incomplete_subscription_writes_its_status_only() {
        Organization engines = team("Engines", OrganizationPlan.TRIAL, "sub_wait", null);

        assertThat(teams.apply(subscription("sub_wait", "incomplete", 9, Map.of()), NOW)).isTrue();

        Organization written = reread(engines);
        assertThat(written.getPlan()).isEqualTo(OrganizationPlan.TRIAL);
        assertThat(written.getSeats()).isEqualTo(2);
        assertThat(written.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 3, 31, 0, 0));
        assertThat(written.getSubscriptionStatus()).isEqualTo("incomplete");
    }

    @Test
    @DisplayName("un abonnement, un client : deux équipes ne portent pas le même identifiant de Stripe")
    void stripe_identifiers_are_unique() {
        team("First", OrganizationPlan.TEAM, "sub_same", "active");

        assertThatThrownBy(() -> organizations.saveAndFlush(Organization.builder().uuid(UUID.randomUUID()).name("Second")
            .plan(OrganizationPlan.TEAM).seats(2).paidUntil(LocalDateTime.of(2026, 3, 31, 0, 0))
            .stripeSubscriptionId("sub_same").build()))
            .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    @DisplayName("une quantité baissée dans le tableau de bord ne descend pas sous le minimum, et le journal dit qu'il manque des "
        + "sièges")
    void the_seats_never_go_below_the_minimum(CapturedOutput output) {
        Organization engines = team("Engines", OrganizationPlan.TEAM, "sub_low", "active");
        join(engines, ada, OrganizationRole.OWNER);
        join(engines, users.save(User.builder().keycloakId("kc-bo-bill").email("bo-bill@it.dev").displayName("Bo")
            .isActive(true).build()), OrganizationRole.MEMBER);
        join(engines, users.save(User.builder().keycloakId("kc-cy-bill").email("cy-bill@it.dev").displayName("Cy")
            .isActive(true).build()), OrganizationRole.MEMBER);

        assertThat(teams.apply(subscription("sub_low", "active", 1, Map.of()), NOW)).isTrue();

        assertThat(reread(engines).getSeats()).isEqualTo(TeamBilling.MIN_SEATS);
        assertThat(output.getOut()).contains("has 3 people for 2 seats (subscription sub_low)");
    }

    @Test
    @DisplayName("autant de sièges que de personnes : rien au journal")
    void enough_seats_say_nothing(CapturedOutput output) {
        Organization engines = team("Engines", OrganizationPlan.TEAM, "sub_enough", "active");
        join(engines, ada, OrganizationRole.OWNER);
        join(engines, users.save(User.builder().keycloakId("kc-di-bill").email("di-bill@it.dev").displayName("Di")
            .isActive(true).build()), OrganizationRole.MEMBER);

        assertThat(teams.apply(subscription("sub_enough", "active", 2, Map.of()), NOW)).isTrue();

        assertThat(reread(engines).getSeats()).isEqualTo(2);
        assertThat(output.getOut()).doesNotContain("people for");
    }

    @Test
    @DisplayName("un événement tardif d'un abonnement fini ne raccourcit pas l'offre donnée à la main depuis")
    void a_late_event_of_an_ended_subscription_keeps_a_later_grant() {
        // Arrêté le 10/03 ; le 11/03, l'offre est donnée à la main jusqu'au 09/06 ; la relivraison de l'arrêt arrive après.
        Organization granted = team("Granted", OrganizationPlan.GRANTED, "sub_ended", "canceled");
        granted.setPaidUntil(LocalDateTime.of(2026, 6, 9, 0, 0));
        granted.setSeats(5);
        entities.persistAndFlush(granted);

        teams.apply(subscription("sub_ended", "canceled", 2, Map.of()), NOW);

        Organization after = reread(granted);
        assertThat(after.getPlan()).isEqualTo(OrganizationPlan.GRANTED);
        assertThat(after.getPaidUntil()).isEqualTo(LocalDateTime.of(2026, 6, 9, 0, 0));
        assertThat(after.getSeats()).isEqualTo(5);
        assertThat(after.getRenewsAt()).isNull();
    }

    @Test
    @DisplayName("une quantité absente ne met pas l'équipe à zéro siège")
    void no_quantity_keeps_the_seats() {
        Organization engines = team("Engines", OrganizationPlan.TEAM, "sub_qty", "active");
        engines.setSeats(5);
        entities.flush();
        Map<String, String> none = new HashMap<>();

        assertThat(teams.apply(subscription("sub_qty", "active", 0, none), NOW)).isTrue();

        // Ni zéro siège, ni le minimum de deux : les cinq que l'équipe avait.
        assertThat(reread(engines).getSeats()).isEqualTo(5);
    }
}
