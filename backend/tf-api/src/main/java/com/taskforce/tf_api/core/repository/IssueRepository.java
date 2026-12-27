package com.taskforce.tf_api.core.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import com.taskforce.tf_api.core.enums.IssuePriority;
import com.taskforce.tf_api.core.enums.IssueStatusCategory;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.TextOrigin;

@Repository
public interface IssueRepository extends JpaRepository<Issue, Long> {

    /** Nombre total d'issues d'un workspace (tous projets) — pour le plafond du forfait Free. */
    @Query("SELECT COUNT(i) FROM Issue i WHERE i.project.workspace.id = :workspaceId")
    long countByWorkspaceId(@Param("workspaceId") Long workspaceId);

    /** Si l'une de ces issues de l'espace a été importée d'un outil de l'entreprise (séance n°22, R158). */
    boolean existsByIdInAndProjectWorkspaceIdAndImportedFromIsNotNull(java.util.Collection<Long> ids, Long workspaceId);

    /** Si le projet tient une issue importée d'un outil de l'entreprise (R158). */
    boolean existsByProjectIdAndImportedFromIsNotNull(Long projectId);

    /** Si l'espace tient une issue importée d'un outil de l'entreprise (R158). */
    boolean existsByProjectWorkspaceIdAndImportedFromIsNotNull(Long workspaceId);

    /**
     * Une issue dont un agent ou un modèle a marqué le texte ({@code Issue#writtenOrigin}) : les deux colonnes, toujours
     * lues ensemble (V140, V142).
     */
    String WRITTEN = "(i.writtenByAgent = true OR i.textFromTitles = true)";

    /** Si l'une de ces issues de l'espace a un texte qu'un agent a écrit, ou qu'un modèle a rédigé depuis des titres marqués. */
    @Query("SELECT COUNT(i) > 0 FROM Issue i WHERE i.id IN :ids AND i.project.workspace.id = :workspaceId AND " + WRITTEN)
    boolean existsWrittenIn(@Param("ids") java.util.Collection<Long> ids, @Param("workspaceId") Long workspaceId);

    /** Si le projet tient une issue dont un agent ou un modèle a marqué le texte (ADR-032, V142). */
    @Query("SELECT COUNT(i) > 0 FROM Issue i WHERE i.project.id = :projectId AND " + WRITTEN)
    boolean existsWrittenInProject(@Param("projectId") Long projectId);

    /** Si l'espace tient une issue dont un agent ou un modèle a marqué le texte (ADR-032, V142). */
    @Query("SELECT COUNT(i) > 0 FROM Issue i WHERE i.project.workspace.id = :workspaceId AND " + WRITTEN)
    boolean existsWrittenInWorkspace(@Param("workspaceId") Long workspaceId);

    /**
     * Les issues d'un projet dont le texte vient du dehors : importées d'un outil de l'entreprise, écrites par un agent par
     * TaskForce, ou rédigées par un modèle depuis des titres marqués (ADR-032, V142). L'agent à l'essai n'en lit pas le titre
     * parmi les autres issues du projet.
     */
    @Query("SELECT i.id FROM Issue i WHERE i.project.id = :projectId AND (i.importedFrom IS NOT NULL OR " + WRITTEN + ")")
    java.util.Set<Long> findIdsFromOutside(@Param("projectId") Long projectId);

    /** Si l'une de ces issues de l'espace tient un commentaire qu'un agent a écrit par TaskForce (V140, ADR-032). */
    @Query("""
        SELECT COUNT(c) > 0 FROM IssueComment c
        WHERE c.issue.id IN :ids AND c.issue.project.workspace.id = :workspaceId AND c.writtenByAgent = true
        """)
    boolean existsCommentByAgent(@Param("ids") java.util.Collection<Long> ids, @Param("workspaceId") Long workspaceId);

    /** Si l'une de ces issues de l'espace tient une ligne de checklist de ce niveau (V142) : un agent l'a écrite. */
    @Query("""
        SELECT COUNT(c) > 0 FROM Issue i JOIN IssueChecklistItem c ON c.issueId = i.id
        WHERE i.id IN :ids AND i.project.workspace.id = :workspaceId AND c.origin = :level
        """)
    boolean existsChecklistAt(@Param("ids") java.util.Collection<Long> ids, @Param("workspaceId") Long workspaceId,
                              @Param("level") TextOrigin level);

