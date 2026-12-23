package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.DesktopSessionService;
import com.taskforce.tf_api.modules.billing.service.TeamBilling.BillingRefusedException;
import com.taskforce.tf_api.modules.billing.service.TeamBilling.Refusal;
import com.taskforce.tf_api.modules.billing.stripe.BillingInterval;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSettings;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;
import com.taskforce.tf_api.modules.licensing.domain.Organization;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationMember;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationPlan;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationMemberRepository;

/** Le paiement d'une équipe, avec un Stripe simulé : aucune clé réelle, aucun appel réseau. */
@DisplayName("TeamBilling : la page de paiement et le portail, pour la propriétaire de l'équipe")
class TeamBillingTest {

    private static final String TOKEN = "tfa_" + "b".repeat(43);
    private static final UUID TEAM = UUID.fromString("4f0c6a59-63c0-4c43-8f59-0d2b4a0b8a11");

    private final StripeGateway stripe = mock(StripeGateway.class);
    private final DesktopSessionService sessions = mock(DesktopSessionService.class);
    private final UserRepository users = mock(UserRepository.class);
    private final OrganizationMemberRepository members = mock(OrganizationMemberRepository.class);
    private final StripeSettings settings =
        new StripeSettings("sk_test_throwaway", "whsec_throwaway", "price_month", "price_year", false, "",
            "https://app.example");
    private final StripeCheckouts checkouts = mock(StripeCheckouts.class);
    private final Clock clock = Clock.fixed(Instant.parse("2026-03-10T12:00:00Z"), ZoneOffset.UTC);
    private final TeamBilling billing = new TeamBilling(settings, stripe, sessions, users, members, checkouts, clock);

    private final User ada = User.builder().id(1L).keycloakId("kc-ada").email("ada@example.org").isActive(true).build();

    @BeforeEach
    void signedIn() {
        when(sessions.userOf(TOKEN)).thenReturn(Optional.of(1L));
        when(users.findById(1L)).thenReturn(Optional.of(ada));
        when(stripe.createCheckout(any())).thenReturn(new StripeGateway.Checkout("cs_1", "https://checkout.stripe.com/c/pay/cs_1"));
        when(stripe.createPortal(anyString(), anyString(), anyString())).thenReturn("https://billing.stripe.com/p/session/1");
    }

    private Organization member(OrganizationRole role, String status, String customer, long people) {
        Organization team = Organization.builder().id(7L).uuid(TEAM).name("Engines").plan(OrganizationPlan.TRIAL).seats(2)
            .paidUntil(LocalDateTime.of(2027, 1, 6, 0, 0)).subscriptionStatus(status).stripeCustomerId(customer)
            .stripeSubscriptionId(status == null ? null : "sub_1").build();
        when(members.findWithOrganizationByUserId(1L)).thenReturn(Optional.of(
            OrganizationMember.builder().id(3L).organization(team).user(ada).role(role).build()));
        when(members.countByOrganizationId(7L)).thenReturn(people);
        return team;
    }

    private StripeGateway.CheckoutRequest sent() {
        ArgumentCaptor<StripeGateway.CheckoutRequest> request = ArgumentCaptor.forClass(StripeGateway.CheckoutRequest.class);
        verify(stripe).createCheckout(request.capture());
        return request.getValue();
    }

    private static Refusal refusal(Runnable call) {
        try {
            call.run();
        } catch (BillingRefusedException e) {
            return e.refusal();
        }
        throw new AssertionError("no refusal");
    }

