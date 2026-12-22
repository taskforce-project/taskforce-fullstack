package com.taskforce.tf_api.modules.licensing.repository;

import java.time.LocalDateTime;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.modules.licensing.domain.Organization;

public interface OrganizationRepository extends JpaRepository<Organization, Long> {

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
