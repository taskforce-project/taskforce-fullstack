package com.taskforce.tf_api.core.service;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.model.AuditLog;
import com.taskforce.tf_api.core.repository.AuditLogRepository;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Journal d'audit (RGPD C11.1 + sécurité C21). Enregistre les actions sensibles.
 *
 * <p>L'enregistrement est <b>best-effort</b> et en {@code REQUIRES_NEW} : un échec d'audit ne casse
 * jamais l'action métier, et l'entrée persiste même si la transaction métier est annulée (utile pour
 * auditer une tentative refusée). Une entrée qui décrit un changement s'écrit plutôt après sa validation
 * ({@link #recordAfterCommit}).</p>
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class AuditService {

    // Actions auditées (constantes pour cohérence des filtres).
    public static final String USER_LOGIN        = "USER_LOGIN";
    public static final String ROLE_CHANGED      = "ROLE_CHANGED";
    public static final String MEMBER_REMOVED    = "MEMBER_REMOVED";
    public static final String WORKSPACE_DELETED = "WORKSPACE_DELETED";
    public static final String GDPR_EXPORT       = "GDPR_EXPORT";
    public static final String GDPR_DELETE       = "GDPR_DELETE";
    public static final String REDISTRIBUTION_APPLY = "REDISTRIBUTION_APPLY";
    /**
     * Ce qui engage tout l'espace auprès de ses outils (séance n°23, R160) : l'application de l'entreprise saisie ou
     * retirée, une connexion partagée faite ou défaite, l'endroit où TaskForce range ce qu'il écrit. Le détail dit ce
     * qui a changé ({@code change}), jamais un secret, un jeton, ni l'adresse entière d'un serveur.
     */
    public static final String COMPANY_APP_CHANGED = "COMPANY_APP_CHANGED";
    public static final String SHARED_CONNECTION_CHANGED = "SHARED_CONNECTION_CHANGED";
    public static final String STORAGE_TARGET_CHANGED = "STORAGE_TARGET_CHANGED";
    /**
     * L'objectif d'un projet posé ou retiré (la vue du workflow, lot W1). Le détail dit le changement ({@code change} :
     * {@code set} ou {@code cleared}), le nombre de critères et s'il y a une date visée (pour un retrait : ceux de
     * l'objectif retiré), jamais le texte du but ni des critères.
     */
    public static final String PROJECT_OBJECTIVE_CHANGED = "PROJECT_OBJECTIVE_CHANGED";
    /**
     * Un fichier de projet importé, et d'où il vient selon la personne qui l'importe ({@code from} : {@code mine},
     * {@code someone-else}, ou {@code transfer} pour le transfert direct de l'app desktop) : le niveau des textes qu'il
     * apporte en dépend (ADR-032). L'entrée s'écrit avec l'import ({@link #recordWithin}).
     */
    public static final String PROJECT_IMPORTED = "PROJECT_IMPORTED";
    /** Un fichier d'espace importé, et d'où il vient selon la personne, comme {@link #PROJECT_IMPORTED}. */
    public static final String WORKSPACE_IMPORTED = "WORKSPACE_IMPORTED";

    private final AuditLogRepository auditLogRepository;
    private final ObjectMapper objectMapper;
    private final PlatformTransactionManager transactionManager;

    /**
     * Enregistre une action une fois validée la transaction qui la fait (séance n°23, R160) : une entrée ne décrit
     * jamais un changement annulé ensuite. Elle s'écrit alors dans sa propre transaction ; sans transaction en cours,
     * tout de suite. Best-effort, comme {@link #record} : un échec du journal ne remonte jamais.
     */
    public void recordAfterCommit(Long workspaceId, Long actorUserId, String action,
                                  String entityType, String entityId, Map<String, Object> details) {
        Map<String, Object> copy = details == null ? null : new LinkedHashMap<>(details);
        Runnable write = () -> {
            try {
                TransactionTemplate own = new TransactionTemplate(transactionManager);
                own.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
                own.executeWithoutResult(status -> record(workspaceId, actorUserId, action, entityType, entityId, copy));
            } catch (Exception ex) {
                log.warn("Échec d'écriture du journal d'audit (action={}): {}", action, ex.getMessage());
            }
        };
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    write.run();
                }
            });
        } else {
            write.run();
        }
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void record(Long workspaceId, Long actorUserId, String action,
                       String entityType, String entityId, Map<String, Object> details) {
        try {
            AuditLog entry = AuditLog.builder()
                .workspaceId(workspaceId)
                .actorUserId(actorUserId)
                .action(action)
                .entityType(entityType)
                .entityId(entityId)
                .details(details != null ? toJson(details) : null)
                .build();
            auditLogRepository.save(entry);
        } catch (Exception ex) {
            log.warn("Échec d'écriture du journal d'audit (action={}): {}", action, ex.getMessage());
        }
    }

    /**
     * Enregistre une action dans la transaction qui la fait, sans rien avaler : l'entrée et le changement qu'elle décrit
     * vont ensemble, et un journal qui ne s'écrit pas annule le changement. Pour ce que le serveur doit pouvoir montrer
     * plus tard, comme la réponse d'une personne à l'import d'un fichier.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordWithin(Long workspaceId, Long actorUserId, String action,
                             String entityType, String entityId, Map<String, Object> details) {
        auditLogRepository.save(AuditLog.builder()
            .workspaceId(workspaceId)
            .actorUserId(actorUserId)
            .action(action)
            .entityType(entityType)
            .entityId(entityId)
            .details(details != null ? toJson(details) : null)
            .build());
    }

    /** Raccourci sans entité ni détails. */
    public void record(Long workspaceId, Long actorUserId, String action) {
        record(workspaceId, actorUserId, action, null, null, null);
    }

    @Transactional(readOnly = true)
    public List<AuditLog> listForWorkspace(Long workspaceId, int limit) {
        return auditLogRepository.findByWorkspaceIdOrderByCreatedAtDesc(workspaceId, PageRequest.of(0, limit));
    }

    private String toJson(Map<String, Object> value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception ex) {
            return null;
        }
    }
}