    @Test
    @DisplayName("la propriétaire d'une équipe en essai paie pour elle : l'équipe sur l'abonnement, son adresse pour Stripe")
    void the_owner_pays_for_her_team() {
        member(OrganizationRole.OWNER, null, null, 2);

        String url = billing.checkout(TOKEN, BillingInterval.YEAR, 3, "ignored", null);

        assertThat(url).isEqualTo("https://checkout.stripe.com/c/pay/cs_1");
        StripeGateway.CheckoutRequest request = sent();
        assertThat(request.priceId()).isEqualTo("price_year");
        assertThat(request.seats()).isEqualTo(3);
        // L'équipe, et la personne qui paie : l'abonnement ne va à l'équipe que si elle en est encore la propriétaire.
        assertThat(request.metadata()).containsExactly(java.util.Map.entry(StripeSubscription.ORGANIZATION, TEAM.toString()),
            java.util.Map.entry(StripeSubscription.OWNER, "kc-ada"));
        assertThat(request.clientReferenceId()).isEqualTo(TEAM.toString());
        assertThat(request.customerId()).isNull();
        assertThat(request.customerEmail()).isEqualTo("ada@example.org");
        assertThat(request.automaticTax()).isFalse();
        assertThat(request.successUrl()).isEqualTo("https://app.example/billing/done");
        assertThat(request.cancelUrl()).isEqualTo("https://app.example/billing/cancelled");
        // L'essai court jusqu'au 06/01/2027 : le premier paiement attend sa fin, les jours offerts ne se paient pas.
        assertThat(request.firstPaymentAt()).isEqualTo(Instant.parse("2027-01-06T00:00:00Z"));
        // La page se paie une heure, pas les 24 heures de Stripe.
        assertThat(request.expiresAt()).isEqualTo(Instant.parse("2026-03-10T13:00:00Z"));
    }

    @Test
    @DisplayName("une offre qui finit dans moins de 49 heures, ou finie : l'équipe paie tout de suite")
    void an_offer_that_ends_soon_pays_at_once() {
        Organization team = member(OrganizationRole.OWNER, null, null, 2);
        // Le 12/03 à 12:59 : 48 h 59 après l'instant de l'essai, moins que ce que Stripe accepte avec la marge.
        team.setPaidUntil(LocalDateTime.of(2026, 3, 12, 12, 59));

        billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null);

