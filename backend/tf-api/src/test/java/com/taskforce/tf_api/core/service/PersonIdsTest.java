package com.taskforce.tf_api.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import com.taskforce.tf_api.core.model.MissionPerson;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.MissionPersonRepository;
import com.taskforce.tf_api.core.repository.UserRepository;

@ExtendWith(MockitoExtension.class)
@DisplayName("L'identifiant opaque d'une personne dans un espace, que le dossier et les règles partagent")
class PersonIdsTest {

    @Mock private MissionPersonRepository people;
    @Mock private UserRepository users;
    @Mock private PlatformTransactionManager transactions;

    private PersonIds ids;

    @BeforeEach
    void setUp() {
        ids = new PersonIds(people, users, transactions);
    }

    @AfterEach
    void tearDown() {
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(false);
        TransactionSynchronizationManager.setActualTransactionActive(false);
    }

    @Test
    @DisplayName("un identifiant déjà tiré revient tel quel, sans rien écrire")
    void aKnownIdComesBack() {
        when(people.findByWorkspaceIdAndUserId(3L, 7L)).thenReturn(Optional.of(person(3L, 7L, "who:" + "1".repeat(32))));

        assertThat(ids.of(3L, 7L)).isEqualTo("who:" + "1".repeat(32));
        verify(people, never()).saveAndFlush(any());
    }

    @Test
    @DisplayName("R159 de #555, e-d : la première fois, l'identifiant se tire dans sa propre transaction, validée aussitôt : "
        + "128 bits, jamais le courriel")
    void theFirstTimeItIsDrawn() {
        ArgumentCaptor<String> drawn = ArgumentCaptor.forClass(String.class);
        when(people.drawIfAbsent(eq(3L), eq(7L), drawn.capture(), any())).thenReturn(1);
        when(people.findByWorkspaceIdAndUserId(3L, 7L)).thenReturn(Optional.empty())
            .thenAnswer(inv -> Optional.of(person(3L, 7L, drawn.getValue())));

        String id = ids.of(3L, 7L);

        assertThat(id).matches("who:[0-9a-f]{32}").isEqualTo(drawn.getValue());
        verify(transactions).getTransaction(argThat(definition ->
            definition.getPropagationBehavior() == TransactionDefinition.PROPAGATION_REQUIRES_NEW && !definition.isReadOnly()));
        verify(transactions).commit(any());
        verify(people, never()).saveAndFlush(any());
    }

    @Test
    @DisplayName("R159 de #555, e-d : une personne ou un espace que la transaction de l'appelant vient d'écrire, la transaction "
        + "neuve ne le voit pas : l'identifiant se tire alors dans celle de l'appelant")
    void aPersonNotYetCommittedIsDrawnInTheCallersTransaction() {
        TransactionSynchronizationManager.setActualTransactionActive(true);
        // Dans la transaction neuve, la clé étrangère ne trouve pas la personne ; dans celle de l'appelant, si.
        when(people.drawIfAbsent(eq(3L), eq(7L), any(), any()))
            .thenThrow(new DataIntegrityViolationException("fk_mission_people_user")).thenReturn(1);
        when(people.findByWorkspaceIdAndUserId(3L, 7L)).thenReturn(Optional.empty(),
            Optional.of(person(3L, 7L, "who:" + "6".repeat(32))));

        assertThat(ids.of(3L, 7L)).isEqualTo("who:" + "6".repeat(32));
        verify(people, org.mockito.Mockito.times(2)).drawIfAbsent(eq(3L), eq(7L), any(), any());
    }

