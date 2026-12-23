package com.taskforce.tf_api.modules.licensing.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.util.Base64;
import java.util.List;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.harness.evidence.EvidenceSeal;

@DisplayName("LicenseEnvelope : une licence signée en Ed25519, sous une enveloppe DSSE")
class LicenseEnvelopeTest {

    private static KeyPair keys() throws Exception {
        return KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
    }

    private static ObjectNode payload() {
        ObjectNode payload = JsonNodeFactory.instance.objectNode();
        payload.put("v", 1);
        payload.put("plan", "TEAM");
        return payload;
    }

    @Test
    @DisplayName("ce que le service signe s'ouvre avec sa clé publique, et dit ce qui a été signé")
    void a_signed_license_opens_with_the_service_key() throws Exception {
        KeyPair service = keys();
        ObjectNode envelope = LicenseEnvelope.sign(payload(), service.getPrivate(), service.getPublic());

        LicenseEnvelope.Opened opened = LicenseEnvelope.open(envelope, List.of(service.getPublic()));

        assertThat(opened.valid()).isTrue();
        assertThat(opened.payload().path("plan").asText()).isEqualTo("TEAM");
        assertThat(envelope.path("payloadType").asText()).isEqualTo(LicenseEnvelope.PAYLOAD_TYPE);
        assertThat(envelope.path("signatures").get(0).path("keyid").asText()).startsWith("sha256:");
    }

    @Test
    @DisplayName("une licence signée par une autre clé ne s'ouvre pas : l'app ne croit que les clés qu'elle connaît")
    void a_license_signed_by_another_key_does_not_open() throws Exception {
        KeyPair other = keys();
        ObjectNode envelope = LicenseEnvelope.sign(payload(), other.getPrivate(), other.getPublic());

        LicenseEnvelope.Opened opened = LicenseEnvelope.open(envelope, List.of(keys().getPublic()));

        assertThat(opened.valid()).isFalse();
        assertThat(opened.payload()).isNull();
    }

    @Test
    @DisplayName("une signature ne vaut que sous l'identifiant de sa clé : signée par une clé connue, nommée comme une autre, "
        + "elle ne s'ouvre pas")
    void a_signature_counts_under_its_own_key_id_only() throws Exception {
        KeyPair service = keys();
        KeyPair next = keys();
        ObjectNode envelope = LicenseEnvelope.sign(payload(), service.getPrivate(), service.getPublic());
        ((ObjectNode) envelope.path("signatures").get(0)).put("keyid", EvidenceSeal.keyId(next.getPublic().getEncoded()));

        assertThat(LicenseEnvelope.open(envelope, List.of(service.getPublic(), next.getPublic())).valid()).isFalse();
    }

    @Test
    @DisplayName("une licence changée après sa signature ne s'ouvre pas")
    void a_changed_license_does_not_open() throws Exception {
        KeyPair service = keys();
        ObjectNode envelope = LicenseEnvelope.sign(payload(), service.getPrivate(), service.getPublic());
        ObjectNode changed = payload();
        changed.put("seats", 500);
        envelope.put("payload", Base64.getEncoder().encodeToString(changed.toString().getBytes()));

        assertThat(LicenseEnvelope.open(envelope, List.of(service.getPublic())).valid()).isFalse();
    }

    @Test
    @DisplayName("rien d'autre qu'une enveloppe de licence ne s'ouvre")
    void only_a_license_envelope_opens() throws Exception {
        KeyPair service = keys();
        ObjectNode envelope = LicenseEnvelope.sign(payload(), service.getPrivate(), service.getPublic());
        envelope.put("payloadType", "application/vnd.in-toto+json");

        assertThat(LicenseEnvelope.open(envelope, List.of(service.getPublic())).valid()).isFalse();
        assertThat(LicenseEnvelope.open(null, List.of(service.getPublic())).valid()).isFalse();
        assertThat(LicenseEnvelope.open(JsonNodeFactory.instance.objectNode(), List.of(service.getPublic())).valid()).isFalse();
    }
}