    /** Ces issues de l'espace qui tiennent une ligne de checklist de ce niveau, par leur clé (V142). */
    @Query("""
        SELECT DISTINCT p.identifier AS project, i.sequenceNumber AS number, i.importedFrom AS importedFrom,
               i.writtenByAgent AS writtenByAgent, i.textFromTitles AS textFromTitles
        FROM Issue i JOIN i.project p JOIN IssueChecklistItem c ON c.issueId = i.id
        WHERE i.id IN :ids AND p.workspace.id = :workspaceId AND c.origin = :level
        ORDER BY p.identifier, i.sequenceNumber
        """)
    List<FromOutside> findChecklistAt(@Param("ids") java.util.Collection<Long> ids, @Param("workspaceId") Long workspaceId,
                                      @Param("level") TextOrigin level);

    /**
     * Une issue dont le texte vient du dehors, par la clé de son projet et son numéro, et d'où il vient : importée d'un outil
     * de l'entreprise, ou écrite par un agent par TaskForce (ADR-032). La raison d'une demande du socle la nomme par sa clé
     * (R161 de #598, M1).
     */
    interface FromOutside {
        String getProject();

        Integer getNumber();

        String getImportedFrom();

        Boolean getWrittenByAgent();

        Boolean getTextFromTitles();

        default String key() {
            return getProject() + "-" + getNumber();
        }

        default boolean imported() {
            return getImportedFrom() != null;
        }

        /** Comme {@code Issue#writtenOrigin} : les deux colonnes ensemble. */
        default TextOrigin writtenOrigin() {
            return Boolean.TRUE.equals(getWrittenByAgent()) ? TextOrigin.TEXT
                : Boolean.TRUE.equals(getTextFromTitles()) ? TextOrigin.TITLES : TextOrigin.PEOPLE;
        }

        default boolean written() {
            return writtenOrigin().marked();
        }
    }

    /** Celles de ces issues de l'espace dont le texte vient du dehors, dans l'ordre de leur clé. */
    @Query("""
        SELECT p.identifier AS project, i.sequenceNumber AS number, i.importedFrom AS importedFrom,
               i.writtenByAgent AS writtenByAgent, i.textFromTitles AS textFromTitles
        FROM Issue i JOIN i.project p
        WHERE i.id IN :ids AND p.workspace.id = :workspaceId AND (i.importedFrom IS NOT NULL OR i.writtenByAgent = true
            OR i.textFromTitles = true)
        ORDER BY p.identifier, i.sequenceNumber
        """)
    List<FromOutside> findFromOutsideIn(@Param("ids") java.util.Collection<Long> ids, @Param("workspaceId") Long workspaceId);

    /** Les issues du projet dont le texte vient du dehors, dans l'ordre de leur clé. */
    @Query("""
        SELECT p.identifier AS project, i.sequenceNumber AS number, i.importedFrom AS importedFrom,
               i.writtenByAgent AS writtenByAgent, i.textFromTitles AS textFromTitles
        FROM Issue i JOIN i.project p
        WHERE p.id = :projectId AND (i.importedFrom IS NOT NULL OR i.writtenByAgent = true
            OR i.textFromTitles = true)
        ORDER BY i.sequenceNumber
        """)
    List<FromOutside> findFromOutsideOfProject(@Param("projectId") Long projectId);

    /** Les issues de l'espace dont le texte vient du dehors, dans l'ordre de leur clé. */
    @Query("""
        SELECT p.identifier AS project, i.sequenceNumber AS number, i.importedFrom AS importedFrom,
               i.writtenByAgent AS writtenByAgent, i.textFromTitles AS textFromTitles
        FROM Issue i JOIN i.project p
        WHERE p.workspace.id = :workspaceId AND (i.importedFrom IS NOT NULL OR i.writtenByAgent = true
            OR i.textFromTitles = true)
        ORDER BY p.identifier, i.sequenceNumber
        """)
    List<FromOutside> findFromOutsideOfWorkspace(@Param("workspaceId") Long workspaceId);

    /** Celles de ces issues de l'espace qui tiennent un commentaire qu'un agent a écrit par TaskForce, dans l'ordre de leur clé. */
    @Query("""
        SELECT DISTINCT p.identifier AS project, i.sequenceNumber AS number, i.importedFrom AS importedFrom,
               i.writtenByAgent AS writtenByAgent, i.textFromTitles AS textFromTitles
        FROM IssueComment c JOIN c.issue i JOIN i.project p
        WHERE i.id IN :ids AND p.workspace.id = :workspaceId AND c.writtenByAgent = true
        ORDER BY p.identifier, i.sequenceNumber
        """)
    List<FromOutside> findCommentedByAgentIn(@Param("ids") java.util.Collection<Long> ids,
                                             @Param("workspaceId") Long workspaceId);

