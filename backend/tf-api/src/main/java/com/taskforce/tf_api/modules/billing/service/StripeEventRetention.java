package com.taskforce.tf_api.modules.billing.service;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import lombok.extern.slf4j.Slf4j;

/**
 * Les événements de Stripe notés s'oublient après {@link #KEPT}, chaque nuit à l'heure des autres durées de conservation
 * : Stripe ne relivre plus un événement après trois jours, la trace d'un mois suffit pour comprendre ce qui est arrivé.
 */
@Slf4j
@Component
@Profile("!desktop")
public class StripeEventRetention {

    static final Duration KEPT = Duration.ofDays(30);

    private final StripeEventLog events;
    private final Clock clock;

    @Autowired
    public StripeEventRetention(StripeEventLog events) {
        this(events, Clock.systemUTC());
    }

    StripeEventRetention(StripeEventLog events, Clock clock) {
        this.events = events;
        this.clock = clock;
    }

    /** Chaque nuit ; un échec se journalise et attend la nuit suivante, sans arrêter le reste. */
    @Scheduled(cron = "${taskforce.retention.cron:0 30 3 * * *}")
    public void forgetOldEvents() {
        try {
            int forgotten = events.forgetBefore(LocalDateTime.now(clock).minus(KEPT));
            log.info("Retention: {} Stripe event(s) received more than 30 days ago forgotten", forgotten);
        } catch (RuntimeException e) {
            log.error("Retention: the old Stripe events could not be forgotten: {}", e.getMessage(), e);
        }
    }
}
