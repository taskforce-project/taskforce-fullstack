package com.taskforce.tf_api.core.repository;

import java.util.List;
import java.util.Optional;

import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.taskforce.tf_api.core.model.WorkspaceSource;

/** Les sources de l'espace (ADR-032, V136), dans l'ordre où elles ont été données. */
@Repository
public interface WorkspaceSourceRepository extends JpaRepository<WorkspaceSource, Long> {

    /** Les sources de l'espace, avec qui les a données, la plus ancienne d'abord. */
    @EntityGraph(attributePaths = "addedBy")
    List<WorkspaceSource> findByWorkspaceIdOrderByAddedAtAscIdAsc(Long workspaceId);

    Optional<WorkspaceSource> findByIdAndWorkspaceId(Long id, Long workspaceId);

    boolean existsByWorkspaceIdAndUrl(Long workspaceId, String url);

    long countByWorkspaceId(Long workspaceId);
}