    /** Ce que porte un projet, compté, et quand le plus récent a changé : une ligne par projet. */
    interface ProjectCount {
        Long getProjectId();
        Long getTotal();
        LocalDateTime getChangedAt();
    }

    /** Les issues non archivées de chaque projet de l'espace, et leur dernier changement : ce que Cortex lit (R125). */
    @Query("""
        SELECT i.project.id AS projectId, COUNT(i) AS total, MAX(i.updatedAt) AS changedAt FROM Issue i
        WHERE i.project.workspace.id = :workspaceId AND i.archivedAt IS NULL
        GROUP BY i.project.id
        """)
    List<ProjectCount> countByProject(@Param("workspaceId") Long workspaceId);

    /** Issues actives d'un projet (hors archivées), épinglées d'abord puis sequence_number desc */
    @Query("""
        SELECT i FROM Issue i
        WHERE i.project.id = :projectId
          AND i.archivedAt IS NULL
        ORDER BY i.pinned DESC, i.sequenceNumber DESC
        """)
    Page<Issue> findByProjectIdOrderBySequenceNumberDesc(@Param("projectId") Long projectId, Pageable pageable);

    /** Issues d'un projet avec un statut précis */
    List<Issue> findByProjectIdAndStatusIdOrderBySequenceNumberDesc(Long projectId, Long statusId);

    /** Issues par catégorie de statut */
    @Query("""
        SELECT i FROM Issue i
        WHERE i.project.id = :projectId
          AND i.status.category = :category
        ORDER BY i.sequenceNumber DESC
        """)
    List<Issue> findByProjectIdAndStatusCategory(
        @Param("projectId") Long projectId,
        @Param("category") IssueStatusCategory category
    );

    /** Issues assignées à un utilisateur dans un projet */
    List<Issue> findByProjectIdAndAssigneeIdOrderBySequenceNumberDesc(Long projectId, Long assigneeId);

    /** Issues par priorité */
    List<Issue> findByProjectIdAndPriorityOrderBySequenceNumberDesc(Long projectId, IssuePriority priority);

    /** Sous-issues d'une issue */
    List<Issue> findByParentIdOrderBySequenceNumberAsc(Long parentId);

    /** Issues sans parent (premier niveau) */
    List<Issue> findByProjectIdAndParentIsNullOrderBySequenceNumberDesc(Long projectId);

    Optional<Issue> findByProjectIdAndSequenceNumber(Long projectId, Integer sequenceNumber);

    /** Nombre d'issues d'un projet dans un statut donné (pour auto-assign position) */
    long countByProjectIdAndStatusId(Long projectId, Long statusId);

    /** Nombre total d'issues d'un projet (pour les compteurs de ProjectResponse) */
    long countByProjectId(Long projectId);

    /** Compte les issues ouvertes (non COMPLETED/CANCELLED) */
    @Query("""
        SELECT COUNT(i) FROM Issue i
        WHERE i.project.id = :projectId
          AND i.status.category NOT IN ('COMPLETED', 'CANCELLED')
        """)
    long countOpenIssues(@Param("projectId") Long projectId);

    /** Toutes les issues d'un projet pour le kanban (sans pagination) */
    @Query("""
        SELECT i FROM Issue i
        LEFT JOIN FETCH i.status
        LEFT JOIN FETCH i.type
        LEFT JOIN FETCH i.assignee
        LEFT JOIN FETCH i.labels
        WHERE i.project.id = :projectId
          AND i.parent IS NULL
          AND i.archivedAt IS NULL
        ORDER BY i.pinned DESC, i.status.position ASC, i.position ASC, i.sequenceNumber DESC
        """)
    List<Issue> findForKanban(@Param("projectId") Long projectId);

    /**
     * Les sous-issues d'un projet, chacune avec son parent et leur statut (la vue du workflow, R166) : le lien que la liste
     * du kanban ne porte pas, elle qui ne prend que le premier niveau. Sans les issues archivées, d'un côté comme de l'autre.
     */
    @Query("""
        SELECT i FROM Issue i
        JOIN FETCH i.status
        JOIN FETCH i.parent p JOIN FETCH p.status
        WHERE i.project.id = :projectId AND p.project.id = :projectId
          AND i.archivedAt IS NULL AND p.archivedAt IS NULL
        ORDER BY p.sequenceNumber ASC, i.sequenceNumber ASC
        """)
    List<Issue> findSubIssues(@Param("projectId") Long projectId);

