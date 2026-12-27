package com.taskforce.tf_api.modules.billing.service;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.modules.billing.stripe.StripeGateway;
import com.taskforce.tf_api.modules.billing.stripe.StripeSubscription;
import com.taskforce.tf_api.modules.licensing.domain.Organization;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationMember;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationPlan;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationMemberRepository;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationRepository;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Un abonnement Stripe s'écrit sur l'équipe qu'il paie, d'après ce qu'il est à présent ({@link SubscriptionTerms}).
 * L'équipe se trouve par l'abonnement ; à son premier événement, par ce que le Checkout y a écrit : l'équipe qui existait
 * (un essai, une offre donnée, une équipe finie qui reprend), ou la personne qui la crée en payant, et son nom. Un
 * abonnement qui n'est pas celui d'une équipe (un autre produit du même compte Stripe) ne touche à rien.
 *
 * <p>Une équipe paie par un seul abonnement, celui de sa propriétaire. Un abonnement payé depuis un Checkout du service,
 * qu'aucune équipe ne peut prendre (un second pour la même équipe, payé par une personne qui n'en est pas ou plus la
 * propriétaire, ou devenue simple membre d'une autre, un compte effacé depuis), s'arrête tout de suite chez Stripe :
 * sinon il prélèverait chaque période pour rien, ou pour l'équipe d'une autre. Payé par un compte effacé, c'est son
 * client Stripe qui s'efface, avec la carte et l'adresse que la page lui a données. Le journal dit de rembourser son
 * premier paiement dans le tableau de bord de Stripe.</p>
 *
 * <p>L'équipe se lit verrouillée : la purge de sa propriétaire, qui la verrouille aussi, passe avant ou après, jamais au
 * milieu ; sinon une équipe lue avant la purge et écrite après elle retrouverait les identifiants effacés. L'abonnement
 * d'un compte effacé que Stripe n'a pas encore arrêté ({@link ErasedPayerSubscriptions}) ne se relie à aucune équipe.</p>
 */
@Slf4j
@Service
@Profile("!desktop")
@RequiredArgsConstructor
public class TeamSubscriptions {

    static final int MAX_NAME = 120;
    static final String DEFAULT_NAME = "Team";

    private final OrganizationRepository organizations;
    private final OrganizationMemberRepository members;
    private final UserRepository users;
    private final StripeGateway stripe;
    private final ErasedPayerSubscriptions erased;

    /** L'abonnement s'écrit sur son équipe ; faux quand il n'en a pas. */
    @Transactional
    public boolean apply(StripeSubscription subscription, Instant now) {
        Optional<SubscriptionTerms> terms = SubscriptionTerms.of(subscription, now);
        Optional<SubscriptionTerms> paying = terms.filter(SubscriptionTerms::paying);
        Optional<Organization> team = organizations.lockByStripeSubscriptionId(subscription.id());
        // Lu après le verrou : une purge qui le tenait a fini, et sa ligne d'effacement se voit.
        if (team.isEmpty() && paying.isPresent() && erased.pending(subscription.id())) {
            log.error("Stripe subscription {} of an erased account still runs at Stripe: it is linked to no team, and its "
                + "erasure at Stripe is tried again. If it was charged again, refund that payment in the Stripe dashboard",
                subscription.id());
            return false;
        }
        team = team.or(() -> paying.flatMap(t -> named(subscription)))
            .or(() -> paying.flatMap(t -> created(subscription, t)));
        if (team.isEmpty()) {
            if (paying.isPresent() && fromCheckout(subscription) && paidByErased(subscription)) {
                stripe.deleteCustomer(subscription.customerId());
                log.error("Stripe subscription {} was paid by an erased account, and no team can take it: its customer is "
                    + "now deleted at Stripe, with the subscription. Refund its first payment in the Stripe dashboard",
                    subscription.id());
                return false;
            }
            if (paying.isPresent() && fromCheckout(subscription)) {
                stripe.cancelNow(subscription.id());
                log.error("Stripe subscription {} was paid, but no team can take it: it is now cancelled at Stripe. Refund "
                    + "its first payment in the Stripe dashboard", subscription.id());
                return false;
            }
            log.info("Stripe subscription {} ({}) is not one of a TaskForce team: ignored", subscription.id(),
                subscription.status());
            return false;
        }
        write(team.get(), subscription, terms);
        organizations.save(team.get());
        long people = members.countByOrganizationId(team.get().getId());
        if (paying.isPresent() && team.get().getSeats() < people) {
            log.warn("Team {} has {} people for {} seats (subscription {}): its license gives fewer seats than people. Change "
                + "the quantity of the subscription in the Stripe dashboard", team.get().getUuid(), people,
                team.get().getSeats(), subscription.id());
        }
        return true;
    }

