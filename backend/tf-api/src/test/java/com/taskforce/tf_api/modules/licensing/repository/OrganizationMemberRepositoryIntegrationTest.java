package com.taskforce.tf_api.modules.licensing.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDateTime;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.jpa.test.autoconfigure.TestEntityManager;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;

import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.modules.licensing.domain.Organization;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationMember;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationPlan;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/**
 * Les organisations et leurs membres contre un <b>vrai Postgres</b> (V138) : la migration, le mapping que Hibernate valide,
 * la requête qui rend l'organisation d'une personne avec elle, et les contraintes que la licence suppose.
 */
@DisplayName("Organisations et membres (intégration Postgres)")
class OrganizationMemberRepositoryIntegrationTest extends AbstractIntegrationTest {

    @Autowired private UserRepository users;
    @Autowired private TestEntityManager entities;
    @Autowired private OrganizationMemberRepository members;
    @Autowired private OrganizationRepository organizations;
    @Autowired private JdbcTemplate jdbc;

    private User ada;
    private Organization engines;

    @BeforeEach
    void seed() {
        ada = users.save(User.builder().keycloakId("kc-ada-org").email("ada-org@it.dev").displayName("Ada").isActive(true).build());
        engines = entities.persistFlushFind(Organization.builder().uuid(UUID.randomUUID()).name("Analytical Engines")
            .plan(OrganizationPlan.GRANTED).seats(3).paidUntil(LocalDateTime.of(2027, 3, 31, 0, 0)).build());
    }

    @Test
    @DisplayName("l'organisation d'une personne se lit avec elle, et personne d'autre ne la reçoit")
    void the_organization_of_a_person_comes_with_her() {
        members.saveAndFlush(OrganizationMember.builder().organization(engines).user(ada).role(OrganizationRole.OWNER).build());
        User bob = users.save(User.builder().keycloakId("kc-bob-org").email("bob-org@it.dev").displayName("Bob").isActive(true).build());

        assertThat(members.findWithOrganizationByUserId(ada.getId())).hasValueSatisfying(member -> {
            assertThat(member.getRole()).isEqualTo(OrganizationRole.OWNER);
            assertThat(member.getOrganization().getName()).isEqualTo("Analytical Engines");
            assertThat(member.getOrganization().getPlan()).isEqualTo(OrganizationPlan.GRANTED);
        });
        assertThat(members.findWithOrganizationByUserId(bob.getId())).isEmpty();
    }

    @Test
    @DisplayName("une personne n'est membre que d'une organisation : sa licence n'en porte qu'une")
    void one_organization_per_person() {
        Organization other = entities.persistFlushFind(Organization.builder().uuid(UUID.randomUUID()).name("Other")
            .plan(OrganizationPlan.TRIAL).seats(1).paidUntil(LocalDateTime.of(2027, 1, 6, 0, 0)).build());
        members.saveAndFlush(OrganizationMember.builder().organization(engines).user(ada).role(OrganizationRole.OWNER).build());

        assertThatThrownBy(() -> members.saveAndFlush(
            OrganizationMember.builder().organization(other).user(ada).role(OrganizationRole.MEMBER).build()))
            .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    @DisplayName("une organisation dont l'offre a fini avant l'instant donné s'efface avec ses membres, pas les autres")
    void the_ended_organizations_go_with_their_members() {
        Organization ended = entities.persistFlushFind(Organization.builder().uuid(UUID.randomUUID()).name("Ended")
            .plan(OrganizationPlan.TRIAL).seats(2).paidUntil(LocalDateTime.of(2026, 9, 1, 0, 0)).build());
        User bob = users.save(User.builder().keycloakId("kc-bob-ended").email("bob-ended@it.dev").displayName("Bob").isActive(true).build());
        members.saveAndFlush(OrganizationMember.builder().organization(ended).user(bob).role(OrganizationRole.MEMBER).build());
        members.saveAndFlush(OrganizationMember.builder().organization(engines).user(ada).role(OrganizationRole.OWNER).build());
        entities.clear();

        assertThat(organizations.deleteEndedBefore(LocalDateTime.of(2026, 9, 23, 3, 30))).isOne();

        assertThat(organizations.findById(ended.getId())).isEmpty();
        assertThat(members.findWithOrganizationByUserId(bob.getId())).isEmpty();
        assertThat(organizations.findById(engines.getId())).isPresent();
        assertThat(members.findWithOrganizationByUserId(ada.getId())).isPresent();
    }

    @Test
    @DisplayName("une organisation a un seul membre OWNER, qui est son propriétaire : la base refuse le second")
    void one_owner_per_organization() {
        User bob = users.save(User.builder().keycloakId("kc-bob-owner").email("bob-owner@it.dev").displayName("Bob").isActive(true).build());
        members.saveAndFlush(OrganizationMember.builder().organization(engines).user(ada).role(OrganizationRole.OWNER).build());
        members.saveAndFlush(OrganizationMember.builder().organization(engines).user(bob).role(OrganizationRole.ADMIN).build());

        assertThatThrownBy(() -> jdbc.update("UPDATE organization_members SET role = 'OWNER' WHERE user_id = ?", bob.getId()))
            .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    @DisplayName("une organisation où il ne reste personne s'efface, quelle que soit la fin de son offre, pas les autres")
    void the_organizations_with_nobody_left_go() {
        Organization empty = entities.persistFlushFind(Organization.builder().uuid(UUID.randomUUID()).name("Empty")
            .plan(OrganizationPlan.GRANTED).seats(2).paidUntil(LocalDateTime.of(2027, 6, 30, 0, 0)).build());
        members.saveAndFlush(OrganizationMember.builder().organization(engines).user(ada).role(OrganizationRole.OWNER).build());
        entities.clear();

        assertThat(organizations.deleteWithoutMembers()).isPositive();

        assertThat(organizations.findById(empty.getId())).isEmpty();
        assertThat(organizations.findById(engines.getId())).isPresent();
    }

    @Test
    @DisplayName("la base refuse une offre qu'elle ne connaît pas")
    void the_database_refuses_an_unknown_plan() {
        assertThatThrownBy(() -> jdbc.update("UPDATE organizations SET plan = 'PLATINUM' WHERE id = ?", engines.getId()))
            .isInstanceOf(DataIntegrityViolationException.class);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "  ", "\t", "\n", " \t\r\n "})
    @DisplayName("la base refuse une organisation sans nom, ou au nom fait de blancs : la licence et l'app le montrent")
    void the_database_refuses_no_name(String name) {
        assertThatThrownBy(() -> jdbc.update("UPDATE organizations SET name = ? WHERE id = ?", name, engines.getId()))
            .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    @DisplayName("la base garde un nom qui a des blancs autour de ses lettres")
    void the_database_keeps_a_name_with_spaces_around() {
        jdbc.update("UPDATE organizations SET name = ? WHERE id = ?", "\tAnalytical Engines ", engines.getId());

        assertThat(jdbc.queryForObject("SELECT name FROM organizations WHERE id = ?", String.class, engines.getId()))
            .isEqualTo("\tAnalytical Engines ");
    }

    @Test
    @DisplayName("la base refuse une organisation sans siège")
    void the_database_refuses_no_seat() {
        assertThatThrownBy(() -> jdbc.update("UPDATE organizations SET seats = 0 WHERE id = ?", engines.getId()))
            .isInstanceOf(DataIntegrityViolationException.class);
    }
}
