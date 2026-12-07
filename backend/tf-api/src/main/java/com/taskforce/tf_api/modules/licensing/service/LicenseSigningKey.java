package com.taskforce.tf_api.modules.licensing.service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.util.Optional;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import com.taskforce.tf_api.core.harness.evidence.EvidenceSeal;
import com.taskforce.tf_api.core.harness.evidence.EvidenceSigner;

import lombok.extern.slf4j.Slf4j;

/**
 * La clé qui signe les licences, sur le service en ligne seulement : une clé privée Ed25519 en PKCS#8 (PEM ou base64),
 * donnée par {@code TF_LICENSE_SIGNING_KEY} ou par le fichier {@code TF_LICENSE_SIGNING_KEY_FILE}. Elle naît sur le
 * serveur ({@code ops/cloud/license-key.sh}) et n'en sort pas ; sa clé publique est dans l'app desktop, qui ne croit
 * qu'elle. Jamais tirée au démarrage : une clé que l'app ne connaît pas signerait des licences qu'aucun poste n'ouvre.
 * Sans clé, le service ne rend aucune licence, et le journal le dit.
 */
@Slf4j
@Component
@Profile("!desktop")
public class LicenseSigningKey {

    private final KeyPair keys;

    public LicenseSigningKey(
        @Value("${licensing.signing-key:}") String inline,
        @Value("${licensing.signing-key-file:}") String file
    ) {
        try {
            if (inline != null && !inline.isBlank()) {
                this.keys = EvidenceSigner.fromPrivate(EvidenceSigner.parsePrivate(inline));
            } else if (file != null && !file.isBlank()) {
                this.keys = EvidenceSigner.fromPrivate(
                    EvidenceSigner.parsePrivate(Files.readString(Path.of(file.strip()), StandardCharsets.UTF_8)));
            } else {
                this.keys = null;
            }
        } catch (GeneralSecurityException | IOException e) {
            throw new IllegalStateException("The license signing key cannot be read: " + e.getMessage(), e);
        }
        if (keys == null) {
            log.warn("License signing key not configured (TF_LICENSE_SIGNING_KEY or TF_LICENSE_SIGNING_KEY_FILE): "
                + "the desktop app gets no license");
        } else {
            log.info("License signing key {}", EvidenceSeal.keyId(keys.getPublic().getEncoded()));
        }
    }

    /** La paire de clés, absente si l'exploitant n'en a pas donné. */
    public Optional<KeyPair> keys() {
        return Optional.ofNullable(keys);
    }
}
