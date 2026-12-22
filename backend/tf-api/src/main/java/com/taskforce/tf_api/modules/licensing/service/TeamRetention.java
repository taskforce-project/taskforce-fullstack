package com.taskforce.tf_api.modules.licensing.service;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import com.taskforce.tf_api.modules.licensing.repository.OrganizationRepository;

import lombok.extern.slf4j.Slf4j;

/**
 * Les équipes dont l'offre a fini s'effacent {@link #KEPT_AFTER_THE_END} après sa fin, avec leurs membres : de quoi
 * reprendre l'offre sans tout refaire, et rien de plus (la conception des comptes et de la facturation, « À l'échéance »).
 * À l'heure des autres durées de conservation ({@code RetentionScheduler}), sur le service en ligne seulement : l'app
 * desktop n'a pas d'équipes. Une équipe où il ne reste personne s'efface aussi, quelle que soit la fin de son offre.
 */
@Slf4j
@Component
@Profile("!desktop")
public class TeamRetention {

    static final Duration KEPT_AFTER_THE_END = Duration.ofDays(90);

    private final OrganizationRepository organizations;
    private final Clock clock;

    @Autowired
    public TeamRetention(OrganizationRepository organizations) {
        this(organizations, Clock.systemUTC());
    }

    TeamRetention(OrganizationRepository organizations, Clock clock) {
        this.organizations = organizations;
        this.clock = clock;
    }

    /** Chaque nuit ; un échec se journalise et attend la nuit suivante, sans arrêter le reste. */
    @Scheduled(cron = "${taskforce.retention.cron:0 30 3 * * *}")
    public void eraseEndedTeams() {
        try {
            int erased = organizations.deleteEndedBefore(LocalDateTime.now(clock).minus(KEPT_AFTER_THE_END));
            int empty = organizations.deleteWithoutMembers();
            log.info("Retention: {} team(s) whose plan ended more than 90 days ago erased, {} with nobody left", erased, empty);
        } catch (RuntimeException e) {
            log.error("Retention: the teams whose plan ended could not be erased: {}", e.getMessage(), e);
        }
    }
}
