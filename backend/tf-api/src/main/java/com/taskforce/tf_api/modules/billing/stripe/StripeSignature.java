package com.taskforce.tf_api.modules.billing.stripe;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * La signature d'un webhook de Stripe ({@code Stripe-Signature}) : {@code t=<secondes>,v1=<signature>[,v1=...]}, où
 * chaque {@code v1} est un HMAC-SHA256, en hexadécimal, de {@code <t>.<corps reçu>} avec le secret du point de
 * réception. Le corps signé est celui reçu, octet pour octet : relu puis réécrit, il ne se vérifierait plus. Un
 * horodatage de plus de {@link #TOLERANCE} refuse un événement rejoué plus tard ; un horodatage en avance passe, comme
 * avec les bibliothèques de Stripe, pour qu'une horloge un peu en retard ne refuse pas les événements. Plusieurs
 * {@code v1} : pendant le changement d'un secret, Stripe signe avec l'ancien et le nouveau.
 */
public final class StripeSignature {

    static final Duration TOLERANCE = Duration.ofMinutes(5);

    private StripeSignature() {
    }

    /** Le corps a été signé avec ce secret, il y a moins de {@link #TOLERANCE}. */
    public static boolean verify(byte[] payload, String header, String secret, Clock clock) {
        if (payload == null || header == null || secret == null || secret.isEmpty()) {
            return false;
        }
        long timestamp = -1;
        List<String> signatures = new ArrayList<>();
        for (String part : header.split(",")) {
            int equals = part.indexOf('=');
            if (equals <= 0) {
                continue;
            }
            String key = part.substring(0, equals).strip();
            String value = part.substring(equals + 1).strip();
            if ("t".equals(key)) {
                try {
                    timestamp = Long.parseLong(value);
                } catch (NumberFormatException e) {
                    return false;
                }
            } else if ("v1".equals(key)) {
                signatures.add(value);
            }
        }
        if (timestamp <= 0 || signatures.isEmpty()) {
            return false;
        }
        if (clock.instant().getEpochSecond() - timestamp > TOLERANCE.toSeconds()) {
            return false;
        }
        byte[] expected = sign(timestamp, payload, secret).getBytes(StandardCharsets.US_ASCII);
        boolean found = false;
        for (String signature : signatures) {
            // Comparée en temps constant : la durée ne dit pas combien de caractères étaient justes.
            found |= MessageDigest.isEqual(expected, signature.getBytes(StandardCharsets.US_ASCII));
        }
        return found;
    }

    /** La signature {@code v1} d'un corps à cet instant : ce que Stripe calcule, et ce que les essais signent. */
    public static String sign(long timestamp, byte[] payload, String secret) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            mac.update((timestamp + ".").getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(mac.doFinal(payload));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HMAC-SHA256 unavailable", e);
        }
    }
}
