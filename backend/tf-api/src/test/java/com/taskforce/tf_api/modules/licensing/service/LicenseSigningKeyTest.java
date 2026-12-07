package com.taskforce.tf_api.modules.licensing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.util.Base64;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

@DisplayName("LicenseSigningKey : la clé du service, donnée par l'exploitant, jamais tirée au démarrage")
class LicenseSigningKeyTest {

    @TempDir private Path dir;

    private static KeyPair keys() throws Exception {
        return KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
    }

    @Test
    @DisplayName("se lit en base64 dans l'environnement, et refait la même paire")
    void reads_an_inline_key() throws Exception {
        KeyPair service = keys();
        String inline = Base64.getEncoder().encodeToString(service.getPrivate().getEncoded());

        LicenseSigningKey key = new LicenseSigningKey(inline, "");

        assertThat(key.keys()).hasValueSatisfying(pair ->
            assertThat(pair.getPublic().getEncoded()).isEqualTo(service.getPublic().getEncoded()));
    }

    @Test
    @DisplayName("se lit en PEM dans un fichier")
    void reads_a_pem_file() throws Exception {
        KeyPair service = keys();
        Path file = dir.resolve("license-signing-key.pem");
        Files.writeString(file, "-----BEGIN PRIVATE KEY-----\n"
            + Base64.getMimeEncoder(64, "\n".getBytes()).encodeToString(service.getPrivate().getEncoded())
            + "\n-----END PRIVATE KEY-----\n");

        assertThat(new LicenseSigningKey("", file.toString()).keys()).hasValueSatisfying(pair ->
            assertThat(pair.getPublic().getEncoded()).isEqualTo(service.getPublic().getEncoded()));
    }

    @Test
    @DisplayName("sans clé, aucune licence : rien n'est tiré au hasard, que l'app ne connaîtrait pas")
    void no_key_signs_nothing() {
        assertThat(new LicenseSigningKey("", "").keys()).isEmpty();
        assertThat(new LicenseSigningKey(null, null).keys()).isEmpty();
    }

    @Test
    @DisplayName("une clé illisible, ou un fichier absent, arrête le démarrage")
    void an_unreadable_key_stops_the_start() {
        assertThatThrownBy(() -> new LicenseSigningKey("not a key", "")).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new LicenseSigningKey("", dir.resolve("missing.pem").toString()))
            .isInstanceOf(IllegalStateException.class);
    }
}
