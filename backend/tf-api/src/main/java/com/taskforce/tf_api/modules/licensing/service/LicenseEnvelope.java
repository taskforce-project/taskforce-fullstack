package com.taskforce.tf_api.modules.licensing.service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.Signature;
import java.util.Base64;
import java.util.List;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.harness.evidence.CanonicalJson;
import com.taskforce.tf_api.core.harness.evidence.EvidenceSeal;

/**
 * La licence d'une organisation, signée par le service en ligne : une enveloppe DSSE en Ed25519, comme les sceaux des
 * dossiers ({@link EvidenceSeal}), sans nouvelle dépendance. Le corps est le JSON canonique de la licence ; l'enveloppe
 * porte son type, propre aux licences, et l'identifiant de la clé qui l'a signée ({@code sha256:} et l'empreinte de sa
 * clé publique).
 *
 * <p>Une enveloppe ne s'ouvre qu'avec une clé que l'app connaît d'avance : jamais avec une clé qu'elle porterait.</p>
 */
public final class LicenseEnvelope {

    public static final String PAYLOAD_TYPE = "application/vnd.taskforce.license+json";

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Opened INVALID = new Opened(false, null);

    private LicenseEnvelope() {
    }

    /** Une enveloppe ouverte : la signature tient-elle avec une clé connue, et la licence, null sinon. */
    public record Opened(boolean valid, ObjectNode payload) {
    }

    /** Signe la licence avec la clé du service. */
    public static ObjectNode sign(ObjectNode payload, PrivateKey privateKey, PublicKey publicKey) {
        byte[] body = CanonicalJson.of(payload).getBytes(StandardCharsets.UTF_8);
        byte[] signature;
        try {
            Signature signer = Signature.getInstance("Ed25519");
            signer.initSign(privateKey);
            signer.update(EvidenceSeal.pae(PAYLOAD_TYPE, body));
            signature = signer.sign();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("The license could not be signed", e);
        }
        ObjectNode envelope = JsonNodeFactory.instance.objectNode();
        envelope.put("payload", Base64.getEncoder().encodeToString(body));
        envelope.put("payloadType", PAYLOAD_TYPE);
        ObjectNode sig = envelope.putArray("signatures").addObject();
        sig.put("keyid", EvidenceSeal.keyId(publicKey.getEncoded()));
        sig.put("sig", Base64.getEncoder().encodeToString(signature));
        return envelope;
    }

    /**
     * Ouvre une enveloppe avec les clés que l'app connaît (la courante et la suivante, pour changer de clé sans casser
     * les postes). Invalide si ce n'est pas une enveloppe de licence, si aucune signature n'est d'une clé connue, ou si
     * la licence a changé après sa signature.
     */
    public static Opened open(JsonNode envelope, List<PublicKey> trusted) {
        if (envelope == null || !envelope.isObject() || !PAYLOAD_TYPE.equals(envelope.path("payloadType").asText())
            || trusted == null || trusted.isEmpty()) {
            return INVALID;
        }
        try {
            byte[] body = Base64.getDecoder().decode(envelope.path("payload").asText(""));
            byte[] pae = EvidenceSeal.pae(PAYLOAD_TYPE, body);
            for (JsonNode sig : envelope.path("signatures")) {
                String keyId = sig.path("keyid").asText("");
                for (PublicKey key : trusted) {
                    if (keyId.equals(EvidenceSeal.keyId(key.getEncoded())) && verifies(key, pae, sig.path("sig").asText(""))) {
                        return JSON.readTree(body) instanceof ObjectNode payload ? new Opened(true, payload) : INVALID;
                    }
                }
            }
            return INVALID;
        } catch (IllegalArgumentException | GeneralSecurityException | IOException e) {
            return INVALID;
        }
    }

    private static boolean verifies(PublicKey key, byte[] pae, String signature) throws GeneralSecurityException {
        Signature verifier = Signature.getInstance("Ed25519");
        verifier.initVerify(key);
        verifier.update(pae);
        return verifier.verify(Base64.getDecoder().decode(signature));
    }
}
