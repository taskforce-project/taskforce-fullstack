package com.taskforce.tf_api.modules.licensing.repository;

import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.modules.licensing.domain.Organization;

import jakarta.persistence.LockModeType;

public interface OrganizationRepository extends JpaRepository<Organization, Long> {

    /** L'équipe qu'un abonnement Stripe paie (V141). */
    Optional<Organization> findByStripeSubscriptionId(String stripeSubscriptionId);

    /** L'équipe d'un identifiant public : celui que la licence montre, et que le Checkout écrit sur l'abonnement. */
    Optional<Organization> findByUuid(UUID uuid);

    /**
     * L'équipe qu'un abonnement Stripe paie, verrouillée jusqu'à la fin de la transaction : la purge de sa propriétaire, qui
     * la verrouille aussi, passe avant ou après, jamais au milieu.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT o FROM Organization o WHERE o.stripeSubscriptionId = :subscription")
    Optional<Organization> lockByStripeSubscriptionId(@Param("subscription") String stripeSubscriptionId);

    /** L'équipe d'un identifiant public, verrouillée de même. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT o FROM Organization o WHERE o.uuid = :uuid")
    Optional<Organization> lockByUuid(@Param("uuid") UUID uuid);

    /** Efface les organisations dont l'offre a fini avant cet instant (UTC) ; la base efface leurs membres avec elles. */
    @Modifying
    @Transactional
    @Query("DELETE FROM Organization o WHERE o.paidUntil < :before")
    int deleteEndedBefore(@Param("before") LocalDateTime before);

    /**
     * Efface les organisations où il ne reste personne. Une organisation naît avec son propriétaire, et la purge d'un
     * compte efface celle que la personne laisse seule : il n'en reste pas en temps normal, c'est un filet.
     */
    @Modifying
    @Transactional
    @Query("DELETE FROM Organization o WHERE NOT EXISTS (SELECT 1 FROM OrganizationMember m WHERE m.organization.id = o.id)")
    int deleteWithoutMembers();
}
