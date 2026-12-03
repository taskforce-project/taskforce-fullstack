package com.taskforce.tf_api.core.service.delivery;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.taskforce.tf_api.core.harness.evidence.EvidenceSigner;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.MissionPersonRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.PersonIds;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Le dossier d'une mission tire l'identifiant opaque d'une personne pendant qu'une autre mission le tire aussi
 * ({@code MissionEvidenceService.personId}), contre un vrai Postgres, chaque transaction validée ({@code NOT_SUPPORTED}).
 * Le chemin des règles a son essai ({@code PersonIdsRaceIntegrationTest}) ; celui du dossier n'en avait pas (R159 de #555,
 * première remarque). Deux prises de mission tirent le même identifiant (R159 de #551, quatrième tour, d-b), ou deux
 * identifiants neufs dans l'ordre inverse (R159 de #555, e-d).
 */
@DisplayName("Le dossier tire les identifiants des personnes à plusieurs, contre Postgres (R159 de #551, d-b ; de #555, e-d)")
@Import({MissionEvidenceService.class, EvidenceSigner.class, PersonIds.class})
@Transactional(propagation = Propagation.NOT_SUPPORTED)
// Deux transactions ouvertes à la fois, et chacune tire un identifiant sur une seconde connexion (e-d) : le pool de deux
// connexions du profil « it » ne suffit pas ; le serveur en a dix ou vingt.
@TestPropertySource(properties = "spring.datasource.hikari.maximum-pool-size=4")
class MissionPersonRaceIntegrationTest extends AbstractIntegrationTest {

    @Autowired private MissionEvidenceService evidence;
    @Autowired private UserRepository users;
    @Autowired private WorkspaceRepository workspaces;
    @Autowired private MissionPersonRepository people;
    @Autowired private PlatformTransactionManager transactionManager;

    private User ada;
    private User bob;
    private Long workspaceId;

    @BeforeEach
    void seed() {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            ada = users.save(User.builder().keycloakId("kc-ada-dossier-race").email("ada@dossier-race.dev").displayName("Ada")
                .isActive(true).build());
            bob = users.save(User.builder().keycloakId("kc-bob-dossier-race").email("bob@dossier-race.dev").displayName("Bob")
                .isActive(true).build());
            workspaceId = workspaces.save(Workspace.builder().name("Dossier race").slug("ws-dossier-race-it").owner(ada).build()).getId();
        });
    }

    @AfterEach
    void clean() {
        // Les identifiants partent avec l'espace (ON DELETE CASCADE), puis les comptes.
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            workspaces.deleteById(workspaceId);
            users.deleteById(ada.getId());
            users.deleteById(bob.getId());
        });
    }

    @Test
    @DisplayName("deux missions présentent la même personne à la fois : la seconde n'échoue pas, et reçoit le même identifiant")
    void two_dossiers_drawing_the_same_id_at_once_get_the_same_id() throws Exception {
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        CountDownLatch firstDrew = new CountDownLatch(1);
        CountDownLatch secondGoes = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<String> first = pool.submit(() -> tx.execute(status -> {
                String id = evidence.personId(workspaceId, ada);
                firstDrew.countDown();
                // La première tient sa transaction ouverte pendant que la seconde tire.
                awaitQuietly(secondGoes);
                sleepQuietly(1000);
                return id;
            }));
            Future<String> second = pool.submit(() -> {
                awaitQuietly(firstDrew);
                secondGoes.countDown();
                return tx.execute(status -> evidence.personId(workspaceId, ada));
            });

            String kept = first.get(30, SECONDS);
            assertThat(kept).matches("who:[0-9a-f]{32}");
            assertThat(second.get(30, SECONDS)).isEqualTo(kept);
            assertThat(people.findByUserId(ada.getId())).hasSize(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    @DisplayName("deux missions présentent deux personnes neuves dans l'ordre inverse : aucune n'attend l'autre, aucune "
        + "n'échoue sur « deadlock detected »")
    void two_dossiers_drawing_two_ids_in_reverse_order_do_not_deadlock() throws Exception {
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        CountDownLatch adaDrawn = new CountDownLatch(1);
        CountDownLatch bobDrawn = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            // La première déléguée par Ada et écrite par Bob, la seconde déléguée par Bob et écrite par Ada.
            Future<String[]> first = pool.submit(() -> tx.execute(status -> {
                String adaId = evidence.personId(workspaceId, ada);
                adaDrawn.countDown();
                awaitQuietly(bobDrawn);
                return new String[] {adaId, evidence.personId(workspaceId, bob)};
            }));
            Future<String[]> second = pool.submit(() -> tx.execute(status -> {
                awaitQuietly(adaDrawn);
                String bobId = evidence.personId(workspaceId, bob);
                bobDrawn.countDown();
                return new String[] {evidence.personId(workspaceId, ada), bobId};
            }));

            String[] one = first.get(30, SECONDS);
            String[] two = second.get(30, SECONDS);
            assertThat(one).containsExactly(two);
            assertThat(people.findByUserId(ada.getId())).hasSize(1);
            assertThat(people.findByUserId(bob.getId())).hasSize(1);
        } finally {
            pool.shutdownNow();
        }
    }

    private static void awaitQuietly(CountDownLatch latch) {
        try {
            if (!latch.await(30, SECONDS)) throw new IllegalStateException("the other transaction never came");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }
}
