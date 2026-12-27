package com.taskforce.tf_api.modules.billing.service;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.DesktopSessionService;
import com.taskforce.tf_api.modules.billing.stripe.BillingInterval;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSettings;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;
import com.taskforce.tf_api.modules.licensing.domain.Organization;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationMember;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationMemberRepository;

import lombok.extern.slf4j.Slf4j;

/**
 * Le paiement d'une équipe, demandé par l'app desktop avec le jeton de sa session (conception, §2.3 et §4.2) : la page
 * de paiement de Stripe (Checkout), puis son portail client. Seul le propriétaire de l'équipe paie et gère
 * l'abonnement : la carte est la sienne, et la purge de son compte arrête l'abonnement. Une personne sans équipe crée la
 * sienne en payant : elle en sera la propriétaire.
 *
 * <p>La licence ne naît jamais d'ici ni de la page où Stripe ramène la personne : seulement du webhook, une fois le
 * paiement passé ({@link StripeWebhookService}).</p>
 *
 * <p>Une personne n'a qu'une page de paiement ouverte à la fois ({@link StripeCheckouts}) : la suivante ferme la
 * précédente chez Stripe, et ne s'ouvre pas tant qu'une page payée n'a pas fait arriver son abonnement sur l'équipe.
 * Sinon un webhook en retard, ou deux onglets, la feraient payer deux fois.</p>
 */
@Slf4j
@Service
@Profile("!desktop")
public class TeamBilling {

    /** Une équipe a deux sièges au moins, comme toute offre d'équipe. */
    public static final int MIN_SEATS = 2;
    public static final int MAX_SEATS = 9999;

    /**
     * Le premier paiement attend la fin de l'offre qui court si elle est au moins aussi loin : Stripe veut une fin d'essai
     * « at least 48 hours in the future » (docs.stripe.com/api/checkout/sessions/create), et une heure de plus couvre
     * l'écart des horloges. Plus proche, l'équipe paie tout de suite. L'app desktop suit la même règle
     * ({@code frontend/lib/desktop-billing.ts}).
     */
    public static final Duration FIRST_PAYMENT_MIN_DELAY = Duration.ofHours(49);

    /**
     * Une page de paiement se paie pendant une heure, le temps que le retour vers l'app l'attend
     * ({@code desktop/src/billing-return.ts}), et non les 24 heures de Stripe : moins longtemps elle reste payable, moins
     * ce qui change entre-temps (la personne effacée, ou qui n'est plus propriétaire de l'équipe) peut arriver après
     * elle. Stripe en veut 30 minutes au moins. Le premier paiement d'une offre qui court reste aussi à 48 heures au
     * moins du paiement : 49 à l'ouverture ({@link #FIRST_PAYMENT_MIN_DELAY}), moins l'heure de la page.
     */
    public static final Duration CHECKOUT_LIFETIME = Duration.ofHours(1);

    private final StripeSettings settings;
    private final StripeGateway stripe;
    private final DesktopSessionService sessions;
    private final UserRepository users;
    private final OrganizationMemberRepository members;
    private final StripeCheckouts checkouts;
    private final Clock clock;

    @Autowired
    public TeamBilling(StripeSettings settings, StripeGateway stripe, DesktopSessionService sessions, UserRepository users,
                       OrganizationMemberRepository members, StripeCheckouts checkouts) {
        this(settings, stripe, sessions, users, members, checkouts, Clock.systemUTC());
    }

    TeamBilling(StripeSettings settings, StripeGateway stripe, DesktopSessionService sessions, UserRepository users,
                OrganizationMemberRepository members, StripeCheckouts checkouts, Clock clock) {
        this.settings = settings;
        this.stripe = stripe;
        this.sessions = sessions;
        this.users = users;
        this.members = members;
        this.checkouts = checkouts;
        this.clock = clock;
    }

    /** Pourquoi le paiement ne s'ouvre pas : le contrôleur en fait la réponse. */
    public enum Refusal {
        /** Le service n'a pas ses réglages de Stripe. */
        UNAVAILABLE,
        /** La session de l'app ne vaut plus. */
        SESSION_ENDED,
        /** La personne n'est pas la propriétaire de son équipe. */
        NOT_OWNER,
        /** L'équipe paie déjà : le portail change l'abonnement. */
        ALREADY_PAYING,
        /** L'équipe n'a pas d'abonnement à gérer. */
        NO_SUBSCRIPTION,
        /** Moins de sièges que de personnes dans l'équipe. */
        TOO_FEW_SEATS,
        /** La page de paiement précédente est payée, et son abonnement n'est pas encore arrivé : l'app attend. */
        PAYMENT_PENDING
    }

    /** Un refus, avec sa raison. */
    public static class BillingRefusedException extends RuntimeException {
        private final Refusal refusal;

        public BillingRefusedException(Refusal refusal, String message) {
            super(message);
            this.refusal = refusal;
        }

        public Refusal refusal() {
            return refusal;
        }
    }

    public boolean available() {
        return settings.paymentsReady();
    }

