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

import com.taskforce.tf_api.core.enums.IssueStatusCategory;
import com.taskforce.tf_api.core.model.IssueStatus;

@Repository
public interface IssueStatusRepository extends JpaRepository<IssueStatus, Long> {

    List<IssueStatus> findByProjectIdOrderByPosition(Long projectId);

    Optional<IssueStatus> findByProjectIdAndIsDefaultTrue(Long projectId);

    boolean existsByProjectIdAndName(Long projectId, String name);

    /** Statut d'un projet par son nom (unique par projet) - pour le find-or-create de délégation. */
    Optional<IssueStatus> findByProjectIdAndName(Long projectId, String name);

    /**
     * Ajoute cette colonne à la fin du board du projet (position max + 1), custom et non par défaut, sauf s'il en a déjà une
     * de ce nom : une autre transaction qui l'ajoute en même temps fait attendre celle-ci sur l'index unique, puis elle
     * n'écrit rien, au lieu d'échouer sur {@code uq_issue_status_name}. Rend le nombre de lignes écrites ; l'appelant relit
     * ensuite celle qui est restée ({@link #findByProjectIdAndName}).
     */
    @Transactional
    @Modifying
    @Query(value = "INSERT INTO issue_statuses (project_id, name, color, category, position, is_default, created_at) "
        + "SELECT :projectId, :name, :color, CAST(:category AS issue_status_category), COALESCE(MAX(position), 0) + 1, false, "
        + ":createdAt FROM issue_statuses WHERE project_id = :projectId "
        + "ON CONFLICT (project_id, name) DO NOTHING", nativeQuery = true)
    int addIfAbsent(@Param("projectId") Long projectId, @Param("name") String name, @Param("category") String category,
                    @Param("color") String color, @Param("createdAt") LocalDateTime createdAt);

    @Query("SELECT s FROM IssueStatus s WHERE s.project.id = :projectId AND s.category = :category ORDER BY s.position")
    List<IssueStatus> findByProjectIdAndCategory(
        @Param("projectId") Long projectId,
        @Param("category") IssueStatusCategory category
    );
}
