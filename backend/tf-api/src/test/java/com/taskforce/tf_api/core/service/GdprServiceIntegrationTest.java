package com.taskforce.tf_api.core.service;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;

import com.taskforce.tf_api.core.enums.WorkspaceRole;
import com.taskforce.tf_api.core.event.PayerErasedEvent;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.model.WorkspaceMember;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.delivery.MissionEvidenceService;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

import jakarta.persistence.EntityManager;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.verify;

/**
 * Tests d'intégration (RGPD / données, priorité critique) — {@link GdprService}.
 * Portabilité (export JSON) + droit à l'effacement (anonymisation + coupure d'accès + audit).
 * Repos réels ; {@code JwtService} et {@code AuditService} mockés.
 */
@DisplayName("GdprService (intégration Postgres)")
@Import(GdprService.class)
@RecordApplicationEvents
class GdprServiceIntegrationTest extends AbstractIntegrationTest {

    @Autowired private GdprService gdprService;
    @Autowired private UserRepository userRepository;
    @Autowired private JdbcTemplate jdbcTemplate;
    @Autowired private EntityManager entityManager;
    @Autowired private WorkspaceRepository workspaceRepository;
    @Autowired private WorkspaceMemberRepository workspaceMemberRepository;
    @Autowired private ApplicationEvents events;

    @MockitoBean private KeycloakService keycloakService;
    @MockitoBean private AuditService auditService;
    /** Ce que la purge efface des dossiers des missions : MissionDossierIntegrationTest, contre la même base. */
    @MockitoBean private MissionEvidenceService missionEvidence;

    private User user;

    @BeforeEach
    void seed() {
        user = userRepository.save(User.builder()
            .keycloakId("kc-gdpr").email("gdpr@it.dev").displayName("RGPD User").isActive(true).build());
        Workspace ws = workspaceRepository.save(Workspace.builder().name("WS").slug("ws-gdpr").owner(user).build());
        workspaceMemberRepository.save(WorkspaceMember.builder().workspace(ws).user(user).role(WorkspaceRole.OWNER).build());
    }

    @Test
    @DisplayName("exportMyData renvoie profil + appartenances et journalise l'export")
    void export_returns_profile_and_memberships() {
        Map<String, Object> export = gdprService.exportMyData(user.getId());

        @SuppressWarnings("unchecked")
        Map<String, Object> profile = (Map<String, Object>) export.get("profile");
        assertThat(profile.get("email")).isEqualTo("gdpr@it.dev");
        assertThat((java.util.List<?>) export.get("workspaceMemberships")).hasSize(1);
        assertThat(export.get("twoStepVerification")).isEqualTo(Map.of("on", false));
        // Portabilité complète (C11.3) : le paquet inclut aussi compétences + temps saisi (listes présentes).
        assertThat(export).containsKeys("skillProfiles", "worklogs");
        assertThat(export.get("skillProfiles")).isInstanceOf(java.util.List.class);
        assertThat(export.get("worklogs")).isInstanceOf(java.util.List.class);

        verify(auditService).record(isNull(), eq(user.getId()), eq(AuditService.GDPR_EXPORT));
    }

