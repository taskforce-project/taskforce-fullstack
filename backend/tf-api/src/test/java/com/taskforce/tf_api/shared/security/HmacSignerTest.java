package com.taskforce.tf_api.shared.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

class HmacSignerTest {

    private static final Instant T0 = Instant.parse("2026-01-01T10:00:00Z");
    private static final String SECRET = "test-secret";

    private static HmacSigner signer(String purpose, Duration later) {
        return new HmacSigner(SECRET, purpose, Clock.fixed(T0.plus(later), ZoneOffset.UTC));
    }

    @Test
    @DisplayName("un jeton rend son âge sous le même usage")
    void aTokenGivesItsAge() {
        String token = signer("oauth-state", Duration.ZERO).issue();

        assertThat(signer("oauth-state", Duration.ofMinutes(2)).ageOf(token)).isEqualTo(Duration.ofMinutes(2));
    }

    @Test
    @DisplayName("une clé par usage : un jeton signé pour un usage ne vaut rien pour un autre, au même secret")
    void aTokenOfOnePurposeIsWorthNothingForAnother() {
        String token = signer("human-challenge", Duration.ZERO).issue();

        assertThat(signer("oauth-state", Duration.ZERO).ageOf(token)).isNull();
        assertThat(signer("human-challenge", Duration.ZERO).ageOf(token)).isEqualTo(Duration.ZERO);
    }

    @Test
    @DisplayName("un jeton lié vaut avec sa valeur, et avec elle seule")
    void aBoundTokenNeedsItsValue() {
        HmacSigner signer = signer("oauth-state", Duration.ZERO);
        String token = signer.issueBoundTo("browser-1");

        assertThat(token).doesNotContain("browser-1");
        assertThat(signer.ageOf(token, "browser-1")).isEqualTo(Duration.ZERO);
        assertThat(signer.ageOf(token, "browser-2")).isNull();
        assertThat(signer.ageOf(token)).isNull();
    }

    @ParameterizedTest(name = "« {0} »")
    @NullAndEmptySource
    @ValueSource(strings = {"  "})
    @DisplayName("sans valeur présentée, un jeton lié ne vaut rien, et on n'en émet pas")
    void aBoundTokenWithoutValue(String missing) {
        HmacSigner signer = signer("oauth-state", Duration.ZERO);
        String token = signer.issueBoundTo("browser-1");

        assertThat(signer.ageOf(token, missing)).isNull();
        assertThatThrownBy(() -> signer.issueBoundTo(missing)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("un jeton qui n'est lié à rien ne vaut pas comme jeton lié")
    void anUnboundTokenIsNotABoundOne() {
        HmacSigner signer = signer("oauth-state", Duration.ZERO);

        assertThat(signer.ageOf(signer.issue(), "browser-1")).isNull();
    }

    @Test
    @DisplayName("un jeton retouché ne vaut rien")
    void aChangedTokenIsWorthNothing() {
        HmacSigner signer = signer("oauth-state", Duration.ZERO);
        String token = signer.issueBoundTo("browser-1");
        String[] parts = token.split("\\.");
        String earlier = parts[0] + "." + (Long.parseLong(parts[1]) - 60_000) + "." + parts[2];

        assertThat(signer.ageOf(earlier, "browser-1")).isNull();
        assertThat(signer.ageOf("not-a-token", "browser-1")).isNull();
    }

    @Test
    @DisplayName("sans secret, rien n'est signé ni accepté")
    void withoutSecret() {
        HmacSigner signer = new HmacSigner("", "oauth-state", Clock.systemUTC());

        assertThat(signer.isEnabled()).isFalse();
        assertThat(signer.issue()).isEmpty();
        assertThat(signer.issueBoundTo("browser-1")).isEmpty();
        assertThat(signer.ageOf("a.1.b", "browser-1")).isNull();
    }

    @ParameterizedTest(name = "« {0} »")
    @NullAndEmptySource
    @DisplayName("un signataire a toujours un usage")
    void aSignerNeedsAPurpose(String purpose) {
        assertThatThrownBy(() -> new HmacSigner(SECRET, purpose, Clock.systemUTC()))
            .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("deux valeurs au hasard ne se ressemblent pas")
    void newBindingsDiffer() {
        assertThat(HmacSigner.newBinding()).isNotEqualTo(HmacSigner.newBinding()).hasSize(24);
    }
}