    /** Issues assignées à un utilisateur sur TOUT le workspace (vue My Work) — évite le N+1 côté front */
    @Query("""
        SELECT DISTINCT i FROM Issue i
        LEFT JOIN FETCH i.status
        LEFT JOIN FETCH i.type
        LEFT JOIN FETCH i.assignee
        LEFT JOIN FETCH i.labels
        WHERE i.project.workspace.slug = :slug
          AND i.assignee.id = :assigneeId
        ORDER BY i.sequenceNumber DESC
        """)
    List<Issue> findByWorkspaceSlugAndAssigneeId(@Param("slug") String slug,
                                                 @Param("assigneeId") Long assigneeId);

    /**
     * La recherche de la fenêtre (Ctrl+K, le « @ » et le « + » du compositeur, R123 et R124) : les issues non archivées
     * des projets donnés, par leur titre ou par leur clé (le préfixe du projet, puis le début du numéro), la clé exacte
     * d'abord, puis les dernières changées.
     */
    @Query("""
        SELECT i FROM Issue i
        JOIN FETCH i.project p
        LEFT JOIN FETCH i.status
        WHERE p.id IN :projectIds
          AND i.archivedAt IS NULL
          AND (LOWER(i.title) LIKE :title ESCAPE '!'
               OR (UPPER(p.identifier) = :prefix AND CAST(i.sequenceNumber AS String) LIKE :number))
        ORDER BY CASE WHEN UPPER(p.identifier) = :prefix AND i.sequenceNumber = :exact THEN 0 ELSE 1 END,
                 i.updatedAt DESC NULLS LAST, i.id DESC
        """)
    List<Issue> searchInProjects(@Param("projectIds") List<Long> projectIds, @Param("title") String title,
                                 @Param("prefix") String prefix, @Param("number") String number,
                                 @Param("exact") Integer exact, org.springframework.data.domain.Pageable page);

    /** Les dernières issues changées des projets donnés, non archivées : la liste du « @ » avant le premier caractère. */
    @Query("""
        SELECT i FROM Issue i
        JOIN FETCH i.project p
        LEFT JOIN FETCH i.status
        WHERE p.id IN :projectIds
          AND i.archivedAt IS NULL
        ORDER BY i.updatedAt DESC NULLS LAST, i.id DESC
        """)
    List<Issue> findRecentInProjects(@Param("projectIds") List<Long> projectIds,
                                     org.springframework.data.domain.Pageable page);

    /** Issues ouvertes, assignées, dont l'échéance est <= horizon (job d'alertes dueSoon/overdue) */
    @Query("""
        SELECT i FROM Issue i
        LEFT JOIN FETCH i.assignee
        WHERE i.assignee IS NOT NULL
          AND i.dueDate IS NOT NULL
          AND i.dueDate <= :horizon
          AND i.status.category NOT IN ('COMPLETED', 'CANCELLED')
        """)
    List<Issue> findOpenAssignedDueOnOrBefore(@Param("horizon") java.time.LocalDate horizon);

    // -------------------------------------------------------------------------
    // Analytics
    // -------------------------------------------------------------------------

    /** Nombre d'issues créées dans une plage pour une liste de projets */
    @Query("""
        SELECT COUNT(i) FROM Issue i
        WHERE i.project.id IN :projectIds
          AND i.createdAt >= :start AND i.createdAt < :end
        """)
    long countCreatedBetween(@Param("projectIds") List<Long> projectIds,
                             @Param("start") LocalDateTime start,
                             @Param("end") LocalDateTime end);

    /** Nombre d'issues complétées dans une plage pour une liste de projets */
    @Query("""
        SELECT COUNT(i) FROM Issue i
        WHERE i.project.id IN :projectIds
          AND i.completedAt >= :start AND i.completedAt < :end
        """)
    long countCompletedBetween(@Param("projectIds") List<Long> projectIds,
                               @Param("start") LocalDateTime start,
                               @Param("end") LocalDateTime end);

    /** Issues complétées dans une plage (pour calcul du temps de résolution) */
    @Query("""
        SELECT i FROM Issue i
        WHERE i.project.id IN :projectIds
          AND i.completedAt >= :start AND i.completedAt < :end
        """)
    List<Issue> findCompletedBetween(@Param("projectIds") List<Long> projectIds,
                                     @Param("start") LocalDateTime start,
                                     @Param("end") LocalDateTime end);

