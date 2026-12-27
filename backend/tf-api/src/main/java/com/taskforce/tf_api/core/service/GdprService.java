package com.taskforce.tf_api.core.service;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import com.taskforce.tf_api.core.event.PayerErasedEvent;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.IssueWorklogRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.service.delivery.MissionEvidenceService;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Droits des personnes RGPD (CERT-C11.3) : portabilité (export) et droit à l'effacement.
 *
 * <p>L'effacement supprime tout le <b>footprint</b> du compte (workspaces possédés + leur contenu en
 * cascade, appartenances, profils de compétences, secret 2FA) et l'identité Keycloak, puis
 * <b>anonymise le row {@code User} résiduel</b> (tombstone) au lieu d'un hard-delete : ce qui reste ne
 * porte plus aucune donnée personnelle mais préserve l'intégrité référentielle des contenus laissés
 * dans les workspaces d'autrui (issues, commentaires). Approche RGPD-compatible.</p>
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class GdprService {

    private final UserRepository userRepository;
    private final WorkspaceMemberRepository workspaceMemberRepository;
    private final IssueWorklogRepository issueWorklogRepository;
    private final KeycloakService keycloakService;
    private final AuditService auditService;
    private final JdbcTemplate jdbcTemplate;
    private final MissionEvidenceService missionEvidence;
    private final ApplicationEventPublisher events;

    /** Délai de grâce (jours) avant la purge réelle d'un compte dont la suppression a été demandée. */
    @Value("${taskforce.account.deletion-grace-days:30}")
    private int graceDays;

    // NB : read-write (PAS readOnly) — l'export journalise un audit GDPR_EXPORT (INSERT).
    // Sous readOnly, l'INSERT échoue (SQLSTATE 25006) et marque la tx rollback-only → 500 (cf. FIX-006).
    /** Export des données personnelles de l'utilisateur (portabilité — JSON). */
    @Transactional
    public Map<String, Object> exportMyData(Long userId) {
        User u = userRepository.findById(userId)
            .orElseThrow(() -> new ResourceNotFoundException("User not found"));

        Map<String, Object> profile = new LinkedHashMap<>();
        profile.put("id", u.getId());
        profile.put("email", u.getEmail());
        profile.put("displayName", u.getDisplayName());
        profile.put("avatarUrl", u.getAvatarUrl());
        profile.put("createdAt", u.getCreatedAt());
        profile.put("updatedAt", u.getUpdatedAt());

        List<Map<String, Object>> memberships = workspaceMemberRepository.findByUserId(userId).stream()
            .map(m -> {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("workspace", m.getWorkspace().getName());
                row.put("slug", m.getWorkspace().getSlug());
                row.put("role", m.getRole().name());
                row.put("joinedAt", m.getJoinedAt());
                return row;
            })
            .toList();

        // Profils de compétences (SQL brut : member_skill_profiles n'a pas d'entité JPA).
        List<Map<String, Object>> skillProfiles = jdbcTemplate.query(
            """
            SELECT ws.slug AS workspace_slug, ws.name AS workspace_name,
                   p.skills_json::text AS skills, p.seniority, p.capacity_hours_per_week,
                   p.profile_text, p.growth_enabled, p.growth_target_skills::text AS growth_target_skills
            FROM member_skill_profiles p
            JOIN workspaces ws ON ws.id = p.workspace_id
            WHERE p.user_id = ?
            """,
            (rs, n) -> {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("workspace", rs.getString("workspace_name"));
                row.put("slug", rs.getString("workspace_slug"));
                row.put("skills", rs.getString("skills"));
                row.put("seniority", rs.getString("seniority"));
                row.put("capacityHoursPerWeek", rs.getObject("capacity_hours_per_week"));
                row.put("profileText", rs.getString("profile_text"));
                row.put("growthEnabled", rs.getObject("growth_enabled"));
                row.put("growthTargetSkills", rs.getString("growth_target_skills"));
                return row;
            },
            userId);

        // Worklogs (temps saisi par l'utilisateur).
        List<Map<String, Object>> worklogs = issueWorklogRepository
            .findByUser_IdOrderByLoggedAtDescIdDesc(userId).stream()
            .map(w -> {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("issueId", w.getIssueId());
                row.put("minutes", w.getMinutes());
                row.put("description", w.getDescription());
                row.put("loggedAt", w.getLoggedAt());
                return row;
            })
            .toList();

        auditService.record(null, userId, AuditService.GDPR_EXPORT);

        Map<String, Object> export = new LinkedHashMap<>();
        export.put("exportedAt", LocalDateTime.now());
        export.put("profile", profile);
        putAccount(export, userId);
        export.put("workspaceMemberships", memberships);
        export.put("skillProfiles", skillProfiles);
        export.put("worklogs", worklogs);
        return export;
    }

    /**
     * Ce que le compte garde à côté du profil, tel que ses réglages le montrent : jamais une clé, un jeton ni un secret. Le
     * journal de connexion de Keycloak, avec l'adresse IP d'une connexion par GitHub ou Google, n'y est pas : la politique de
     * confidentialité dit de le demander.
     */
    private void putAccount(Map<String, Object> export, Long userId) {
        export.put("passkeys", jdbcTemplate.query(
            "SELECT label, created, last_used FROM user_credentials WHERE user_entity_user_id = "
                + "(SELECT passkey_handle FROM users WHERE id = ?) ORDER BY created",
            (rs, n) -> {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("name", rs.getString("label"));
                row.put("addedAt", date(rs, "created"));
                row.put("lastUsedAt", date(rs, "last_used"));
                return row;
            },
            userId));

        export.put("connectedComputers", jdbcTemplate.query(
            "SELECT name, created_at, last_used_at, revoked_at FROM desktop_sessions WHERE user_id = ? ORDER BY created_at",
            (rs, n) -> {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("name", rs.getString("name"));
                row.put("signedInAt", date(rs, "created_at"));
                row.put("lastOpenedAt", date(rs, "last_used_at"));
                LocalDateTime signedOut = date(rs, "revoked_at");
                if (signedOut != null) {
                    row.put("signedOutAt", signedOut);
                }
                return row;
            },
            userId));

        // L'équipe de la personne sur le service en ligne (modules/licensing), qui fait la licence de son app desktop : son
        // nom, son offre, ses sièges, sa fin ou son renouvellement, et le rôle de la personne. Pas les autres membres : ce
        // sont leurs données. Pour la propriétaire, qui seule paie, aussi ce que le service garde de Stripe : ses
        // identifiants de client et d'abonnement, et le statut de l'abonnement.
        List<Map<String, Object>> team = jdbcTemplate.query(
            "SELECT o.name, o.plan, o.seats, o.paid_until, o.renews_at, o.stripe_customer_id, o.stripe_subscription_id, "
                + "o.subscription_status, m.role, m.created_at FROM organization_members m "
                + "JOIN organizations o ON o.id = m.organization_id WHERE m.user_id = ?",
            (rs, n) -> {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("name", rs.getString("name"));
                row.put("plan", rs.getString("plan"));
                row.put("seats", rs.getInt("seats"));
                row.put("until", date(rs, "paid_until"));
                row.put("renewsAt", date(rs, "renews_at"));
                row.put("role", rs.getString("role"));
                row.put("joinedAt", date(rs, "created_at"));
                if ("OWNER".equals(rs.getString("role")) && rs.getString("stripe_customer_id") != null) {
                    row.put("stripeCustomerId", rs.getString("stripe_customer_id"));
                    row.put("stripeSubscriptionId", rs.getString("stripe_subscription_id"));
                    row.put("subscriptionStatus", rs.getString("subscription_status"));
                }
                return row;
            },
            userId);
        export.put("team", team.isEmpty() ? null : team.getFirst());

        List<LocalDateTime> turnedOn = jdbcTemplate.query(
            "SELECT confirmed_at FROM user_two_factor WHERE user_id = ? AND enabled",
            (rs, n) -> date(rs, "confirmed_at"), userId);
        Map<String, Object> twoStep = new LinkedHashMap<>();
        twoStep.put("on", !turnedOn.isEmpty());
        if (!turnedOn.isEmpty()) {
            twoStep.put("turnedOnAt", turnedOn.getFirst());
        }
        export.put("twoStepVerification", twoStep);

        // Connexions, exports et demandes de suppression. Ce qui touche un espace est au journal de cet espace.
        export.put("accountEvents", jdbcTemplate.query(
            "SELECT action, created_at FROM audit_logs WHERE actor_user_id = ? AND workspace_id IS NULL ORDER BY created_at, id",
            (rs, n) -> {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("event", rs.getString("action"));
                row.put("at", date(rs, "created_at"));
                return row;
            },
            userId));
    }

    private static LocalDateTime date(ResultSet rs, String column) throws SQLException {
        return rs.getObject(column, LocalDateTime.class);
    }

    /**
     * Droit à l'effacement - étape 1 : <b>PLANIFIE</b> la suppression (délai de grâce). Rien n'est
     * détruit ici (ni workspaces, ni identité IdP) : le compte reste récupérable via
     * {@link #restoreMyAccount} jusqu'à la purge réelle ({@link #purgeAccount}), faite par un job
     * au-delà du délai. Évite la perte accidentelle et définitive constatée (supprimer son compte
     * détruisait instantanément Nimbus et les workspaces partagés). Idempotent : re-demander ne
     * réinitialise pas la date.
     *
     * @return la date de purge prévue (demande + délai de grâce).
     */
    @Transactional
    public LocalDateTime deleteMyAccount(Long userId) {
        User u = userRepository.findById(userId)
            .orElseThrow(() -> new ResourceNotFoundException("User not found"));
        if (u.getDeletionScheduledAt() == null) {
            u.setDeletionScheduledAt(LocalDateTime.now());
            userRepository.save(u);
            auditService.record(null, userId, AuditService.GDPR_DELETE,
                "User", String.valueOf(userId), Map.of("scheduled", true, "graceDays", graceDays));
            log.info("Compte {} : suppression planifiée (grâce {} j)", userId, graceDays);
        }
        return u.getDeletionScheduledAt().plusDays(graceDays);
    }

    /**
     * Droit à l'effacement - variante <b>IMMÉDIATE</b> : purge le compte sur-le-champ, sans délai de
     * grâce. L'Art. 17 permet l'effacement « sans délai indu » ; le délai de grâce n'est qu'un filet
     * anti-erreur, l'utilisateur choisit ici explicitement l'irréversible (double confirmation côté UI).
     * Marque puis purge dans la MÊME transaction : {@link #purgeAccount} ne s'exécute que si une
     * suppression est planifiée, d'où le marquage préalable.
     */
    @Transactional
    public void deleteMyAccountImmediately(Long userId) {
        User u = userRepository.findById(userId)
            .orElseThrow(() -> new ResourceNotFoundException("User not found"));
        if (u.getDeletionScheduledAt() == null) {
            u.setDeletionScheduledAt(LocalDateTime.now());
            userRepository.save(u);
        }
        purgeAccount(userId); // même bean, même transaction : réutilise handover + anonymisation + Keycloak
        auditService.record(null, userId, AuditService.GDPR_DELETE,
            "User", String.valueOf(userId), Map.of("immediate", true));
        log.info("Compte {} : suppression IMMÉDIATE demandée par l'utilisateur (sans délai de grâce)", userId);
    }

    /** Annule une suppression planifiée (récupération pendant le délai de grâce). No-op si rien n'est planifié. */
    @Transactional
    public void restoreMyAccount(Long userId) {
        User u = userRepository.findById(userId)
            .orElseThrow(() -> new ResourceNotFoundException("User not found"));
        if (u.getDeletionScheduledAt() != null) {
            u.setDeletionScheduledAt(null);
            userRepository.save(u);
            auditService.record(null, userId, AuditService.GDPR_DELETE,
                "User", String.valueOf(userId), Map.of("restored", true));
            log.info("Compte {} : suppression annulée (compte restauré)", userId);
        }
    }

    /** Ids des comptes dont le délai de grâce est écoulé (à purger). Consommé par le scheduler. */
    public List<Long> findExpiredForPurge() {
        return userRepository.findByDeletionScheduledAtBefore(LocalDateTime.now().minusDays(graceDays))
            .stream().map(User::getId).toList();
    }

    /**
     * Droit à l'effacement - étape 2 : purge RÉELLE (appelée par le scheduler au-delà du délai). Passage
     * de flambeau des workspaces partagés (transférés au membre le plus ancien, leur travail survit) et
     * suppression des workspaces solo, puis anonymisation du row + suppression de l'identité Keycloak.
     * No-op si la suppression a été annulée entre-temps.
     *
     * <p>SQL brut (et NON des delete d'entités JPA) volontairement : supprimer une entité Workspace
     * managée alors qu'un WorkspaceMember la référence encore en session lève
     * TransientPropertyValueException. La cascade DB (FK ON DELETE CASCADE) fait le ménage sous les
     * workspaces supprimés (projets, issues, membres, invitations, connecteurs).</p>
     */
    @Transactional
    public void purgeAccount(Long userId) {
        User u = userRepository.findById(userId).orElse(null);
        if (u == null || u.getDeletionScheduledAt() == null) return; // annulé/restauré ou déjà purgé

        final String keycloakId = u.getKeycloakId();

        // Ce que les dossiers des missions gardent de la personne (son courriel, son nom) s'efface, et chaque dossier touché
        // le dit et se scelle de nouveau ; son identifiant opaque reste dans les chaînes, relié à personne (R159, M6). Le
        // login GitHub de qui a fusionné aussi, quand TaskForce le connaît : celui des connexions GitHub que ce compte a
        // faites (R159 de #551, troisième tour, c-g). Lu avant que la purge ne touche aux espaces.
        List<String> gitHubLogins = jdbcTemplate.queryForList("SELECT DISTINCT meta ->> 'login' FROM integrations "
            + "WHERE installed_by = ? AND provider = 'GITHUB' AND COALESCE(meta ->> 'login', '') <> ''", String.class, userId);
        int dossiers = missionEvidence.forgetPerson(userId, gitHubLogins);

        int transferred = 0, deleted = 0;
        for (Long wsId : jdbcTemplate.queryForList(
                "SELECT id FROM workspaces WHERE owner_id = ?", Long.class, userId)) {
            Long heir = jdbcTemplate.query(
                "SELECT user_id FROM workspace_members WHERE workspace_id = ? AND user_id <> ? " +
                "ORDER BY joined_at ASC, id ASC LIMIT 1",
                rs -> rs.next() ? rs.getLong(1) : null, wsId, userId);
            if (heir != null) {
                jdbcTemplate.update("UPDATE workspaces SET owner_id = ? WHERE id = ?", heir, wsId); // passage de flambeau
                transferred++;
            } else {
                jdbcTemplate.update("DELETE FROM workspaces WHERE id = ?", wsId); // solo → cascade DB
                deleted++;
            }
        }
        jdbcTemplate.update("DELETE FROM workspace_members WHERE user_id = ?", userId);      // appartenances (dont workspaces transférés)
        jdbcTemplate.update("DELETE FROM member_skill_profiles WHERE user_id = ?", userId);
        jdbcTemplate.update("DELETE FROM user_two_factor WHERE user_id = ?", userId);        // secret 2FA (TOTP)
        // Le reste de ce qui ouvrait le compte, que la cascade ne touche pas puisque la ligne du compte reste : les passkeys
        // et le nom que la personne leur a donné, les ordinateurs connectés à l'app desktop, les codes envoyés à son adresse.
        jdbcTemplate.update("DELETE FROM user_credentials WHERE user_entity_user_id = "
            + "(SELECT passkey_handle FROM users WHERE id = ?)", userId);
        jdbcTemplate.update("DELETE FROM desktop_sessions WHERE user_id = ?", userId);
        // Sa dernière page de paiement : effacée ici, et notée pour être fermée chez Stripe, où elle se paierait encore.
        String checkout = jdbcTemplate.query("SELECT session_id FROM stripe_checkouts WHERE user_id = ?",
            rs -> rs.next() ? rs.getString(1) : null, userId);
        jdbcTemplate.update("DELETE FROM stripe_checkouts WHERE user_id = ?", userId);
        Payer paid = leaveTeam(userId);
        eraseAtStripe(paid, checkout);
        jdbcTemplate.update("DELETE FROM otp_verification WHERE user_id = ? OR email = ?", userId, u.getEmail());
        // Invitations REÇUES : la colonne `email` de workspace_invitations garde l'email de l'utilisateur
        // (PII non couverte par l'anonymisation du row). On l'efface tant que u.getEmail() est réel. Les FK
        // invited_by/created_by portent l'id user (pas d'AuditorAware) → pointent vers le tombstone, pas de PII.
        jdbcTemplate.update("DELETE FROM workspace_invitations WHERE email = ?", u.getEmail());

        // Identifiants Stripe hérités de l'ancienne facturation hébergée (retirée, ADR-016) : colonnes
        // conservées sans usage, effacées ici pour qu'aucune référence de paiement ne survive à la purge.
        jdbcTemplate.update(
            "UPDATE users SET stripe_customer_id = NULL, stripe_subscription_id = NULL WHERE id = ?", userId);

        // Anonymiser le row résiduel (tombstone) : gardé UNIQUEMENT pour l'intégrité référentielle des
        // contenus laissés ailleurs (issues, commentaires) ; plus aucune donnée perso, accès coupé.
        // La marque d'un compte purgé, que la purge et ceux qui le lisent partagent (User.isPurged).
        u.setEmail(User.purgedEmail(u.getId()));
        u.setDisplayName(null);
        u.setAvatarUrl(null);
        u.setJobTitle(null);
        u.setPasskeyHandle(null);
        u.setIsActive(false);
        u.setDeletionScheduledAt(null); // purge effectuée
        userRepository.save(u);

        auditService.record(null, userId, AuditService.GDPR_DELETE, "User", String.valueOf(userId),
            Map.of("purged", true, "workspacesTransferred", transferred, "workspacesDeleted", deleted, "missionDossiersErased", dossiers));
        log.info("Compte {} purgé : {} workspace(s) transféré(s), {} supprimé(s), row anonymisé",
            userId, transferred, deleted);

        // Suppression Keycloak APRÈS commit : l'appel IdP externe ne doit pas annuler la purge locale
        // déjà validée (ACID). TF-RGPD-007.
        if (keycloakId != null && !keycloakId.isBlank()) {
            deleteKeycloakIdentityAfterCommit(keycloakId, userId);
        }
    }

    /**
     * La personne quitte son équipe (modules/licensing). Celle qu'elle possède (son rôle OWNER, la seule trace du
     * propriétaire) passe à son membre le plus ancien, un admin d'abord, comme un espace de travail ; sans autre membre,
     * elle s'efface. La personne part d'abord : une équipe n'a qu'un OWNER (V138).
     *
     * <p>L'abonnement Stripe d'une équipe est celui de sa propriétaire, qui seule le paie : sa carte, son adresse chez
     * Stripe. Ses identifiants s'effacent de l'équipe, et sont rendus : son client Stripe (avec l'abonnement qui court) est
     * à effacer chez Stripe ({@link #eraseAtStripe}). L'équipe passée à un héritier garde la période payée, sans
     * renouvellement : l'avis de fin vient, et la nouvelle propriétaire paie à son tour pour continuer.</p>
     *
     * <p>L'équipe se verrouille avant, et le rôle se relit après : deux membres qui s'effacent en même temps passent l'un
     * après l'autre, et le second voit ce que le premier a changé. Sinon l'héritier qui s'efface pendant qu'on lui passe
     * l'équipe la laisserait sans personne.</p>
     */
    private Payer leaveTeam(Long userId) {
        Long team = jdbcTemplate.query("SELECT organization_id FROM organization_members WHERE user_id = ?",
            rs -> rs.next() ? rs.getLong(1) : null, userId);
        if (team == null) {
            return Payer.NONE;
        }
        jdbcTemplate.query("SELECT id FROM organizations WHERE id = ? FOR UPDATE", rs -> null, team);
        String role = jdbcTemplate.query("SELECT role FROM organization_members WHERE user_id = ? AND organization_id = ?",
            rs -> rs.next() ? rs.getString(1) : null, userId, team);
        jdbcTemplate.update("DELETE FROM organization_members WHERE user_id = ?", userId);
        if (!"OWNER".equals(role)) {
            return Payer.NONE;
        }
        String customer = jdbcTemplate.query("SELECT stripe_customer_id FROM organizations WHERE id = ?",
            rs -> rs.next() ? rs.getString(1) : null, team);
        String subscription = jdbcTemplate.query("SELECT stripe_subscription_id FROM organizations WHERE id = ? "
                + "AND subscription_status IN ('active', 'trialing', 'past_due', 'unpaid')",
            rs -> rs.next() ? rs.getString(1) : null, team);
        Long heir = jdbcTemplate.query(
            "SELECT user_id FROM organization_members WHERE organization_id = ? "
                + "ORDER BY role = 'ADMIN' DESC, created_at ASC, id ASC LIMIT 1",
            rs -> rs.next() ? rs.getLong(1) : null, team);
        if (heir != null) {
            jdbcTemplate.update("UPDATE organization_members SET role = 'OWNER', updated_at = now() AT TIME ZONE 'UTC' "
                + "WHERE organization_id = ? AND user_id = ?", team, heir);
            jdbcTemplate.update("UPDATE organizations SET paid_until = COALESCE(renews_at, paid_until), renews_at = NULL, "
                + "stripe_customer_id = NULL, stripe_subscription_id = NULL, subscription_status = NULL, "
                + "subscription_interval = NULL, updated_at = now() AT TIME ZONE 'UTC' WHERE id = ?", team);
        } else {
            jdbcTemplate.update("DELETE FROM organizations WHERE id = ?", team);
        }
        return new Payer(customer, subscription);
    }

    /** Ce que la propriétaire d'une équipe payait chez Stripe : son client et l'abonnement qui courait. */
    private record Payer(String customer, String subscription) {
        static final Payer NONE = new Payer(null, null);
    }

    /**
     * Ce que le compte laisse chez Stripe : le client de la propriétaire d'une équipe et l'abonnement qui courait, et sa
     * dernière page de paiement, qui se paierait encore jusqu'à son heure, et paierait pour l'héritière de l'équipe. Une
     * ligne de {@code stripe_erasures}, écrite ici, dans la transaction de la purge, que le paiement des équipes efface
     * chez Stripe après le commit et reprend jusqu'au succès ({@link PayerErasedEvent}) : la page se ferme, et le client
     * qu'elle a payé s'efface, si elle l'a été.
     */
    private void eraseAtStripe(Payer paid, String checkout) {
        if (paid.customer() == null && paid.subscription() == null && checkout == null) {
            return;
        }
        Long erasure = jdbcTemplate.queryForObject("INSERT INTO stripe_erasures (stripe_customer_id, stripe_subscription_id, "
            + "stripe_checkout_session_id, created_at) VALUES (?, ?, ?, now() AT TIME ZONE 'UTC') RETURNING id", Long.class,
            paid.customer(), paid.subscription(), checkout);
        events.publishEvent(new PayerErasedEvent(erasure));
    }

    /**
     * Planifie (ou exécute) la suppression du compte Keycloak. Si une transaction est active,
     * l'appel est différé à {@code afterCommit} ; sinon il est exécuté immédiatement. Dans tous
     * les cas, un échec est journalisé sans être propagé (rejeu manuel côté IdP).
     */
    private void deleteKeycloakIdentityAfterCommit(String keycloakId, Long userId) {
        Runnable deletion = () -> {
            try {
                keycloakService.deleteUser(keycloakId);
                log.info("Identité Keycloak {} supprimée (effacement RGPD du compte {})", keycloakId, userId);
            } catch (Exception e) {
                // Ne jamais propager : l'accès est déjà coupé (isActive=false + tokens révoqués).
                log.error("Échec suppression Keycloak {} pour le compte {} — à rejouer manuellement : {}",
                    keycloakId, userId, e.getMessage());
            }
        };

        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    deletion.run();
                }
            });
        } else {
            deletion.run();
        }
    }
}
