package com.taskforce.tf_api.shared.security;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Jeton court signé et horodaté, sans stockage.
 *
 * <p>Format : {@code base64url(nonce).epochMillis.base64url(hmac)}. La signature couvre le nonce et
 * l'horodatage : on peut donc vérifier qu'un jeton vient bien de ce serveur et connaître son âge,
 * sans rien conserver côté serveur.</p>
 *
 * <p><b>Une clé par usage.</b> La clé de signature dérive du secret et de l'usage nommé à la construction
 * (HMAC-SHA256 du nom de l'usage, sous le secret) : un jeton signé pour un usage ne vaut rien pour un autre, même
 * quand les usages partagent un secret.</p>
 *
 * <p><b>Un jeton lié.</b> {@link #issueBoundTo} signe aussi une valeur que le jeton ne porte pas, gardée ailleurs par
 * l'appelant (un cookie du navigateur) : seul celui qui présente les deux le fait valoir ({@link #ageOf(String, String)}).</p>
 *
 * <p><b>Pourquoi cette classe existe.</b> Deux besoins du projet réclamaient exactement ce mécanisme :
 * le défi anti-robot de l'inscription ({@link HumanChallengeService}) et l'état anti-CSRF de la
 * connexion via un fournisseur externe ({@code OAuthLoginService}). L'écrire deux fois aurait signifié
 * deux implémentations cryptographiques à relire, à corriger et à garder d'accord — c'est précisément
 * le genre de duplication qui finit par diverger sur le détail qui compte, ici la comparaison à temps
 * constant.</p>
 *
 * <p>Les <b>politiques</b> (durée de validité, délai minimal, messages d'erreur) restent chez les
 * appelants : elles diffèrent d'un usage à l'autre, et seule la mécanique est commune.</p>
 *
 * <p>Un état signé plutôt qu'une ligne en base : la table {@code oauth_states} existante impose un
 * {@code workspace_id} non nul, ce qui convient à une intégration mais pas à une connexion — à cet
 * instant la personne n'a ni workspace, ni parfois même de compte. Réutiliser la table aurait exigé de
 * relâcher cette contrainte pour tout le monde.</p>
 */
public final class HmacSigner {

    private static final String ALGO = "HmacSHA256";
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Base64.Encoder ENCODER = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder DECODER = Base64.getUrlDecoder();

    private final byte[] key;
    private final Clock clock;

    /**
     * Un signataire pour cet usage. Secret vide ou nul → {@link #isEnabled()} renvoie faux et rien n'est signé.
     *
     * @param purpose le nom de l'usage, d'où dérive la clé ; jamais vide
     */
    public HmacSigner(String secret, String purpose, Clock clock) {
        if (purpose == null || purpose.isBlank()) {
            throw new IllegalArgumentException("A signer needs a purpose");
        }
        this.key = (secret == null || secret.isBlank())
            ? new byte[0]
            : mac(secret.getBytes(StandardCharsets.UTF_8), "taskforce/" + purpose);
        this.clock = clock;
    }

    public boolean isEnabled() {
        return key.length > 0;
    }

    /** Émet un jeton signé horodaté à l'instant courant. Chaîne vide si aucune clé n'est configurée. */
    public String issue() {
        return issueWith(null);
    }

    /**
     * Émet un jeton signé horodaté, lié à cette valeur : la signature la couvre, le jeton ne la porte pas. Chaîne vide
     * si aucune clé n'est configurée.
     */
    public String issueBoundTo(String binding) {
        if (binding == null || binding.isBlank()) {
            throw new IllegalArgumentException("A bound token needs a value to bind to");
        }
        return issueWith(binding);
    }

    /** Une valeur au hasard, pour {@link #issueBoundTo} : 18 octets en base64url. */
    public static String newBinding() {
        byte[] value = new byte[18];
        RANDOM.nextBytes(value);
        return ENCODER.encodeToString(value);
    }

    private String issueWith(String binding) {
        if (!isEnabled()) {
            return "";
        }
        byte[] nonce = new byte[12];
        RANDOM.nextBytes(nonce);
        String payload = ENCODER.encodeToString(nonce) + "." + clock.instant().toEpochMilli();
        return payload + "." + ENCODER.encodeToString(sign(payload, binding));
    }

    /**
     * Vérifie la signature et renvoie l'<b>âge</b> du jeton, ou {@code null} si la signature est
     * invalide, absente ou malformée.
     *
     * <p>L'âge est rendu à l'appelant plutôt que jugé ici : un défi anti-robot veut un délai
     * <i>minimal</i>, un état anti-CSRF une fenêtre <i>courte</i>. La mécanique est commune, la
     * politique non.</p>
     */
    public Duration ageOf(String token) {
        return ageWith(token, null);
    }

    /**
     * Comme {@link #ageOf(String)}, pour un jeton émis par {@link #issueBoundTo} : {@code null} aussi quand la valeur
     * présentée n'est pas celle du jeton, ou manque.
     */
    public Duration ageOf(String token, String binding) {
        if (binding == null || binding.isBlank()) {
            return null;
        }
        return ageWith(token, binding);
    }

    private Duration ageWith(String token, String binding) {
        if (!isEnabled() || token == null || token.isBlank()) {
            return null;
        }
        String[] parts = token.split("\\.");
        if (parts.length != 3) {
            return null;
        }

        String payload = parts[0] + "." + parts[1];
        byte[] recu;
        try {
            recu = DECODER.decode(parts[2]);
        } catch (IllegalArgumentException e) {
            return null;
        }

        // Comparaison à temps constant : une comparaison naïve laisserait fuiter la signature
        // attendue, octet par octet, à qui mesure le temps de réponse.
        if (!MessageDigest.isEqual(sign(payload, binding), recu)) {
            return null;
        }

        try {
            return Duration.between(Instant.ofEpochMilli(Long.parseLong(parts[1])), clock.instant());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /** La signature du jeton ; liée, elle couvre aussi la valeur, après un saut de ligne que le jeton ne contient pas. */
    private byte[] sign(String payload, String binding) {
        return mac(key, binding == null ? payload : payload + "\n" + binding);
    }

    private static byte[] mac(byte[] key, String data) {
        try {
            Mac mac = Mac.getInstance(ALGO);
            mac.init(new SecretKeySpec(key, ALGO));
            return mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new IllegalStateException("Signing failed", e);
        }
    }
}
