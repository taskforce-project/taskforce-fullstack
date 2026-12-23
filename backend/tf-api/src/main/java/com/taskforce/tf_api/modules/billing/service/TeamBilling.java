package com.taskforce.tf_api.modules.billing.service;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.DesktopSessionService;
import com.taskforce.tf_api.modules.billing.stripe.BillingInterval;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSettings;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;
import com.taskforce.tf_api.modules.licensing.domain.Organization;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationMember;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationMemberRepository;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Le paiement d'une équipe, demandé par l'app desktop avec le jeton de sa session (conception, §2.3 et §4.2) : la page
 * de paiement de Stripe (Checkout), puis son portail client. Seul le propriétaire de l'équipe paie et gère
 * l'abonnement : la carte est la sienne, et la purge de son compte arrête l'abonnement. Une personne sans équipe crée la
 * sienne en payant : elle en sera la propriétaire.
 *
 * <p>La licence ne naît jamais d'ici ni de la page où Stripe ramène la personne : seulement du webhook, une fois le
 * paiement passé ({@link StripeWebhookService}).</p>
 */
@Slf4j
@Service
@Profile("!desktop")
@RequiredArgsConstructor
public class TeamBilling {

    /** Une équipe a deux sièges au moins, comme toute offre d'équipe. */
    public static final int MIN_SEATS = 2;
    public static final int MAX_SEATS = 9999;

    private final StripeSettings settings;
    private final StripeGateway stripe;
    private final DesktopSessionService sessions;
    private final UserRepository users;
    private final OrganizationMemberRepository members;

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
        TOO_FEW_SEATS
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
     * en payant, sous ce nom. Les sièges sont deux au moins, et jamais moins que les personnes de l'équipe.
     */
    @Transactional(readOnly = true)
    public String checkout(String sessionToken, BillingInterval interval, int seats, String teamName) {
        User person = person(sessionToken);
        Optional<OrganizationMember> membership = members.findWithOrganizationByUserId(person.getId());
        Map<String, String> metadata = new LinkedHashMap<>();
        String customer = null;
        String reference;
        if (membership.isPresent()) {
            Organization team = owned(membership.get());
            if (team.hasRunningSubscription()) {
                throw new BillingRefusedException(Refusal.ALREADY_PAYING,
                    "This team already has a subscription: manage it from Settings, Account");
            }
            long people = members.countByOrganizationId(team.getId());
            if (seats < people) {
                throw new BillingRefusedException(Refusal.TOO_FEW_SEATS,
                    "The team has " + people + " people: choose " + people + " seats or more");
            }
            metadata.put(StripeSubscription.ORGANIZATION, team.getUuid().toString());
            customer = team.getStripeCustomerId();
            reference = team.getUuid().toString();
        } else {
            metadata.put(StripeSubscription.OWNER, person.getKeycloakId());
            metadata.put(StripeSubscription.TEAM, TeamSubscriptions.name(teamName));
            reference = person.getKeycloakId();
        }
        StripeGateway.Checkout session = stripe.createCheckout(new StripeGateway.CheckoutRequest(
            settings.priceFor(interval), seats, customer, customer == null ? person.getEmail() : null, reference, metadata,
            settings.automaticTax(), settings.page("/billing/done"), settings.page("/billing/cancelled")));
        log.info("Checkout session {} opened for {} seats ({})", session.id(), seats, interval);
        return session.url();
    }

    /** Le portail client de l'équipe de la personne : sa carte, ses factures, le passage au mensuel ou à l'année, la résiliation. */
    @Transactional(readOnly = true)
    public String portal(String sessionToken) {
        User person = person(sessionToken);
        Organization team = members.findWithOrganizationByUserId(person.getId())
            .map(this::owned)
            .orElseThrow(() -> new BillingRefusedException(Refusal.NO_SUBSCRIPTION, "You have no team subscription"));
        if (team.getStripeCustomerId() == null) {
            throw new BillingRefusedException(Refusal.NO_SUBSCRIPTION, "This team has no subscription to manage");
        }
        return stripe.createPortal(team.getStripeCustomerId(), settings.page("/billing/back"), settings.portalConfiguration());
    }

    private User person(String sessionToken) {
        if (!settings.paymentsReady()) {
            throw new BillingRefusedException(Refusal.UNAVAILABLE, "Payments are not available on this service");
        }
        return sessions.userOf(sessionToken)
            .flatMap(users::findById)
            .filter(user -> Boolean.TRUE.equals(user.getIsActive()) && !user.isPurged())
            .orElseThrow(() -> new BillingRefusedException(Refusal.SESSION_ENDED, "The session ended: sign in again"));
    }

    private Organization owned(OrganizationMember membership) {
        if (membership.getRole() != OrganizationRole.OWNER) {
            throw new BillingRefusedException(Refusal.NOT_OWNER,
                "Only the owner of the team pays for it and manages its subscription");
        }
        return membership.getOrganization();
    }
}