    @Test
    @DisplayName("dans une transaction de lecture, rien ne s'écrit dans celle de l'appelant : l'erreur reste")
    void aReadOnlyCallerDoesNotDrawInItsOwnTransaction() {
        TransactionSynchronizationManager.setActualTransactionActive(true);
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
        when(people.drawIfAbsent(eq(3L), eq(7L), any(), any())).thenThrow(new DataIntegrityViolationException("fk_mission_people_user"));
        when(people.findByWorkspaceIdAndUserId(3L, 7L)).thenReturn(Optional.empty());

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> ids.of(3L, 7L)).isInstanceOf(DataIntegrityViolationException.class);
        verify(people).drawIfAbsent(eq(3L), eq(7L), any(), any());
    }

    @Test
    @DisplayName("R159 de #551, quatrième tour, d-b : une autre transaction en écriture l'a tiré en même temps ; rien n'échoue, celui qui est resté revient")
    void aRaceBetweenTwoWritersKeepsTheFirstId() {
        when(people.drawIfAbsent(eq(3L), eq(7L), any(), any())).thenReturn(0);
        when(people.findByWorkspaceIdAndUserId(3L, 7L)).thenReturn(Optional.empty(),
            Optional.of(person(3L, 7L, "who:" + "5".repeat(32))));

        assertThat(ids.of(3L, 7L)).isEqualTo("who:" + "5".repeat(32));
        verify(people, never()).saveAndFlush(any());
    }

    @Test
    @DisplayName("dans une transaction de lecture (l'écran des règles), il se tire de même dans la sienne")
    void insideAReadOnlyTransactionItIsDrawnInItsOwn() {
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
        when(transactions.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
        ArgumentCaptor<String> drawn = ArgumentCaptor.forClass(String.class);
        when(people.drawIfAbsent(eq(3L), eq(7L), drawn.capture(), any())).thenReturn(1);
        when(people.findByWorkspaceIdAndUserId(3L, 7L)).thenReturn(Optional.empty())
            .thenAnswer(inv -> Optional.of(person(3L, 7L, drawn.getValue())));

        assertThat(ids.of(3L, 7L)).matches("who:[0-9a-f]{32}");
        verify(transactions).getTransaction(argThat(definition ->
            definition.getPropagationBehavior() == TransactionDefinition.PROPAGATION_REQUIRES_NEW && !definition.isReadOnly()));
        verify(transactions).commit(any());
    }

    @Test
    @DisplayName("deux tirages à la fois : le second n'écrit rien et relit celui qui est resté")
    void aRaceKeepsTheFirstId() {
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
        when(transactions.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
        when(people.findByWorkspaceIdAndUserId(3L, 7L)).thenReturn(Optional.empty(),
            Optional.of(person(3L, 7L, "who:" + "2".repeat(32))));
        when(people.drawIfAbsent(eq(3L), eq(7L), any(), any())).thenReturn(0);

        assertThat(ids.of(3L, 7L)).isEqualTo("who:" + "2".repeat(32));
    }

    @Test
    @DisplayName("sans personne ou sans espace, aucun identifiant")
    void nothingWithoutAPerson() {
        assertThat(ids.of(null, 7L)).isNull();
        assertThat(ids.of(3L, null)).isNull();
    }

    @Test
    @DisplayName("un courriel d'avant la 1.18 donne l'identifiant de son compte, sans tenir compte de la casse ; sans compte, personne")
    void anEmailGivesTheIdOfItsAccount() {
        LocalDateTime version = LocalDateTime.of(2026, 10, 1, 9, 0);
        lenient().when(users.findAllByEmailIgnoreCase("Ada@Example.com"))
            .thenReturn(List.of(User.builder().id(7L).email("ada@example.com").createdAt(version.minusMonths(3)).build()));
        when(people.findByWorkspaceIdAndUserId(3L, 7L)).thenReturn(Optional.of(person(3L, 7L, "who:" + "3".repeat(32))));

        assertThat(ids.ofAuthor(3L, null, " Ada@Example.com ", version)).isEqualTo("who:" + "3".repeat(32));
        assertThat(ids.ofAuthor(3L, null, "gone@example.com", version)).isEqualTo(PersonIds.UNKNOWN);
        assertThat(ids.ofAuthor(3L, null, " ", version)).isEqualTo(PersonIds.UNKNOWN);
    }

    @Test
    @DisplayName("R159 de #551, quatrième tour, d-c : l'auteur se lit d'abord par son compte ; un compte neuf qui reprend son courriel n'hérite de rien")
    void theAuthorIsReadByAccountFirst() {
        LocalDateTime version = LocalDateTime.of(2026, 10, 1, 9, 0);
        User ada = User.builder().id(7L).email("ada@example.com").createdAt(version.minusMonths(3)).build();
        User newcomer = User.builder().id(12L).email("ada@example.com").createdAt(version.plusMonths(1)).build();
        lenient().when(users.findById(7L)).thenReturn(Optional.of(ada));
        // La purge garde la ligne du compte, anonymisée : la base la rend toujours (R159 de #555, E1).
        lenient().when(users.findById(11L)).thenReturn(Optional.of(User.builder().id(11L).email(User.purgedEmail(11L))
            .isActive(false).createdAt(version.minusMonths(6)).build()));
        lenient().when(users.findAllByEmailIgnoreCase("ada@example.com")).thenReturn(List.of(newcomer));

        // Par son compte, même quand un autre compte porte aujourd'hui le courriel de la règle.
        assertThat(ids.authorOf(7L, "ada@example.com", version)).contains(ada);
        assertThat(ids.authorOf("7", "ada@example.com", version)).contains(ada);
        // Son compte purgé : personne, sans repli sur le courriel, et aucun identifiant ne se tire pour lui.
        assertThat(ids.authorOf(11L, "ada@example.com", version)).isEmpty();
        assertThat(ids.ofAuthor(3L, 11L, "ada@example.com", version)).isEqualTo(PersonIds.UNKNOWN);
        verify(people, never()).drawIfAbsent(any(), eq(11L), any(), any());
        // Sans compte gardé, le courriel seul, et seulement pour un compte plus ancien que la version.
        assertThat(ids.authorOf(null, "ada@example.com", version)).isEmpty();
        assertThat(ids.authorOf(null, "ada@example.com", null)).isEmpty();
    }

    @Test
    @DisplayName("un identifiant ne retrouve sa personne que dans son espace, et tant que son compte n'est pas purgé")
    void anIdFindsItsPersonInItsWorkspace() {
        lenient().when(people.findByWorkspaceIdAndPerson(3L, "who:" + "4".repeat(32)))
            .thenReturn(Optional.of(person(3L, 7L, "who:" + "4".repeat(32))));

        assertThat(ids.userOf(3L, "who:" + "4".repeat(32))).contains(7L);
        assertThat(ids.userOf(4L, "who:" + "4".repeat(32))).isEmpty();
        assertThat(ids.userOf(3L, "person:7")).isEmpty();
    }

    private static MissionPerson person(Long workspaceId, Long userId, String id) {
        return MissionPerson.builder().workspaceId(workspaceId).userId(userId).person(id).build();
    }
}