    @Test
    @DisplayName("exportMyData rend ce que le compte garde : passkeys, ordinateurs, double authentification, dates, jamais un secret")
    void export_holds_what_the_account_keeps() {
        User other = userRepository.save(User.builder()
            .keycloakId("kc-other").email("other@it.dev").displayName("Other").isActive(true).build());
        for (User person : java.util.List.of(user, other)) {
            Long id = person.getId();
            jdbcTemplate.update("UPDATE users SET passkey_handle = ? WHERE id = ?", "handle-" + id, id);
            jdbcTemplate.update("INSERT INTO user_credentials (credential_id, user_entity_user_id, public_key, backup_eligible, "
                + "backup_state, label, created, last_used) VALUES (?, ?, 'secret'::bytea, false, false, ?, '2026-12-01', "
                + "'2026-12-02')", "secret-passkey-" + id, "handle-" + id, "Phone of " + person.getDisplayName());
            jdbcTemplate.update("INSERT INTO desktop_sessions (user_id, name, token_hash, expires_at, last_used_at, created_at, "
                + "updated_at) VALUES (?, ?, ?, now(), '2026-12-04', '2026-12-03', now())",
                id, "Computer of " + person.getDisplayName(), "secret-token-" + id);
            jdbcTemplate.update("INSERT INTO user_two_factor (user_id, secret, enabled, confirmed_at) VALUES (?, ?, true, "
                + "'2026-12-05')", id, "SECRET-TOTP-" + id);
            jdbcTemplate.update("INSERT INTO audit_logs (actor_user_id, action, created_at) VALUES (?, 'USER_LOGIN', "
                + "'2026-12-06')", id);
        }
        // Un ordinateur déconnecté, gardé jusqu'au travail de nuit.
        jdbcTemplate.update("INSERT INTO desktop_sessions (user_id, name, token_hash, expires_at, last_used_at, created_at, "
            + "updated_at, revoked_at) VALUES (?, 'Old laptop', 'secret-old-token', now(), '2026-12-08', '2026-12-07', now(), "
            + "'2026-12-09')", user.getId());
        // Ce que la personne fait dans un espace est au journal de cet espace.
        jdbcTemplate.update("INSERT INTO audit_logs (workspace_id, actor_user_id, action) VALUES (?, ?, 'ROLE_CHANGED')",
            workspaceRepository.findBySlug("ws-gdpr").orElseThrow().getId(), user.getId());
        entityManager.clear(); // lus à nouveau, avec ce que ces lignes viennent d'écrire

        Map<String, Object> export = gdprService.exportMyData(user.getId());

        assertThat(export.get("passkeys")).isEqualTo(java.util.List.of(
            Map.of("name", "Phone of RGPD User", "addedAt", day(1), "lastUsedAt", day(2))));
        assertThat(export.get("connectedComputers")).isEqualTo(java.util.List.of(
            Map.of("name", "Computer of RGPD User", "signedInAt", day(3), "lastOpenedAt", day(4)),
            Map.of("name", "Old laptop", "signedInAt", day(7), "lastOpenedAt", day(8), "signedOutAt", day(9))));
        assertThat(export.get("twoStepVerification")).isEqualTo(Map.of("on", true, "turnedOnAt", day(5)));
        assertThat(export.get("accountEvents")).isEqualTo(java.util.List.of(Map.of("event", "USER_LOGIN", "at", day(6))));
        assertThat(export.toString()).doesNotContainIgnoringCase("secret").doesNotContain("Other");
    }

    private static java.time.LocalDateTime day(int dayOfDecember) {
        return java.time.LocalDate.of(2026, 12, dayOfDecember).atStartOfDay();
    }