        assertThat(sent().firstPaymentAt()).isNull();
    }

    @Test
    @DisplayName("une offre qui finit dans 49 heures et une seconde : le premier paiement l'attend")
    void an_offer_just_far_enough_waits() {
        Organization team = member(OrganizationRole.OWNER, null, null, 2);
        team.setPaidUntil(LocalDateTime.of(2026, 3, 12, 13, 0, 1));

        billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null);

        assertThat(sent().firstPaymentAt()).isEqualTo(Instant.parse("2026-03-12T13:00:01Z"));
    }

    @Test
    @DisplayName("avec le chemin de retour de l'app, les pages où Stripe renvoie proposent d'y revenir")
    void the_pages_back_lead_to_the_app() {
        member(OrganizationRole.OWNER, null, null, 2);
        String key = "r".repeat(43);

        billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, new AppReturn(47822, key));

        assertThat(sent().successUrl()).isEqualTo("https://app.example/billing/done?port=47822&key=" + key);
        assertThat(sent().cancelUrl()).isEqualTo("https://app.example/billing/cancelled?port=47822&key=" + key);
    }

    @Test
    @DisplayName("la page ouverte se retient, sous le verrou de la personne : la suivante la fermera")
    void the_page_is_remembered() {
        member(OrganizationRole.OWNER, null, null, 2);

        billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null);

        InOrder order = inOrder(checkouts, stripe);
        order.verify(checkouts).lock(1L);
        order.verify(checkouts).last(1L);
        order.verify(stripe).createCheckout(any());
        order.verify(checkouts).remember(1L, "cs_1", LocalDateTime.of(2026, 3, 10, 12, 0));
    }

    @Test
    @DisplayName("recommencer ferme chez Stripe la page encore ouverte, puis en ouvre une autre")
    void starting_again_closes_the_open_page() {
        member(OrganizationRole.OWNER, null, null, 2);
        when(checkouts.last(1L)).thenReturn(Optional.of("cs_old"));
        when(stripe.checkout("cs_old")).thenReturn(Optional.of(new StripeGateway.CheckoutState("open", null)));
        when(stripe.expireCheckout("cs_old")).thenReturn(true);

        assertThat(billing.checkout(TOKEN, BillingInterval.YEAR, 4, null, null)).isEqualTo("https://checkout.stripe.com/c/pay/cs_1");

        InOrder order = inOrder(stripe);
        order.verify(stripe).expireCheckout("cs_old");
        order.verify(stripe).createCheckout(any());
    }

    @Test
    @DisplayName("une page déjà fermée, ou que Stripe ne connaît pas, ne retient rien")
    void a_closed_or_unknown_page() {
        member(OrganizationRole.OWNER, null, null, 2);
        when(checkouts.last(1L)).thenReturn(Optional.of("cs_old"));
        when(stripe.checkout("cs_old")).thenReturn(Optional.of(new StripeGateway.CheckoutState("expired", null)));

        billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null);
        when(stripe.checkout("cs_old")).thenReturn(Optional.empty());
        billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null);

        verify(stripe, never()).expireCheckout(anyString());
        verify(stripe, org.mockito.Mockito.times(2)).createCheckout(any());
    }

    @Test
    @DisplayName("une page payée dont l'abonnement n'est pas arrivé : rien ne s'ouvre, le paiement serait le second")
    void a_paid_page_whose_subscription_has_not_arrived() {
        member(OrganizationRole.OWNER, null, null, 2);
        when(checkouts.last(1L)).thenReturn(Optional.of("cs_paid"));
        when(stripe.checkout("cs_paid")).thenReturn(Optional.of(new StripeGateway.CheckoutState("complete", "sub_paid")));
        when(stripe.subscription("sub_paid")).thenReturn(Optional.of(subscription("sub_paid", "active")));

        assertThat(refusal(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null))).isEqualTo(Refusal.PAYMENT_PENDING);
        verify(stripe, never()).createCheckout(any());
        verify(checkouts, never()).remember(any(), anyString(), any());
    }

    @Test
    @DisplayName("sans équipe encore : la page payée qui doit la créer bloque aussi la suivante")
    void a_paid_page_for_a_team_still_to_create() {
        when(members.findWithOrganizationByUserId(1L)).thenReturn(Optional.empty());
        when(checkouts.last(1L)).thenReturn(Optional.of("cs_paid"));
        when(stripe.checkout("cs_paid")).thenReturn(Optional.of(new StripeGateway.CheckoutState("complete", "sub_paid")));
        when(stripe.subscription("sub_paid")).thenReturn(Optional.of(subscription("sub_paid", "past_due")));

        assertThat(refusal(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 2, "Engines", null)))
            .isEqualTo(Refusal.PAYMENT_PENDING);
    }

    @Test
    @DisplayName("une page payée pour un abonnement arrivé puis fini, ou jamais commencé : l'équipe paie de nouveau")
    void a_paid_page_whose_subscription_ended() {
        Organization team = member(OrganizationRole.OWNER, "canceled", "cus_1", 2);
        when(checkouts.last(1L)).thenReturn(Optional.of("cs_paid"));
        when(stripe.checkout("cs_paid")).thenReturn(Optional.of(new StripeGateway.CheckoutState("complete", "sub_1")));

        billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null);
        assertThat(team.getStripeSubscriptionId()).isEqualTo("sub_1");
        verify(stripe, never()).subscription(anyString());

        when(stripe.checkout("cs_paid")).thenReturn(Optional.of(new StripeGateway.CheckoutState("complete", "sub_other")));
        when(stripe.subscription("sub_other")).thenReturn(Optional.of(subscription("sub_other", "incomplete_expired")));
        billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null);

        verify(stripe, org.mockito.Mockito.times(2)).createCheckout(any());
    }

    @Test
    @DisplayName("payée pendant qu'on la fermait : relue, elle compte comme payée")
    void paid_while_being_closed() {
        member(OrganizationRole.OWNER, null, null, 2);
        when(checkouts.last(1L)).thenReturn(Optional.of("cs_old"));
        when(stripe.checkout("cs_old")).thenReturn(Optional.of(new StripeGateway.CheckoutState("open", null)),
            Optional.of(new StripeGateway.CheckoutState("complete", "sub_paid")));
        when(stripe.expireCheckout("cs_old")).thenReturn(false);
        when(stripe.subscription("sub_paid")).thenReturn(Optional.of(subscription("sub_paid", "active")));

        assertThat(refusal(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null))).isEqualTo(Refusal.PAYMENT_PENDING);
        verify(stripe, never()).createCheckout(any());
    }

    @Test
    @DisplayName("une page que Stripe ne ferme pas : rien ne s'ouvre, Stripe est en cause")
    void a_page_stripe_does_not_close() {
        member(OrganizationRole.OWNER, null, null, 2);
        when(checkouts.last(1L)).thenReturn(Optional.of("cs_old"));
        when(stripe.checkout("cs_old")).thenReturn(Optional.of(new StripeGateway.CheckoutState("open", null)));
        when(stripe.expireCheckout("cs_old")).thenReturn(false);

        assertThatThrownBy(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null))
            .isInstanceOf(StripeApiException.class);
        verify(stripe, never()).createCheckout(any());
    }

    private static StripeSubscription subscription(String id, String status) {
        return new StripeSubscription(id, "cus_1", status, false, null, null, null, null, 2, "price_month", Map.of());
    }

    @Test
    @DisplayName("une équipe qui a déjà payé reprend avec son client Stripe, sans redonner l'adresse")
    void a_team_that_paid_before_keeps_its_customer() {
        member(OrganizationRole.OWNER, "canceled", "cus_1", 2);

        billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null);

        assertThat(sent().customerId()).isEqualTo("cus_1");
        assertThat(sent().customerEmail()).isNull();
        assertThat(sent().priceId()).isEqualTo("price_month");
    }

    @Test
    @DisplayName("sans équipe, la personne la crée en payant : son compte et le nom de l'équipe sur l'abonnement")
    void without_a_team_she_creates_one() {
        when(members.findWithOrganizationByUserId(1L)).thenReturn(Optional.empty());

        billing.checkout(TOKEN, BillingInterval.MONTH, 2, "  Analytical Engines ", null);

        StripeGateway.CheckoutRequest request = sent();
        assertThat(request.metadata()).containsEntry(StripeSubscription.OWNER, "kc-ada")
            .containsEntry(StripeSubscription.TEAM, "Analytical Engines")
            .doesNotContainKey(StripeSubscription.ORGANIZATION);
        assertThat(request.clientReferenceId()).isEqualTo("kc-ada");
        assertThat(request.customerEmail()).isEqualTo("ada@example.org");
        assertThat(request.firstPaymentAt()).isNull();
        assertThat(request.expiresAt()).isEqualTo(Instant.parse("2026-03-10T13:00:00Z"));
    }

    @Test
    @DisplayName("la TVA allumée sur le service passe au Checkout")
    void the_tax_setting_reaches_checkout() {
        TeamBilling taxed = new TeamBilling(new StripeSettings("sk_test_throwaway", "whsec_throwaway", "price_month",
            "price_year", true, "", "https://app.example"), stripe, sessions, users, members, checkouts, clock);
        when(members.findWithOrganizationByUserId(1L)).thenReturn(Optional.empty());

        taxed.checkout(TOKEN, BillingInterval.MONTH, 2, "Engines", null);

        assertThat(sent().automaticTax()).isTrue();
    }

    @Test
    @DisplayName("un admin ou un membre ne paie pas : seule la propriétaire paie et gère l'abonnement")
    void only_the_owner_pays() {
        member(OrganizationRole.ADMIN, null, "cus_1", 2);
        assertThat(refusal(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null))).isEqualTo(Refusal.NOT_OWNER);
        assertThat(refusal(() -> billing.portal(TOKEN, null))).isEqualTo(Refusal.NOT_OWNER);

        member(OrganizationRole.MEMBER, null, "cus_1", 2);
        assertThat(refusal(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null))).isEqualTo(Refusal.NOT_OWNER);
        verifyNoInteractions(stripe);
    }

    @Test
    @DisplayName("une équipe qui paie déjà ne rouvre pas de paiement : son portail change l'abonnement")
    void a_paying_team_uses_its_portal() {
        member(OrganizationRole.OWNER, "past_due", "cus_1", 2);

        assertThat(refusal(() -> billing.checkout(TOKEN, BillingInterval.YEAR, 2, null, null))).isEqualTo(Refusal.ALREADY_PAYING);
        verifyNoInteractions(stripe);
    }

    @Test
    @DisplayName("jamais moins de sièges que de personnes dans l'équipe")
    void never_fewer_seats_than_people() {
        member(OrganizationRole.OWNER, null, null, 4);

        assertThat(refusal(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 3, null, null))).isEqualTo(Refusal.TOO_FEW_SEATS);
        // L'app montre la phrase au champ des sièges, telle quelle : une phrase entière, avec son point.
        assertThatThrownBy(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 3, null, null))
            .hasMessage("The team has 4 people: choose 4 seats or more.");
        billing.checkout(TOKEN, BillingInterval.MONTH, 4, null, null);
        assertThat(sent().seats()).isEqualTo(4);
    }

    @Test
    @DisplayName("le portail de l'équipe ramène à la page du service, avec la configuration donnée")
    void the_portal_of_the_team() {
        member(OrganizationRole.OWNER, "active", "cus_1", 2);

        assertThat(billing.portal(TOKEN, null)).isEqualTo("https://billing.stripe.com/p/session/1");
        verify(stripe).createPortal("cus_1", "https://app.example/billing/back", "");
        String key = "p".repeat(43);
        billing.portal(TOKEN, new AppReturn(47820, key));
        verify(stripe).createPortal("cus_1", "https://app.example/billing/back?port=47820&key=" + key, "");
    }

    @Test
    @DisplayName("pas de portail sans abonnement, ni sans équipe")
    void no_portal_without_a_subscription() {
        member(OrganizationRole.OWNER, null, null, 1);
        assertThat(refusal(() -> billing.portal(TOKEN, null))).isEqualTo(Refusal.NO_SUBSCRIPTION);

        when(members.findWithOrganizationByUserId(1L)).thenReturn(Optional.empty());
        assertThat(refusal(() -> billing.portal(TOKEN, null))).isEqualTo(Refusal.NO_SUBSCRIPTION);
        verifyNoInteractions(stripe);
    }

    @Test
    @DisplayName("une session qui ne vaut plus, ou un compte purgé : il faut se reconnecter")
    void an_ended_session() {
        when(sessions.userOf(TOKEN)).thenReturn(Optional.empty());
        assertThat(refusal(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null))).isEqualTo(Refusal.SESSION_ENDED);
        // L'app la montre telle quelle, sous le bouton : une phrase entière, avec son point, comme les autres refus.
        assertThatThrownBy(() -> billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, null))
            .hasMessage("The session ended: sign in again.");

        when(sessions.userOf(TOKEN)).thenReturn(Optional.of(1L));
        when(users.findById(1L)).thenReturn(Optional.of(User.builder().id(1L).keycloakId("kc-ada")
            .email(User.purgedEmail(1L)).isActive(false).build()));
        assertThat(refusal(() -> billing.portal(TOKEN, null))).isEqualTo(Refusal.SESSION_ENDED);
        verifyNoInteractions(stripe);
    }

    @Test
    @DisplayName("sans les réglages de Stripe, rien ne s'ouvre, et le service le dit")
    void no_settings_no_payment() {
        TeamBilling unconfigured = new TeamBilling(new StripeSettings("", "", "", "", false, "", ""), stripe, sessions,
            users, members, checkouts, clock);

        assertThat(unconfigured.available()).isFalse();
        assertThat(billing.available()).isTrue();
        assertThatThrownBy(() -> unconfigured.checkout(TOKEN, BillingInterval.MONTH, 2, null, null))
            .isInstanceOf(BillingRefusedException.class)
            .satisfies(e -> assertThat(((BillingRefusedException) e).refusal()).isEqualTo(Refusal.UNAVAILABLE));
        verifyNoInteractions(stripe, sessions);
    }
}
