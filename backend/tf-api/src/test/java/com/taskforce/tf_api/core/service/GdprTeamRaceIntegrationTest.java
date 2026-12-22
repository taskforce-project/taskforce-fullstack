package com.taskforce.tf_api.core.service;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.Statement;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import javax.sql.DataSource;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.delivery.MissionEvidenceService;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Deux membres d'une équipe du service en ligne s'effacent en même temps ({@code GdprService.purgeAccount}), contre un
 * vrai Postgres, chaque transaction validée ({@code NOT_SUPPORTED}) : la propriétaire, dont la purge passe l'équipe à
 * son admin, et cet admin. L'équipe se verrouille avant la passation : la seconde purge attend la première, relit le rôle
 * de la personne, et l'équipe ne reste pas sans personne.
 */
@DisplayName("Deux membres d'une équipe s'effacent en même temps, contre Postgres")
@Import(GdprService.class)
@Transactional(propagation = Propagation.NOT_SUPPORTED)
// La première purge tient sa connexion, la seconde en prend une, et le test regarde qui attend sur une troisième : le
// pool de deux connexions du profil « it » ne suffit pas.
@TestPropertySource(properties = "spring.datasource.hikari.maximum-pool-size=4")
class GdprTeamRaceIntegrationTest extends AbstractIntegrationTest {

    @Autowired private GdprService gdprService;
    @Autowired private UserRepository users;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private DataSource dataSource;

    @MockitoBean private KeycloakService keycloakService;
    @MockitoBean private AuditService auditService;
    @MockitoBean private MissionEvidenceService missionEvidence;

    private User ada;
    private User bob;
    private Long team;

    @BeforeEach
    void seed() {
        ada = users.save(User.builder().keycloakId("kc-ada-team-race").email("ada@team-race.dev").displayName("Ada")
            .isActive(true).build());
        bob = users.save(User.builder().keycloakId("kc-bob-team-race").email("bob@team-race.dev").displayName("Bob")
            .isActive(true).build());
        team = jdbc.queryForObject("INSERT INTO organizations (uuid, name, plan, seats, paid_until, created_at, updated_at) "
            + "VALUES (gen_random_uuid(), 'Team race', 'GRANTED', 2, '2027-03-31', now(), now()) RETURNING id", Long.class);
        jdbc.update("INSERT INTO organization_members (organization_id, user_id, role, created_at, updated_at) "
            + "VALUES (?, ?, 'OWNER', now(), now()), (?, ?, 'ADMIN', now(), now())", team, ada.getId(), team, bob.getId());
    }

    @AfterEach
    void clean() {
        jdbc.update("DELETE FROM organizations WHERE id = ?", team);
        jdbc.update("DELETE FROM users WHERE id IN (?, ?)", ada.getId(), bob.getId());
    }

    @Test
    @DisplayName("l'admin s'efface pendant que la propriétaire lui passe l'équipe : l'équipe s'efface avec la seconde")
    void the_heir_leaving_during_the_handover_takes_the_team_along() throws Exception {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try (Connection first = dataSource.getConnection()) {
            // La purge de la propriétaire, pas encore validée : l'équipe verrouillée, la propriétaire partie, son admin
            // devenu propriétaire (GdprService.leaveTeam).
            first.setAutoCommit(false);
            try (Statement sql = first.createStatement()) {
                sql.execute("SELECT id FROM organizations WHERE id = " + team + " FOR UPDATE");
                sql.execute("DELETE FROM organization_members WHERE user_id = " + ada.getId());
                sql.execute("UPDATE organization_members SET role = 'OWNER' WHERE user_id = " + bob.getId());
            }
            // L'admin s'efface pendant ce temps.
            Future<?> second = pool.submit(() -> gdprService.deleteMyAccountImmediately(bob.getId()));
            awaitALockWait();
            first.commit();
            second.get(30, SECONDS);
        } finally {
            pool.shutdownNow();
        }

        assertThat(jdbc.queryForObject("SELECT count(*) FROM organization_members WHERE organization_id = ?", Integer.class,
            team)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM organizations WHERE id = ?", Integer.class, team))
            .as("une équipe où il ne reste personne").isZero();
    }

    /** Jusqu'à ce que la seconde purge attende un verrou que la première tient. */
    private void awaitALockWait() throws InterruptedException {
        for (int i = 0; i < 300; i++) {
            Integer waiting = jdbc.queryForObject("SELECT count(*) FROM pg_stat_activity "
                + "WHERE datname = current_database() AND wait_event_type = 'Lock'", Integer.class);
            if (waiting != null && waiting > 0) {
                return;
            }
            Thread.sleep(50);
        }
        throw new IllegalStateException("the second deletion never waited for the first");
    }
}
