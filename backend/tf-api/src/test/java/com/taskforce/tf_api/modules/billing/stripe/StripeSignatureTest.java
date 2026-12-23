package com.taskforce.tf_api.modules.billing.stripe;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HexFormat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * La signature des webhooks de Stripe, avec un secret tiré pour l'essai : jamais celui d'un vrai point de réception.
 */
@DisplayName("StripeSignature : un webhook vient de Stripe, signé il y a moins de cinq minutes")
class StripeSignatureTest {

    private static final long SIGNED_AT = 1_767_225_600L; // 2026-01-01T00:00:00Z
    private static final byte[] EVENT = "{\"id\":\"evt_test_vector\",\"object\":\"event\"}".getBytes(StandardCharsets.UTF_8);

    private final String secret = "whsec_" + HexFormat.of().formatHex(new SecureRandom().generateSeed(24));

    private static Clock at(long epochSecond) {
        return Clock.fixed(Instant.ofEpochSecond(epochSecond), ZoneOffset.UTC);
    }

    private String header(long timestamp, byte[] payload, String withSecret) {
        return "t=" + timestamp + ",v1=" + StripeSignature.sign(timestamp, payload, withSecret);
    }

    @Test
    @DisplayName("la signature est celle que Stripe documente : HMAC-SHA256 de « t.corps », en hexadécimal")
    void the_signature_is_the_documented_one() {
        // Calculée hors de Java, par le module crypto de Node, sur le même secret d'essai et le même corps.
        assertThat(StripeSignature.sign(SIGNED_AT, EVENT, "whsec_throwaway_for_tests"))
            .isEqualTo("e2cd7a868e5aff56e331acf82356a844aaaf60b2c6e17566457adb3bd44b836b");
    }

    @Test
    @DisplayName("un corps signé avec le secret, à l'instant, passe")
    void a_fresh_signature_verifies() {
        assertThat(StripeSignature.verify(EVENT, header(SIGNED_AT, EVENT, secret), secret, at(SIGNED_AT))).isTrue();
    }

    @Test
    @DisplayName("un autre secret, ou un corps changé d'un octet, ne passe pas")
    void another_secret_or_a_changed_body_fails() {
        String header = header(SIGNED_AT, EVENT, secret);
        byte[] changed = EVENT.clone();
        changed[changed.length - 2] ^= 1;

        assertThat(StripeSignature.verify(EVENT, header, secret + "x", at(SIGNED_AT))).isFalse();
        assertThat(StripeSignature.verify(changed, header, secret, at(SIGNED_AT))).isFalse();
    }

    @Test
    @DisplayName("signé il y a plus de cinq minutes : refusé, un événement rejoué plus tard ne passe pas")
    void an_old_signature_fails() {
        String header = header(SIGNED_AT, EVENT, secret);

        assertThat(StripeSignature.verify(EVENT, header, secret, at(SIGNED_AT + 300))).isTrue();
        assertThat(StripeSignature.verify(EVENT, header, secret, at(SIGNED_AT + 301))).isFalse();
    }

    @Test
    @DisplayName("signé un peu en avance sur l'horloge du service : accepté, comme le font les bibliothèques de Stripe")
    void a_signature_ahead_of_the_clock_verifies() {
        assertThat(StripeSignature.verify(EVENT, header(SIGNED_AT + 120, EVENT, secret), secret, at(SIGNED_AT))).isTrue();
    }

    @Test
    @DisplayName("pendant le changement d'un secret, Stripe signe deux fois : l'une des deux suffit")
    void one_of_several_signatures_is_enough() {
        String header = "t=" + SIGNED_AT + ",v1=" + StripeSignature.sign(SIGNED_AT, EVENT, "whsec_the_old_one")
            + ",v1=" + StripeSignature.sign(SIGNED_AT, EVENT, secret) + ",v0=ignored";
        // Dans l'autre ordre aussi : la bonne signature d'abord, puis celle de l'autre secret.
        String reversed = "t=" + SIGNED_AT + ",v1=" + StripeSignature.sign(SIGNED_AT, EVENT, secret)
            + ",v1=" + StripeSignature.sign(SIGNED_AT, EVENT, "whsec_the_old_one");

        assertThat(StripeSignature.verify(EVENT, header, secret, at(SIGNED_AT))).isTrue();
        assertThat(StripeSignature.verify(EVENT, reversed, secret, at(SIGNED_AT))).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "v1=abc", "t=1767225600", "t=soon,v1=abc", "t=0,v1=abc", "garbage", "t=,v1="})
    @DisplayName("un en-tête sans horodatage ou sans signature lisible ne passe pas")
    void a_malformed_header_fails(String header) {
        assertThat(StripeSignature.verify(EVENT, header, secret, at(SIGNED_AT))).isFalse();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @DisplayName("sans secret, rien ne passe")
    void no_secret_nothing_verifies(String noSecret) {
        assertThat(StripeSignature.verify(EVENT, header(SIGNED_AT, EVENT, secret), noSecret, at(SIGNED_AT))).isFalse();
    }

    @Test
    @DisplayName("ni corps ni en-tête : refusé")
    void nothing_fails() {
        assertThat(StripeSignature.verify(null, header(SIGNED_AT, EVENT, secret), secret, at(SIGNED_AT))).isFalse();
        assertThat(StripeSignature.verify(EVENT, null, secret, at(SIGNED_AT))).isFalse();
    }
}
