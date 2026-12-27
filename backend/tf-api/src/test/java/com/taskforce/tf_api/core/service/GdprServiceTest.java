package com.taskforce.tf_api.core.service;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.test.util.ReflectionTestUtils;

import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.IssueWorklogRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.service.delivery.MissionEvidenceService;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Tests unitaires - {@link GdprService} (TF-ACCT-DELETE : suppression en 2 temps + passage de flambeau).
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("GdprService")
class GdprServiceTest {

    @Mock private UserRepository userRepository;
    @Mock private WorkspaceMemberRepository workspaceMemberRepository;
    @Mock private IssueWorklogRepository issueWorklogRepository;
    @Mock private KeycloakService keycloakService;
    @Mock private AuditService auditService;
    @Mock private JdbcTemplate jdbcTemplate;
    @Mock private MissionEvidenceService missionEvidence;
    @Mock private ApplicationEventPublisher events;

    private GdprService service;

    @BeforeEach
    void setup() {
        service = new GdprService(userRepository, workspaceMemberRepository, issueWorklogRepository,
            keycloakService, auditService, jdbcTemplate, missionEvidence, events);
        ReflectionTestUtils.setField(service, "graceDays", 30);
    }

    private User user(Long id) {
        return User.builder().id(id).email("pierre@ex.com").keycloakId("kc-" + id).isActive(true).build();
    }

    @Test
    @DisplayName("deleteMyAccount : PLANIFIE (grâce), ne purge rien, renvoie la date de purge")
    void delete_schedules_only() {
        User u = user(1L);
        when(userRepository.findById(1L)).thenReturn(Optional.of(u));

        LocalDateTime purgeAt = service.deleteMyAccount(1L);

        assertThat(u.getDeletionScheduledAt()).isNotNull();
        assertThat(purgeAt).isAfter(LocalDateTime.now().plusDays(29));
        // Rien n'est détruit à l'étape 1 : aucune écriture SQL, aucune suppression Keycloak.
        org.mockito.Mockito.verifyNoInteractions(jdbcTemplate);
        verify(keycloakService, never()).deleteUser(anyString());
    }

    @Test
    @DisplayName("restoreMyAccount : efface la suppression planifiée")
    void restore_clears_schedule() {
        User u = user(1L);
        u.setDeletionScheduledAt(LocalDateTime.now().minusDays(2));
        when(userRepository.findById(1L)).thenReturn(Optional.of(u));

        service.restoreMyAccount(1L);

        assertThat(u.getDeletionScheduledAt()).isNull();
        verify(userRepository).save(u);
    }

    @Test
    @DisplayName("findExpiredForPurge : mappe les comptes au-delà du délai vers leurs ids")
    void find_expired_maps_ids() {
        when(userRepository.findByDeletionScheduledAtBefore(any()))
            .thenReturn(List.of(user(3L), user(7L)));

        assertThat(service.findExpiredForPurge()).containsExactly(3L, 7L);
    }