    @Test
    @DisplayName("exportMyData lève ResourceNotFoundException pour un user inconnu")
    void export_unknown_user() {
        assertThatThrownBy(() -> gdprService.exportMyData(999_999L))
            .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("deleteMyAccount PLANIFIE (grâce) sans rien détruire ni anonymiser")
    void delete_schedules_grace() {
        gdprService.deleteMyAccount(user.getId());

        User reloaded = userRepository.findById(user.getId()).orElseThrow();
        assertThat(reloaded.getDeletionScheduledAt()).isNotNull(); // suppression planifiée
        assertThat(reloaded.getEmail()).isEqualTo("gdpr@it.dev");   // PAS encore anonymisé
        assertThat(reloaded.getIsActive()).isTrue();                // accès conservé (récupérable)
        // Rien n'est détruit à l'étape 1 : le workspace possédé est intact.
        assertThat(workspaceRepository.findBySlug("ws-gdpr")).isPresent();

        verify(auditService).record(isNull(), eq(user.getId()), eq(AuditService.GDPR_DELETE),
            eq("User"), eq(String.valueOf(user.getId())), org.mockito.ArgumentMatchers.any());
    }

    @Test
    @DisplayName("restoreMyAccount annule une suppression planifiée (récupération)")
    void restore_cancels_scheduled_deletion() {
        gdprService.deleteMyAccount(user.getId());
        gdprService.restoreMyAccount(user.getId());

        assertThat(userRepository.findById(user.getId()).orElseThrow().getDeletionScheduledAt()).isNull();
    }

    @Test
    @DisplayName("purgeAccount efface ce qui ouvrait le compte : passkeys, ordinateurs connectés, codes envoyés à l'adresse, "
        + "dernière page de paiement")
    void purge_erases_what_opened_the_account() {
        User other = userRepository.save(User.builder()
            .keycloakId("kc-other").email("other@it.dev").displayName("Other").jobTitle("Designer").isActive(true).build());
        jdbcTemplate.update("UPDATE users SET job_title = 'Engineer' WHERE id = ?", user.getId());
        for (User person : java.util.List.of(user, other)) {
            String handle = "handle-" + person.getId();
            jdbcTemplate.update("UPDATE users SET passkey_handle = ? WHERE id = ?", handle, person.getId());
            jdbcTemplate.update("INSERT INTO user_credentials (credential_id, user_entity_user_id, public_key, backup_eligible, "
                + "backup_state, label) VALUES (?, ?, 'k'::bytea, false, false, 'Phone')", "cred-" + person.getId(), handle);
            jdbcTemplate.update("INSERT INTO desktop_sessions (user_id, name, token_hash, expires_at, created_at, updated_at) "
                + "VALUES (?, 'Windows', ?, now(), now(), now())", person.getId(), "hash-" + person.getId());
            jdbcTemplate.update("INSERT INTO stripe_checkouts (user_id, session_id, opened_at) VALUES (?, ?, now())",
                person.getId(), "cs_" + person.getId());
            jdbcTemplate.update("INSERT INTO otp_verification (id, otp_code, otp_type, otp_status, email, attempts, max_attempts, "
                + "expires_at, created_at) VALUES (gen_random_uuid(), '123456', 'PASSWORD_RESET', 'EXPIRED', ?, 0, 5, now(), now())",
                person.getEmail());
        }
        entityManager.clear(); // lus à nouveau, avec ce que ces lignes viennent d'écrire

        gdprService.deleteMyAccountImmediately(user.getId());
        entityManager.flush();

        assertThat(left("user_credentials", "user_entity_user_id", "handle-" + user.getId())).isZero();
        assertThat(left("desktop_sessions", "user_id", user.getId())).isZero();
        assertThat(left("stripe_checkouts", "user_id", user.getId())).isZero();
        // Sa page de paiement est notée pour être fermée chez Stripe, même sans équipe, et elle seule.
        List<Map<String, Object>> page = jdbcTemplate.queryForList("SELECT stripe_customer_id, stripe_subscription_id "
            + "FROM stripe_erasures WHERE stripe_checkout_session_id = ?", "cs_" + user.getId());
        assertThat(page).hasSize(1);
        assertThat(page.getFirst()).containsEntry("stripe_customer_id", null).containsEntry("stripe_subscription_id", null);
        assertThat(events.stream(PayerErasedEvent.class)).hasSize(1);
        assertThat(left("stripe_erasures", "stripe_checkout_session_id", "cs_" + other.getId())).isZero();
        assertThat(left("otp_verification", "email", "gdpr@it.dev")).isZero();
        assertThat(jdbcTemplate.queryForMap("SELECT job_title, passkey_handle FROM users WHERE id = ?", user.getId()))
            .containsEntry("job_title", null)
            .containsEntry("passkey_handle", null);
        // Les autres gardent tout.
        assertThat(left("user_credentials", "user_entity_user_id", "handle-" + other.getId())).isOne();
        assertThat(left("desktop_sessions", "user_id", other.getId())).isOne();
        assertThat(left("stripe_checkouts", "user_id", other.getId())).isOne();
        assertThat(left("otp_verification", "email", "other@it.dev")).isOne();
    }

    /**
     * Une équipe du service en ligne (modules/licensing), et ses membres avec leur rôle, du plus ancien au plus récent :
     * son propriétaire est son membre OWNER.
     */
    private Long team(String name, Object... membersAndRoles) {
        Long id = jdbcTemplate.queryForObject("INSERT INTO organizations (uuid, name, plan, seats, paid_until, "
            + "created_at, updated_at) VALUES (gen_random_uuid(), ?, 'GRANTED', 5, '2027-03-31', now(), now()) RETURNING id",
            Long.class, name);
        for (int i = 0; i < membersAndRoles.length; i += 2) {
            jdbcTemplate.update("INSERT INTO organization_members (organization_id, user_id, role, created_at, updated_at) "
                + "VALUES (?, ?, ?, now() - make_interval(days => ?), now())",
                id, ((User) membersAndRoles[i]).getId(), membersAndRoles[i + 1], 10 - i);
        }
        return id;
    }

    private User person(String name) {
        return userRepository.save(User.builder()
            .keycloakId("kc-" + name).email(name + "@it.dev").displayName(name).isActive(true).build());
    }

    @Test
    @DisplayName("exportMyData rend l'équipe de la personne et son rôle, sans les autres membres")
    void export_holds_the_team() {
        User other = person("teammate");
        team("Analytical Engines", other, "OWNER", user, "ADMIN");
        entityManager.clear();

        Map<String, Object> export = gdprService.exportMyData(user.getId());

        @SuppressWarnings("unchecked")
        Map<String, Object> team = (Map<String, Object>) export.get("team");
        assertThat(team).containsEntry("name", "Analytical Engines").containsEntry("plan", "GRANTED")
            .containsEntry("seats", 5).containsEntry("role", "ADMIN")
            .containsEntry("until", java.time.LocalDate.of(2027, 3, 31).atStartOfDay()).containsKey("joinedAt");
        assertThat(export.toString()).doesNotContain("teammate");
        assertThat(gdprService.exportMyData(person("alone").getId())).containsEntry("team", null);
    }

    @Test
    @DisplayName("purgeAccount : la personne quitte son équipe ; celle qu'elle possède passe à l'admin le plus ancien, ou s'efface")
    void purge_leaves_or_hands_over_the_team() {
        User member = person("member");
        User admin = person("admin");
        User newerAdmin = person("newer-admin");
        Long shared = team("Shared", user, "OWNER", member, "MEMBER", admin, "ADMIN", newerAdmin, "ADMIN");
        User owner = person("owner");
        Long other = team("Other", owner, "OWNER");
        User alone = person("alone-owner");
        Long solo = team("Solo", alone, "OWNER");
        entityManager.clear();

        gdprService.deleteMyAccountImmediately(user.getId());
        gdprService.deleteMyAccountImmediately(alone.getId());
        entityManager.flush();

        assertThat(left("organization_members", "user_id", user.getId())).isZero();
        assertThat(jdbcTemplate.queryForObject("SELECT user_id FROM organization_members WHERE organization_id = ? "
            + "AND role = 'OWNER'", Long.class, shared)).isEqualTo(admin.getId());
        assertThat(jdbcTemplate.queryForList("SELECT u.email || ' ' || m.role FROM organization_members m JOIN users u "
            + "ON u.id = m.user_id WHERE m.organization_id = ? ORDER BY u.email", String.class, shared))
            .containsExactly("admin@it.dev OWNER", "member@it.dev MEMBER", "newer-admin@it.dev ADMIN");
        assertThat(left("organizations", "id", solo)).isZero();
        assertThat(left("organization_members", "user_id", alone.getId())).isZero();
        // Une autre équipe ne bouge pas.
        assertThat(left("organizations", "id", other)).isOne();
        assertThat(left("organization_members", "user_id", owner.getId())).isOne();
    }

    /** L'abonnement Stripe d'une équipe, tel que les webhooks l'ont écrit (V141). */
    private void pays(Long team, String subscription, String status, String renewsAt, String paidUntil) {
        jdbcTemplate.update("UPDATE organizations SET plan = 'TEAM', stripe_customer_id = ?, stripe_subscription_id = ?, "
            + "subscription_status = ?, subscription_interval = 'MONTH', renews_at = CAST(? AS timestamp), "
            + "paid_until = CAST(? AS timestamp) WHERE id = ?",
            "cus_" + subscription, subscription, status, renewsAt, paidUntil, team);
    }

    @Test
    @DisplayName("purgeAccount de la propriétaire d'une équipe qui paie : ses identifiants Stripe s'effacent, la période payée "
        + "reste sans renouvellement, et son client Stripe est à effacer chez Stripe, avec l'abonnement qui courait")
    void purge_of_the_payer_stops_the_subscription() {
        User admin = person("heir");
        Long shared = team("Paying", user, "OWNER", admin, "ADMIN");
        pays(shared, "sub_shared", "active", "2027-01-31 00:00:00", "2027-02-07 00:00:00");
        jdbcTemplate.update("INSERT INTO stripe_checkouts (user_id, session_id, opened_at) VALUES (?, 'cs_paying', now())",
            user.getId());
        User alone = person("alone-payer");
        Long solo = team("Solo payer", alone, "OWNER");
        pays(solo, "sub_solo", "past_due", null, "2027-01-15 00:00:00");
        User ended = person("ended-payer");
        Long over = team("Over", ended, "OWNER", person("ended-heir"), "MEMBER");
        pays(over, "sub_over", "canceled", null, "2026-11-30 00:00:00");
        entityManager.clear();

        gdprService.deleteMyAccountImmediately(user.getId());
        gdprService.deleteMyAccountImmediately(alone.getId());
        gdprService.deleteMyAccountImmediately(ended.getId());
        entityManager.flush();

        Map<String, Object> handed = jdbcTemplate.queryForMap("SELECT plan, paid_until, renews_at, stripe_customer_id, "
            + "stripe_subscription_id, subscription_status, subscription_interval FROM organizations WHERE id = ?", shared);
        assertThat(handed.get("plan")).isEqualTo("TEAM");
        // La période payée, jusqu'à son renouvellement qui n'aura pas lieu, sans la marge d'un webhook en retard.
        assertThat(handed.get("paid_until")).hasToString("2027-01-31 00:00:00.0");
        assertThat(handed.get("renews_at")).isNull();
        assertThat(handed.get("stripe_customer_id")).isNull();
        assertThat(handed.get("stripe_subscription_id")).isNull();
        assertThat(handed.get("subscription_status")).isNull();
        assertThat(handed.get("subscription_interval")).isNull();
        assertThat(left("organizations", "id", solo)).isZero();
        assertThat(jdbcTemplate.queryForObject("SELECT stripe_customer_id FROM organizations WHERE id = ?", String.class,
            over)).isNull();
        // Chaque client Stripe, sa carte et son adresse, est à effacer chez Stripe, dans la transaction de la purge : avec
        // l'abonnement qui courait, et lui seul (celui qui était arrêté ne l'est pas une seconde fois).
        // Sa dernière page de paiement va sur la même ligne, pour être fermée chez Stripe.
        List<Map<String, Object>> erasures = jdbcTemplate.queryForList("SELECT id, stripe_customer_id, stripe_subscription_id, "
            + "stripe_checkout_session_id FROM stripe_erasures WHERE stripe_customer_id LIKE 'cus_sub_%' ORDER BY id");
        assertThat(erasures).extracting(row -> row.get("stripe_customer_id") + " " + row.get("stripe_subscription_id") + " "
                + row.get("stripe_checkout_session_id"))
            .containsExactlyInAnyOrder("cus_sub_shared sub_shared cs_paying", "cus_sub_solo sub_solo null",
                "cus_sub_over null null");
        assertThat(events.stream(PayerErasedEvent.class).map(PayerErasedEvent::erasureId))
            .containsExactlyInAnyOrderElementsOf(erasures.stream().map(row -> ((Number) row.get("id")).longValue()).toList());
    }

    @Test
    @DisplayName("purgeAccount d'un admin d'une équipe qui paie : l'abonnement de la propriétaire continue")
    void purge_of_an_admin_keeps_the_subscription() {
        User owner = person("paying-owner");
        Long shared = team("Paying", owner, "OWNER", user, "ADMIN");
        pays(shared, "sub_owner", "active", "2027-01-31 00:00:00", "2027-02-07 00:00:00");
        entityManager.clear();

        gdprService.deleteMyAccountImmediately(user.getId());
        entityManager.flush();

        assertThat(jdbcTemplate.queryForObject("SELECT stripe_subscription_id FROM organizations WHERE id = ?", String.class,
            shared)).isEqualTo("sub_owner");
        assertThat(events.stream(PayerErasedEvent.class)).isEmpty();
        assertThat(left("stripe_erasures", "stripe_customer_id", "cus_sub_owner")).isZero();
    }

    @Test
    @DisplayName("exportMyData rend à la propriétaire ce que le service garde de Stripe, et à un membre seulement l'équipe")
    void export_holds_the_renewal() {
        User member = person("export-member");
        Long team = team("Renewing", user, "OWNER", member, "MEMBER");
        pays(team, "sub_export", "active", "2027-01-31 00:00:00", "2027-02-07 00:00:00");
        entityManager.clear();

        @SuppressWarnings("unchecked")
        Map<String, Object> exported = (Map<String, Object>) gdprService.exportMyData(user.getId()).get("team");
        @SuppressWarnings("unchecked")
        Map<String, Object> theirs = (Map<String, Object>) gdprService.exportMyData(member.getId()).get("team");

        // Ce que la politique de confidentialité dit garder : les identifiants Stripe et le statut de l'abonnement.
        assertThat(exported).containsEntry("renewsAt", java.time.LocalDateTime.of(2027, 1, 31, 0, 0))
            .containsEntry("stripeCustomerId", "cus_sub_export")
            .containsEntry("stripeSubscriptionId", "sub_export")
            .containsEntry("subscriptionStatus", "active");
        // Ce sont les données de paiement de la propriétaire : pas celles d'un membre.
        assertThat(theirs).containsEntry("role", "MEMBER")
            .doesNotContainKeys("stripeCustomerId", "stripeSubscriptionId", "subscriptionStatus");
    }

    private int left(String table, String column, Object value) {
        return jdbcTemplate.queryForObject("SELECT count(*) FROM " + table + " WHERE " + column + " = ?", Integer.class, value);
    }

    @Test
    @DisplayName("purgeAccount anonymise, coupe l'accès et supprime le workspace SOLO (aucun héritier)")
    void purge_anonymizes_and_deletes_solo_workspace() {
        // Identifiants Stripe hérités de l'ancienne facturation hébergée : colonnes gardées, la purge les efface.
        jdbcTemplate.update("UPDATE users SET stripe_customer_id = 'cus_legacy', stripe_subscription_id = 'sub_legacy' WHERE id = ?",
            user.getId());
        // R159 de #551, troisième tour, c-g : la connexion GitHub que ce compte a faite dit son login.
        jdbcTemplate.update("INSERT INTO integrations (workspace_id, provider, access_token, meta, installed_by, connected_at) "
            + "VALUES (?, 'GITHUB', 'not-a-token', CAST(? AS jsonb), ?, now())",
            workspaceRepository.findBySlug("ws-gdpr").orElseThrow().getId(), "{\"login\":\"gdpr-gh\",\"avatarUrl\":\"\"}", user.getId());
        gdprService.deleteMyAccount(user.getId()); // planifie (sinon purge = no-op)
        gdprService.purgeAccount(user.getId());

        User reloaded = userRepository.findById(user.getId()).orElseThrow();
        assertThat(reloaded.getEmail()).startsWith("deleted-").endsWith("@anonymized.invalid");
        assertThat(reloaded.getIsActive()).isFalse();
        assertThat(jdbcTemplate.queryForMap(
                "SELECT stripe_customer_id, stripe_subscription_id FROM users WHERE id = ?", user.getId()))
            .containsEntry("stripe_customer_id", null)
            .containsEntry("stripe_subscription_id", null);
        assertThat(reloaded.getDeletionScheduledAt()).isNull(); // purge effectuée
        // Workspace solo (aucun autre membre) → supprimé ; appartenances nettoyées.
        assertThat(workspaceRepository.findBySlug("ws-gdpr")).isEmpty();
        assertThat(workspaceMemberRepository.findByUserId(user.getId())).isEmpty();
        // R159, M6 : la purge efface aussi ce que les dossiers des missions gardent de la personne, et le login GitHub de
        // ses fusions, lu avant que l'espace ne parte (troisième tour, c-g).
        verify(missionEvidence).forgetPerson(user.getId(), java.util.List.of("gdpr-gh"));
    }
}