    /**
     * La page de paiement d'un abonnement d'équipe pour la personne de cette session : son équipe, ou celle qu'elle crée
     * en payant, sous ce nom. Les sièges sont deux au moins, et jamais moins que les personnes de l'équipe. Avec
     * {@code back}, les pages où Stripe renvoie le navigateur proposent de revenir à l'app.
     */
    @Transactional
    public String checkout(String sessionToken, BillingInterval interval, int seats, String teamName, AppReturn back) {
        User person = person(sessionToken);
        checkouts.lock(person.getId());
        Optional<OrganizationMember> membership = members.findWithOrganizationByUserId(person.getId());
        Map<String, String> metadata = new LinkedHashMap<>();
        String customer = null;
        String reference;
        Organization team = null;
        if (membership.isPresent()) {
            team = owned(membership.get());
            if (team.hasRunningSubscription()) {
                throw new BillingRefusedException(Refusal.ALREADY_PAYING,
                    "This team already has a subscription: manage it from Settings, Account.");
            }
            long people = members.countByOrganizationId(team.getId());
            if (seats < people) {
                throw new BillingRefusedException(Refusal.TOO_FEW_SEATS,
                    "The team has " + people + " people: choose " + people + " seats or more.");
            }
            metadata.put(StripeSubscription.ORGANIZATION, team.getUuid().toString());
            // La personne qui paie, aussi pour une équipe qui existe : l'abonnement ne va à l'équipe que si elle en est
            // encore la propriétaire à son arrivée (TeamSubscriptions).
            metadata.put(StripeSubscription.OWNER, person.getKeycloakId());
            customer = team.getStripeCustomerId();
            reference = team.getUuid().toString();
        } else {
            metadata.put(StripeSubscription.OWNER, person.getKeycloakId());
            metadata.put(StripeSubscription.TEAM, TeamSubscriptions.name(teamName));
            reference = person.getKeycloakId();
        }
        closePrevious(person, team);
        StripeGateway.Checkout session = stripe.createCheckout(new StripeGateway.CheckoutRequest(
            settings.priceFor(interval), seats, customer, customer == null ? person.getEmail() : null, reference, metadata,
            settings.automaticTax(), settings.page("/billing/done") + AppReturn.query(back),
            settings.page("/billing/cancelled") + AppReturn.query(back), team == null ? null : firstPaymentAt(team),
            clock.instant().plus(CHECKOUT_LIFETIME)));
        checkouts.remember(person.getId(), session.id(), LocalDateTime.now(clock));
        log.info("Checkout session {} opened for {} seats ({})", session.id(), seats, interval);
        return session.url();
    }

    /**
     * La page de paiement que la personne a ouverte avant : encore ouverte, elle se ferme chez Stripe ; payée, son
     * abonnement court peut-être sans être arrivé au service (un webhook en retard, ou manqué), et une autre page le
     * ferait payer deux fois : rien ne s'ouvre, l'app attend. Payée pour un abonnement fini depuis, elle ne retient rien.
     */
    private void closePrevious(User person, Organization team) {
        Optional<String> previous = checkouts.last(person.getId());
        if (previous.isEmpty()) {
            return;
        }
        Optional<StripeGateway.CheckoutState> state = stripe.checkout(previous.get());
        if (state.isPresent() && state.get().open() && !stripe.expireCheckout(previous.get())) {
            // Payée, ou fermée, pendant qu'on la fermait.
            state = stripe.checkout(previous.get());
            if (state.isPresent() && state.get().open()) {
                throw new StripeApiException("Stripe did not close the previous Checkout session");
            }
        }
        if (state.isEmpty() || !state.get().paid()) {
            return;
        }
        String subscription = state.get().subscriptionId();
        boolean arrived = team != null && subscription.equals(team.getStripeSubscriptionId());
        if (!arrived && stripe.subscription(subscription).filter(s -> Organization.running(s.status())).isPresent()) {
            log.warn("Checkout session {} was paid, but its subscription {} has not reached the service: check the Stripe "
                + "webhook", previous.get(), subscription);
            throw new BillingRefusedException(Refusal.PAYMENT_PENDING,
                "Your payment went through: your team plan comes as soon as Stripe confirms it.");
        }
    }

    /**
     * Le premier paiement d'une équipe qui a déjà une offre : à sa fin, pour que les jours déjà donnés ou payés ne se
     * paient pas une seconde fois. Rien si elle finit avant {@link #FIRST_PAYMENT_MIN_DELAY}.
     */
    private Instant firstPaymentAt(Organization team) {
        Instant ends = team.getPaidUntil().toInstant(ZoneOffset.UTC);
        return ends.isAfter(clock.instant().plus(FIRST_PAYMENT_MIN_DELAY)) ? ends : null;
    }

    /** Le portail client de l'équipe de la personne : sa carte, ses factures, le passage au mensuel ou à l'année, la résiliation. */
    @Transactional(readOnly = true)
    public String portal(String sessionToken, AppReturn back) {
        User person = person(sessionToken);
        Organization team = members.findWithOrganizationByUserId(person.getId())
            .map(this::owned)
            .orElseThrow(() -> new BillingRefusedException(Refusal.NO_SUBSCRIPTION, "You have no team subscription."));
        if (team.getStripeCustomerId() == null) {
            throw new BillingRefusedException(Refusal.NO_SUBSCRIPTION, "This team has no subscription to manage.");
        }
        return stripe.createPortal(team.getStripeCustomerId(), settings.page("/billing/back") + AppReturn.query(back),
            settings.portalConfiguration());
    }

    private User person(String sessionToken) {
        if (!settings.paymentsReady()) {
            throw new BillingRefusedException(Refusal.UNAVAILABLE, "Payments are not available on this service.");
        }
        return sessions.userOf(sessionToken)
            .flatMap(users::findById)
            .filter(user -> Boolean.TRUE.equals(user.getIsActive()) && !user.isPurged())
            .orElseThrow(() -> new BillingRefusedException(Refusal.SESSION_ENDED, "The session ended: sign in again."));
    }

    private Organization owned(OrganizationMember membership) {
        if (membership.getRole() != OrganizationRole.OWNER) {
            throw new BillingRefusedException(Refusal.NOT_OWNER,
                "Only the owner of the team pays for it and manages its subscription.");
        }
        return membership.getOrganization();
    }
}
