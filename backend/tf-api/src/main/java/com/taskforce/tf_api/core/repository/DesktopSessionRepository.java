package com.taskforce.tf_api.core.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.model.DesktopSession;

@Repository
public interface DesktopSessionRepository extends JpaRepository<DesktopSession, Long> {

    /** Session par empreinte de jeton, avec sa personne (lue à chaque lancement de l'app). */
    @Query("SELECT s FROM DesktopSession s JOIN FETCH s.user WHERE s.tokenHash = :hash")
    Optional<DesktopSession> findByTokenHashWithUser(@Param("hash") String hash);

    /** Sessions non révoquées d'une personne, les plus récentes d'abord. */
    List<DesktopSession> findByUserIdAndRevokedAtIsNullOrderByCreatedAtDesc(Long userId);

    Optional<DesktopSession> findByIdAndUserIdAndRevokedAtIsNull(Long id, Long userId);

    /**
     * Purge des sessions fermées, par la personne ou à leur échéance, appelée par le
     * {@link com.taskforce.tf_api.core.service.RetentionScheduler} : elles n'ouvrent plus rien.
     */
    @Modifying
    @Transactional
    @Query("DELETE FROM DesktopSession s WHERE s.revokedAt IS NOT NULL OR s.expiresAt < :now")
    int deleteClosed(@Param("now") LocalDateTime now);
}
