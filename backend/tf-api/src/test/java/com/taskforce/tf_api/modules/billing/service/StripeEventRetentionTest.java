package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;

@DisplayName("StripeEventRetention : les événements notés s'oublient après trente jours")
class StripeEventRetentionTest {

    private final StripeEventLog events = mock(StripeEventLog.class);
    private final StripeEventRetention retention =
        new StripeEventRetention(events, Clock.fixed(Instant.parse("2026-03-31T03:30:00Z"), ZoneOffset.UTC));

    @Test
    @DisplayName("chaque nuit, ceux reçus il y a plus de trente jours")
    void the_old_ones_go() {
        retention.forgetOldEvents();

        verify(events).forgetBefore(LocalDateTime.of(2026, 3, 1, 3, 30));
    }

    @Test
    @DisplayName("une base indisponible se journalise et attend la nuit suivante, sans arrêter le reste")
    void a_failure_waits_for_the_next_night() {
        when(events.forgetBefore(any())).thenThrow(new DataAccessResourceFailureException("down"));

        assertThatCode(retention::forgetOldEvents).doesNotThrowAnyException();
    }
}
