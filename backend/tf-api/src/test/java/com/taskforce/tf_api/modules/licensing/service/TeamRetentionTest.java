package com.taskforce.tf_api.modules.licensing.service;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataAccessResourceFailureException;

import com.taskforce.tf_api.modules.licensing.repository.OrganizationRepository;

@ExtendWith(MockitoExtension.class)
@DisplayName("TeamRetention : une équipe s'efface 90 jours après la fin de son offre")
class TeamRetentionTest {

    private static final Clock NOW = Clock.fixed(Instant.parse("2026-12-22T03:30:00Z"), ZoneOffset.UTC);

    @Mock private OrganizationRepository organizations;

    @Test
    @DisplayName("efface les équipes dont l'offre a fini il y a plus de 90 jours, à l'heure UTC")
    void erases_the_teams_ended_90_days_ago() {
        new TeamRetention(organizations, NOW).eraseEndedTeams();

        verify(organizations).deleteEndedBefore(LocalDateTime.of(2026, 9, 23, 3, 30));
    }

    @Test
    @DisplayName("efface aussi les équipes où il ne reste personne, quelle que soit la fin de leur offre")
    void erases_the_teams_with_nobody_left() {
        new TeamRetention(organizations, NOW).eraseEndedTeams();

        verify(organizations).deleteWithoutMembers();
    }

    @Test
    @DisplayName("une base qui ne répond pas n'arrête pas le travail de nuit")
    void a_failure_waits_for_the_next_night() {
        when(organizations.deleteEndedBefore(any())).thenThrow(new DataAccessResourceFailureException("down"));

        assertThatCode(() -> new TeamRetention(organizations, NOW).eraseEndedTeams()).doesNotThrowAnyException();
    }
}
