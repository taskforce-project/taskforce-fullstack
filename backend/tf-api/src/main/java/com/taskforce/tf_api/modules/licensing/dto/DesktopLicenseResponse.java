package com.taskforce.tf_api.modules.licensing.dto;

import java.util.ArrayList;
import java.util.List;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * La licence que l'app desktop range dans le dossier du compte : l'enveloppe signée ({@code LicenseEnvelope}), ou null
 * quand le compte n'est dans aucune organisation active. Dans ce cas, {@code ended} dit quand l'offre de son équipe a
 * fini, si elle a fini sans qu'il la quitte : l'app dit alors que l'offre est finie, et non qu'il n'y est plus, même
 * quand sa dernière licence, celle d'un abonnement qui se renouvelait, n'avait pas de fin. Un instant ISO-8601 en UTC.
 *
 * <p>L'enveloppe passe champ pour champ, et non comme un nœud JSON : Spring Boot 4 écrit les réponses avec Jackson 3,
 * qui ferait d'un nœud de Jackson 2 un objet ordinaire, que l'app n'ouvrirait pas.</p>
 */
public record DesktopLicenseResponse(Envelope license, String ended) {

    public DesktopLicenseResponse(Envelope license) {
        this(license, null);
    }

    /** L'enveloppe DSSE de la licence : son corps en base64, son type, ses signatures. */
    public record Envelope(String payload, String payloadType, List<Signature> signatures) {
    }

    /** Une signature de l'enveloppe : l'identifiant de la clé et la signature en base64. */
    public record Signature(String keyid, String sig) {
    }

    /** La réponse d'une enveloppe que le service vient de signer ({@code LicenseEnvelope.sign}). */
    public static DesktopLicenseResponse of(JsonNode envelope) {
        List<Signature> signatures = new ArrayList<>();
        for (JsonNode sig : envelope.path("signatures")) {
            signatures.add(new Signature(sig.path("keyid").asText(), sig.path("sig").asText()));
        }
        return new DesktopLicenseResponse(new Envelope(envelope.path("payload").asText(),
            envelope.path("payloadType").asText(), List.copyOf(signatures)));
    }
}