    /** L'abonnement vient d'un Checkout du service : il nomme une équipe, ou la personne qui la crée en payant. */
    private static boolean fromCheckout(StripeSubscription subscription) {
        String owner = subscription.meta(StripeSubscription.OWNER);
        if (owner != null && !owner.isBlank()) {
            return true;
        }
        String uuid = subscription.meta(StripeSubscription.ORGANIZATION);
        if (uuid == null) {
            return false;
        }
        try {
            UUID.fromString(uuid);
            return true;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    /** Payé par un compte effacé depuis : la page lui a créé, ou lui a servi, un client Stripe à effacer. */
    private boolean paidByErased(StripeSubscription subscription) {
        String owner = subscription.meta(StripeSubscription.OWNER);
        return owner != null && !owner.isBlank() && subscription.customerId() != null
            && users.findByKeycloakId(owner).filter(User::isPurged).isPresent();
    }

    /** L'équipe que le Checkout a nommée, si elle peut prendre cet abonnement. */
    private Optional<Organization> named(StripeSubscription subscription) {
        String uuid = subscription.meta(StripeSubscription.ORGANIZATION);
        if (uuid == null) {
            return Optional.empty();
        }
        try {
            return organizations.lockByUuid(UUID.fromString(uuid))
                .filter(team -> paidByOwner(team, subscription))
                .filter(team -> free(team, subscription));
        } catch (IllegalArgumentException e) {
            log.warn("Stripe subscription {} names a team that is not one: {}", subscription.id(), uuid);
            return Optional.empty();
        }
    }

    /**
     * La personne qui a ouvert la page en est encore la propriétaire à l'arrivée de l'abonnement : seule la propriétaire
     * paie, et une page payée après qu'elle a perdu l'équipe (son compte effacé, l'équipe passée à une autre) ne fait pas
     * payer sa carte pour celle-ci. L'équipe est verrouillée : la purge, qui la verrouille aussi, est passée ou attend.
     * Sans personne sur l'abonnement (fait à la main dans le tableau de bord de Stripe), l'équipe nommée le prend.
     */
    private boolean paidByOwner(Organization team, StripeSubscription subscription) {
        String owner = subscription.meta(StripeSubscription.OWNER);
        if (owner == null || owner.isBlank()) {
            return true;
        }
        boolean owns = users.findByKeycloakId(owner)
            .filter(user -> Boolean.TRUE.equals(user.getIsActive()) && !user.isPurged())
            .flatMap(user -> members.findWithOrganizationByUserId(user.getId()))
            .filter(member -> member.getRole() == OrganizationRole.OWNER
                && member.getOrganization().getId().equals(team.getId()))
            .isPresent();
        if (!owns) {
            log.warn("Stripe subscription {} was paid for team {} by someone who is not, or no longer, its owner",
                subscription.id(), team.getUuid());
        }
        return owns;
    }

    /**
     * L'équipe de la personne qui a payé sans en avoir : créée à son nom, elle en est la propriétaire. Si elle a une équipe
     * depuis, dont elle est la propriétaire et qui ne paie pas déjà, l'abonnement va à celle-ci ; admin ou simple membre,
     * il ne va nulle part : seule la propriétaire paie, et son effacement arrête ce qu'elle paie. Une page qui nommait une
     * équipe ne vient jamais ici : sans elle, l'abonnement n'a pas d'équipe.
     */
    private Optional<Organization> created(StripeSubscription subscription, SubscriptionTerms terms) {
        String owner = subscription.meta(StripeSubscription.OWNER);
        if (owner == null || subscription.meta(StripeSubscription.ORGANIZATION) != null) {
            return Optional.empty();
        }
        Optional<User> person = users.findByKeycloakId(owner)
            .filter(user -> Boolean.TRUE.equals(user.getIsActive()) && !user.isPurged());
        if (person.isEmpty()) {
            log.warn("Stripe subscription {} was paid for an account that no longer exists", subscription.id());
            return Optional.empty();
        }
        Optional<OrganizationMember> membership = members.findWithOrganizationByUserId(person.get().getId());
        if (membership.isPresent()) {
            Organization team = membership.get().getOrganization();
            boolean owns = membership.get().getRole() == OrganizationRole.OWNER;
            if (owns && free(team, subscription)) {
                return Optional.of(team);
            }
            log.warn("Stripe subscription {} was paid by someone whose team cannot take it", subscription.id());
            return Optional.empty();
        }
        Organization team = organizations.save(Organization.builder()
            .uuid(UUID.randomUUID())
            .name(name(subscription.meta(StripeSubscription.TEAM)))
            .plan(OrganizationPlan.TEAM)
            .seats(seats(subscription.quantity()))
            .paidUntil(terms.paidUntil())
            .build());
        members.save(OrganizationMember.builder().organization(team).user(person.get()).role(OrganizationRole.OWNER).build());
        log.info("Team {} created by its first payment (subscription {})", team.getUuid(), subscription.id());
        return Optional.of(team);
    }

    /** L'équipe peut prendre cet abonnement : elle n'en a pas d'autre qui court. */
    private static boolean free(Organization team, StripeSubscription subscription) {
        if (team.getStripeSubscriptionId() == null || team.getStripeSubscriptionId().equals(subscription.id())
            || !team.hasRunningSubscription()) {
            return true;
        }
        log.warn("Team {} already pays with another subscription: subscription {} is a second one", team.getUuid(),
            subscription.id());
        return false;
    }

    /**
     * Les sièges d'une quantité Stripe : jamais moins que le minimum qu'on peut payer, même si la quantité a été baissée
     * dans le tableau de bord de Stripe.
     */
    static int seats(int quantity) {
        return Math.max(quantity, TeamBilling.MIN_SEATS);
    }

    /** Le nom donné au Checkout : un caractère au moins qui ne soit pas un blanc, 120 au plus (V138). */
    static String name(String asked) {
        String name = asked == null ? "" : asked.strip();
        if (name.isEmpty()) {
            return DEFAULT_NAME;
        }
        return name.length() <= MAX_NAME ? name : name.substring(0, MAX_NAME).strip();
    }

    /** Les statuts d'un abonnement qui doit un paiement : tant qu'il n'en sort pas, la fin de l'offre ne s'éloigne plus. */
    private static final Set<String> OWING = Set.of("past_due", "unpaid");

    private static boolean owing(String status) {
        return status != null && OWING.contains(status);
    }

    private static void write(Organization team, StripeSubscription subscription, Optional<SubscriptionTerms> terms) {
        // Stripe ouvre une nouvelle période même impayée : sa grâce partirait de son début, et chaque mois rendrait
        // quatorze jours sans paiement. Tant que l'abonnement doit un paiement, la fin la plus proche reste.
        boolean stillOwing = subscription.id().equals(team.getStripeSubscriptionId())
            && owing(team.getSubscriptionStatus()) && owing(subscription.status());
        LocalDateTime owedUntil = team.getPaidUntil();
        team.setStripeSubscriptionId(subscription.id());
        if (subscription.customerId() != null) {
            team.setStripeCustomerId(subscription.customerId());
        }
        team.setSubscriptionStatus(subscription.status());
        if (subscription.interval() != null) {
            team.setSubscriptionInterval(subscription.interval().name());
        }
        terms.ifPresent(t -> {
            if (!t.paying() && team.getPlan() != OrganizationPlan.TEAM) {
                // Une offre donnée à la main (grant-license.sh) depuis la fin de cet abonnement : un événement tardif de
                // celui-ci, une relivraison ou une mise à jour de ses métadonnées, ne la raccourcit pas.
                return;
            }
            if (t.paying()) {
                team.setPlan(OrganizationPlan.TEAM);
                if (subscription.quantity() > 0) {
                    team.setSeats(seats(subscription.quantity()));
                }
            }
            LocalDateTime until = t.paidUntil();
            if (stillOwing && owedUntil != null && owedUntil.isBefore(until)) {
                until = owedUntil;
            }
            team.setPaidUntil(until);
            team.setRenewsAt(t.renewsAt());
        });
    }
}
