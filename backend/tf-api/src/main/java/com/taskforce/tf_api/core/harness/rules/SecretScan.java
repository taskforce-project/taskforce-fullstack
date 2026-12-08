package com.taskforce.tf_api.core.harness.rules;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Le fait {@code secret} du socle (R157 : aucun secret ne sort) : un texte qui part (une commande, une adresse, les
 * arguments d'un outil) porte-t-il un secret ? Les formats reconnus sont ceux dont la forme suffit à dire que c'est un
 * secret : les jetons de TaskForce, de GitHub, GitLab, Slack, des fournisseurs de modèles, de Stripe, d'AWS, de Google,
 * de npm, de Hugging Face, de Linear et de Notion, une clé privée, un jeton de session (JWT). Code déterministe, compilé
 * en JavaScript avec le moteur : le runner et le serveur voient les mêmes secrets.
 *
 * <p>Ce qui n'a pas de forme reconnaissable (un mot de passe, une clé maison) n'est pas vu ici : ce fait-là reste à
 * produire par qui connaît les secrets de l'espace.</p>
 */
public final class SecretScan {

    /**
     * Devant un secret : ni une lettre, ni un chiffre, ni un trait bas, en ASCII. Des bornes écrites, pour que Java et le
     * moteur compilé lisent les mêmes, quel que soit le caractère voisin (R159 de #565, M1).
     */
    private static final String BEFORE = "(?<![A-Za-z0-9_])";
    /** Derrière la clé AWS, la seule dont le format a une longueur fixe : de même. */
    private static final String AFTER = "(?![A-Za-z0-9_])";

    private static final Pattern SECRET = Pattern.compile(String.join("|",
        BEFORE + "tf[adpr]_[A-Za-z0-9_-]{40,}",                  // jetons de TaskForce (personnel, desktop, runner)
        BEFORE + "whsec_[A-Za-z0-9_-]{30,}",                     // secret de signature d'un webhook
        BEFORE + "gh[pousr]_[A-Za-z0-9]{36,}",                   // GitHub
        BEFORE + "github_pat_[A-Za-z0-9_]{50,}",                 // GitHub, jeton à grain fin
        BEFORE + "glpat-[A-Za-z0-9_-]{20,}",                     // GitLab
        BEFORE + "xox[abposr]-[A-Za-z0-9-]{10,}",                // Slack
        BEFORE + "sk-[A-Za-z0-9_-]{32,}",                        // OpenAI, Anthropic (sk-ant-...) et compatibles
        BEFORE + "gsk_[A-Za-z0-9]{40,}",                         // Groq
        BEFORE + "(?:sk|rk)_live_[A-Za-z0-9]{20,}",              // Stripe, clés de production
        BEFORE + "AKIA[0-9A-Z]{16}" + AFTER,                     // AWS, identifiant de clé d'accès
        BEFORE + "AIza[0-9A-Za-z_-]{35}",                        // Google, clé d'API
        BEFORE + "npm_[A-Za-z0-9]{36}",                          // npm
        BEFORE + "hf_[A-Za-z0-9]{34,}",                          // Hugging Face
        BEFORE + "lin_api_[A-Za-z0-9]{40}",                      // Linear
        BEFORE + "(?:secret|ntn)_[A-Za-z0-9]{40,}",              // Notion
        "-----BEGIN [A-Z ]*PRIVATE KEY-----",                    // clé privée
        BEFORE + "eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}")); // jeton de session (JWT)

    /** Ce qui remplace un secret dans un texte qui part : ni lui, ni sa longueur. */
    public static final String WITHHELD = "[TaskForce withheld a secret here]";

    private SecretScan() {
    }

    /**
     * Vrai quand le texte porte au moins un secret d'un format reconnu : tel quel, puis ses échappements d'adresse
     * ({@code %XX}) dépliés, deux fois pour un double encodage (R159 de #565, M4), puis ses échappements JSON lus
     * ({@link #jsonUnescaped}) : le texte d'arguments écrits en JSON se lit comme ils ont été donnés (second tour, N1 et
     * N5). Un secret encodé autrement (base64), coupé en morceaux, ou collé à une lettre, un chiffre ou un trait bas n'est
     * pas vu.
     */
    public static boolean in(String text) {
        if (text == null || text.isEmpty()) {
            return false;
        }
        if (readable(text)) {
            return true;
        }
        String unescaped = jsonUnescaped(text);
        return !unescaped.equals(text) && readable(unescaped);
    }

    /** Le texte tel quel, puis ses {@code %XX} dépliés, une fois et deux fois. */
    private static boolean readable(String text) {
        if (SECRET.matcher(text).find()) {
            return true;
        }
        String once = decoded(text);
        if (once.equals(text)) {
            return false;
        }
        if (SECRET.matcher(once).find()) {
            return true;
        }
        String twice = decoded(once);
        return !twice.equals(once) && SECRET.matcher(twice).find();
    }

    /**
     * Les échappements {@code %XX} d'une adresse dépliés, chacun lu comme le caractère de ce code ; le reste tel quel. Les
     * formats reconnus sont en ASCII : un octet suffit à les retrouver.
     */
    static String decoded(String text) {
        if (text.indexOf('%') < 0) {
            return text;
        }
        StringBuilder out = new StringBuilder(text.length());
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '%' && i + 2 < text.length()) {
                int hi = Character.digit(text.charAt(i + 1), 16);
                int lo = Character.digit(text.charAt(i + 2), 16);
                if (hi >= 0 && lo >= 0) {
                    out.append((char) (hi * 16 + lo));
                    i += 2;
                    continue;
                }
            }
            out.append(c);
        }
        return out.toString();
    }

    /**
     * Les échappements d'une chaîne JSON lus : une barre oblique inverse suivie de n, t, r, b, f, d'un guillemet, d'une
     * barre oblique ou d'une autre barre oblique inverse, ou de la lettre u et de quatre chiffres hexadécimaux. Toute autre
     * barre oblique inverse reste telle quelle.
     */
    static String jsonUnescaped(String text) {
        if (text.indexOf('\\') < 0) {
            return text;
        }
        StringBuilder out = new StringBuilder(text.length());
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '\\' && i + 1 < text.length()) {
                char next = text.charAt(i + 1);
                char read = switch (next) {
                    case 'n' -> '\n';
                    case 't' -> '\t';
                    case 'r' -> '\r';
                    case 'b' -> '\b';
                    case 'f' -> '\f';
                    case '"', '\\', '/' -> next;
                    default -> (char) 0;
                };
                if (read != 0) {
                    out.append(read);
                    i++;
                    continue;
                }
                if (next == 'u' && i + 5 < text.length()) {
                    int code = 0;
                    boolean hex = true;
                    for (int k = i + 2; k <= i + 5 && hex; k++) {
                        int digit = Character.digit(text.charAt(k), 16);
                        hex = digit >= 0;
                        code = code * 16 + digit;
                    }
                    if (hex) {
                        out.append((char) code);
                        i += 5;
                        continue;
                    }
                }
            }
            out.append(c);
        }
        return out.toString();
    }

    /**
     * Le texte, chaque secret d'un format reconnu remplacé par {@link #WITHHELD}, le reste tel quel : un texte qui part en
     * entier (le résumé de l'agent, la sortie de ses tests) garde ce qu'il dit sans ce qu'il ne doit pas porter. Le jeton est
     * retenu jusqu'au bout de ses caractères, même au-delà de ce que son format exige ; une clé privée, de sa première ligne
     * à sa dernière, ou jusqu'à la fin du texte quand elle n'y finit pas. Un mot (une suite sans blanc) qui ne porte un
     * secret qu'une fois ses {@code %XX} dépliés, une adresse le plus souvent, ou ses échappements JSON lus, est retenu
     * entier : la même reconnaissance que {@link #in}.
     */
    public static String mask(String text) {
        if (text == null || text.isEmpty()) {
            return text;
        }
        String raw = maskRaw(text);
        return raw.indexOf('%') < 0 && raw.indexOf('\\') < 0 ? raw : maskEscaped(raw);
    }

    /** Les secrets écrits tels quels. */
    private static String maskRaw(String text) {
        Matcher matcher = SECRET.matcher(text);
        StringBuilder out = null;
        int last = 0;
        while (matcher.find()) {
            int start = matcher.start();
            if (start < last) {
                continue; // dans une part déjà retenue
            }
            int end = matcher.end();
            if (text.startsWith("-----BEGIN", start)) {
                int tag = text.indexOf("-----END", end);
                int close = tag < 0 ? -1 : text.indexOf("-----", tag + 8);
                end = close < 0 ? text.length() : close + 5;
            } else {
                while (end < text.length() && tokenChar(text.charAt(end))) {
                    end++;
                }
            }
            if (out == null) {
                out = new StringBuilder(text.length());
            }
            out.append(text, last, start).append(WITHHELD);
            last = end;
        }
        if (out == null) {
            return text;
        }
        return out.append(text, last, text.length()).toString();
    }

    /**
     * Un mot qui ne porte un secret qu'une fois ses {@code %XX} dépliés ou ses échappements JSON lus : retenu entier, les
     * blancs gardés tels quels.
     */
    private static String maskEscaped(String text) {
        StringBuilder out = new StringBuilder(text.length());
        int i = 0;
        while (i < text.length()) {
            if (Character.isWhitespace(text.charAt(i))) {
                out.append(text.charAt(i));
                i++;
                continue;
            }
            int start = i;
            while (i < text.length() && !Character.isWhitespace(text.charAt(i))) {
                i++;
            }
            String word = text.substring(start, i);
            out.append((word.indexOf('%') >= 0 || word.indexOf('\\') >= 0) && in(word) ? WITHHELD : word);
        }
        return out.toString();
    }

    private static boolean tokenChar(char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
    }
}