    /** Issues planifiées (avec startDate ou dueDate) pour tous les projets du workspace — utilisé par la roadmap */
    @Query("""
        SELECT i FROM Issue i
        LEFT JOIN FETCH i.status
        LEFT JOIN FETCH i.type
        LEFT JOIN FETCH i.assignee
        WHERE i.project.workspace.slug = :slug
          AND (i.startDate IS NOT NULL OR i.dueDate IS NOT NULL)
        ORDER BY COALESCE(i.startDate, i.dueDate) ASC
        """)
    List<Issue> findScheduledByWorkspaceSlug(@Param("slug") String slug);

    /**
     * Activité quotidienne d'un projet (QA2-32) : nombre d'issues créées par jour
     * sur les `since` derniers jours. Native (date_trunc Postgres).
     * Retourne des lignes [day:String 'YYYY-MM-DD', count:Long].
     */
    @Query(value = """
        SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
               COUNT(*) AS cnt
        FROM issues
        WHERE project_id = :projectId
          AND created_at >= :since
        GROUP BY 1
        ORDER BY 1
        """, nativeQuery = true)
    List<Object[]> countCreatedByDay(@Param("projectId") Long projectId,
                                     @Param("since") LocalDateTime since);

    /** Nombre d'issues ouvertes par assignee dans une liste de projets */
    @Query("""
        SELECT i.assignee.id, COUNT(i)
        FROM Issue i
        WHERE i.project.id IN :projectIds
          AND i.assignee IS NOT NULL
          AND i.status.category NOT IN ('COMPLETED', 'CANCELLED')
        GROUP BY i.assignee.id
        """)
    List<Object[]> countOpenIssuesGroupedByAssignee(@Param("projectIds") List<Long> projectIds);

    /**
     * Charge de travail par échéance (US-022) : issues OUVERTES (statut hors COMPLETED/CANCELLED),
     * assignées, dont la dueDate tombe dans [from, to), groupées par assignee + jour d'échéance.
     * Native (Postgres) : le statut vit dans issue_statuses, jointure nécessaire.
     * Retourne des lignes [userId:Long, day:String 'YYYY-MM-DD', count:Long].
     */
    @Query(value = """
        SELECT i.assignee_id AS user_id,
               to_char(i.due_date, 'YYYY-MM-DD') AS day,
               COUNT(*) AS cnt
        FROM issues i
        JOIN issue_statuses s ON s.id = i.status_id
        WHERE i.project_id IN (:projectIds)
          AND i.assignee_id IS NOT NULL
          AND i.due_date IS NOT NULL
          AND i.due_date >= :from
          AND i.due_date <  :to
          AND s.category::text NOT IN ('COMPLETED', 'CANCELLED')
        GROUP BY i.assignee_id, to_char(i.due_date, 'YYYY-MM-DD')
        """, nativeQuery = true)
    List<Object[]> countOpenIssuesByAssigneeAndDueDate(@Param("projectIds") List<Long> projectIds,
                                                       @Param("from") java.time.LocalDate from,
                                                       @Param("to") java.time.LocalDate to);

    /**
     * Un brouillon de spec vient d'être rédigé pour l'issue, depuis des entrées de niveau {@code level} (V142) : le pire des
     * brouillons rédigés depuis la dernière approbation reste. Une seule mise à jour, qui verrouille la ligne : deux brouillons
     * en parallèle laissent le pire des deux.
     */
    @Modifying
    @Query(value = """
        UPDATE issues SET spec_draft_origin = :level
        WHERE id = :id AND (spec_draft_origin IS NULL OR (:level = 'TEXT' AND spec_draft_origin <> 'TEXT')
            OR (:level = 'TITLES' AND spec_draft_origin = 'PEOPLE'))
        """, nativeQuery = true)
    int recordSpecDraft(@Param("id") Long id, @Param("level") String level);

    /**
     * Le niveau des brouillons de spec de l'issue, la ligne verrouillée jusqu'à la fin de la transaction, ou null quand aucun
     * brouillon n'est connu (V142). L'approbation le lit puis le remet à null ({@link #clearSpecDraft}) dans la même
     * transaction : un brouillon rédigé entre-temps attend, et vaut pour l'approbation suivante.
     */
    @Query(value = "SELECT spec_draft_origin FROM issues WHERE id = :id FOR UPDATE", nativeQuery = true)
    String lockSpecDraft(@Param("id") Long id);

    /** Remet à null le niveau des brouillons de spec de l'issue, après son approbation (V142). */
    @Modifying
    @Query(value = "UPDATE issues SET spec_draft_origin = NULL WHERE id = :id", nativeQuery = true)
    int clearSpecDraft(@Param("id") Long id);
}