    @Test
    @DisplayName("purgeAccount : workspace partagé transféré (flambeau), solo supprimé, row anonymisé")
    @SuppressWarnings("unchecked")
    void purge_transfers_shared_deletes_solo() {
        User u = user(1L);
        u.setDeletionScheduledAt(LocalDateTime.now().minusDays(31));
        when(userRepository.findById(1L)).thenReturn(Optional.of(u));
        // 2 workspaces possédés : 10 (partagé) et 20 (solo).
        when(jdbcTemplate.queryForList(org.mockito.ArgumentMatchers.contains("FROM workspaces"), eq(Long.class), any()))
            .thenReturn(List.of(10L, 20L));
        // Son équipe du service en ligne (30), dont elle est le membre OWNER, qui passe à son admin le plus ancien (77).
        when(jdbcTemplate.query(org.mockito.ArgumentMatchers.startsWith("SELECT organization_id FROM organization_members"),
            any(ResultSetExtractor.class), eq(1L))).thenReturn(30L);
        when(jdbcTemplate.query(eq("SELECT id FROM organizations WHERE id = ? FOR UPDATE"), any(ResultSetExtractor.class),
            eq(30L))).thenReturn(null);
        when(jdbcTemplate.query(org.mockito.ArgumentMatchers.startsWith("SELECT role FROM organization_members"),
            any(ResultSetExtractor.class), eq(1L), eq(30L))).thenReturn("OWNER");
        when(jdbcTemplate.query(org.mockito.ArgumentMatchers.contains("ORDER BY role = 'ADMIN' DESC"), any(ResultSetExtractor.class),
            eq(30L))).thenReturn(77L);
        // Aucune page de paiement ouverte, et une équipe qui n'a jamais payé par Stripe : ni client ni abonnement, rien à
        // fermer ni à effacer chez Stripe.
        when(jdbcTemplate.query(org.mockito.ArgumentMatchers.startsWith("SELECT session_id FROM stripe_checkouts"),
            any(ResultSetExtractor.class), eq(1L))).thenReturn(null);
        when(jdbcTemplate.query(org.mockito.ArgumentMatchers.startsWith("SELECT stripe_customer_id FROM organizations"),
            any(ResultSetExtractor.class), eq(30L))).thenReturn(null);
        when(jdbcTemplate.query(org.mockito.ArgumentMatchers.startsWith("SELECT stripe_subscription_id FROM organizations"),
            any(ResultSetExtractor.class), eq(30L))).thenReturn(null);
        // ws 10 → héritier 99 ; ws 20 → aucun (solo).
        when(jdbcTemplate.query(anyString(), any(ResultSetExtractor.class), eq(10L), eq(1L))).thenReturn(99L);
        when(jdbcTemplate.query(anyString(), any(ResultSetExtractor.class), eq(20L), eq(1L))).thenReturn(null);
        // R159 de #551, troisième tour, c-g : les logins GitHub que TaskForce connaît de ce compte.
        when(jdbcTemplate.queryForList(org.mockito.ArgumentMatchers.contains("FROM integrations"), eq(String.class), eq(1L)))
            .thenReturn(List.of("ada-gh"));
        when(missionEvidence.forgetPerson(1L, List.of("ada-gh"))).thenReturn(3);

        service.purgeAccount(1L);

        // R159, M6 : ce que les dossiers des missions gardent de la personne s'efface, et l'audit dit combien de dossiers.
        verify(missionEvidence).forgetPerson(1L, List.of("ada-gh"));
        @SuppressWarnings("rawtypes")
        ArgumentCaptor<java.util.Map<String, Object>> audit = (ArgumentCaptor) ArgumentCaptor.forClass(java.util.Map.class);
        verify(auditService).record(any(), eq(1L), eq(AuditService.GDPR_DELETE), eq("User"), eq("1"), audit.capture());
        assertThat(audit.getValue()).containsEntry("missionDossiersErased", 3);
        // Passage de flambeau sur le partagé, suppression du solo.
        verify(jdbcTemplate).update("UPDATE workspaces SET owner_id = ? WHERE id = ?", 99L, 10L);
        verify(jdbcTemplate).update("DELETE FROM workspaces WHERE id = ?", 20L);
        // L'équipe se verrouille et le rôle se relit après (deux membres qui s'effacent en même temps passent l'un après
        // l'autre), la personne la quitte, puis son héritier en devient le propriétaire : une équipe n'a qu'un OWNER.
        org.mockito.InOrder handover = org.mockito.Mockito.inOrder(jdbcTemplate);
        handover.verify(jdbcTemplate).query(eq("SELECT id FROM organizations WHERE id = ? FOR UPDATE"),
            any(ResultSetExtractor.class), eq(30L));
        handover.verify(jdbcTemplate).query(org.mockito.ArgumentMatchers.startsWith("SELECT role FROM organization_members"),
            any(ResultSetExtractor.class), eq(1L), eq(30L));
        handover.verify(jdbcTemplate).update("DELETE FROM organization_members WHERE user_id = ?", 1L);
        handover.verify(jdbcTemplate).update(org.mockito.ArgumentMatchers.startsWith("UPDATE organization_members SET role = 'OWNER'"),
            eq(30L), eq(77L));
        // Ses identifiants Stripe s'effacent de l'équipe qu'elle laisse, qu'elle ait payé ou non.
        handover.verify(jdbcTemplate).update(org.mockito.ArgumentMatchers.contains("stripe_customer_id = NULL"), eq(30L));
        org.mockito.Mockito.verifyNoInteractions(events);
        // Anonymisation + purge marquée terminée + accès IdP coupé.
        assertThat(u.getEmail()).isEqualTo("deleted-1@anonymized.invalid");
        assertThat(u.getIsActive()).isFalse();
        assertThat(u.getDeletionScheduledAt()).isNull();
        verify(keycloakService).deleteUser("kc-1"); // pas de tx active en test → after-commit exécuté immédiatement
    }

    @Test
    @DisplayName("deleteMyAccountImmediately : purge SUR-LE-CHAMP sans planification préalable (anonymise + Keycloak)")
    @SuppressWarnings("unchecked")
    void immediate_delete_purges_now() {
        User u = user(1L); // jamais planifié (deletionScheduledAt = null)
        when(userRepository.findById(1L)).thenReturn(Optional.of(u));
        when(jdbcTemplate.queryForList(anyString(), eq(Long.class), any())).thenReturn(List.of()); // aucun workspace possédé
        // Aucune connexion GitHub faite par ce compte (R159 de #551, troisième tour, c-g).
        when(jdbcTemplate.queryForList(org.mockito.ArgumentMatchers.contains("FROM integrations"), eq(String.class), eq(1L)))
            .thenReturn(List.of());

        service.deleteMyAccountImmediately(1L);

        // Purge effectuée immédiatement : row anonymisé, accès coupé, identité IdP supprimée.
        assertThat(u.getEmail()).isEqualTo("deleted-1@anonymized.invalid");
        assertThat(u.getIsActive()).isFalse();
        assertThat(u.getDeletionScheduledAt()).isNull(); // remis à null par la purge
        verify(keycloakService).deleteUser("kc-1");
    }

    @Test
    @DisplayName("purgeAccount : suppression déjà annulée (deletionScheduledAt null) → no-op")
    void purge_noop_if_restored() {
        User u = user(1L); // deletionScheduledAt = null
        when(userRepository.findById(1L)).thenReturn(Optional.of(u));

        service.purgeAccount(1L);

        verify(userRepository, never()).save(any());
        verify(keycloakService, never()).deleteUser(anyString());
        verify(missionEvidence, never()).forgetPerson(anyLong());
        verify(missionEvidence, never()).forgetPerson(anyLong(), any());
    }
}
