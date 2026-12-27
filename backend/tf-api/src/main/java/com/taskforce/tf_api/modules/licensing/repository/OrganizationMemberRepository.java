package com.taskforce.tf_api.modules.licensing.repository;

import java.util.Optional;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import com.taskforce.tf_api.modules.licensing.domain.OrganizationMember;

public interface OrganizationMemberRepository extends JpaRepository<OrganizationMember, Long> {

    /** L'organisation d'une personne, chargée avec elle : la licence la lit entière. */
    @Query("SELECT m FROM OrganizationMember m JOIN FETCH m.organization WHERE m.user.id = :userId")
    Optional<OrganizationMember> findWithOrganizationByUserId(@Param("userId") Long userId);

    /** Combien de personnes l'équipe compte : jamais moins de sièges qu'elle. */
    long countByOrganizationId(Long organizationId);
}
