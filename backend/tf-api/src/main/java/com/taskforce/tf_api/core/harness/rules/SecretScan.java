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
     * Les jetons reconnus, chacun à la longueur exacte que sa forme demande : ce qui la dépasse ne change pas la réponse,
     * et le masque le retient ({@link Reader#withheldTo}). Aucun ne se lit collé à ce qui le précède (une lettre, un
     * chiffre, un trait bas) ; la clé AWS ne se lit pas non plus collée à ce qui la suit. Ces bornes se lisent en Java
     * ({@link Reader}), comme les deux formats sans longueur fixée, la clé privée et le jeton de session. Le motif n'a
     * donc ni retour arrière ({@code (?<!...)}) ni répétition sans fin : le temps suit la taille du texte, et un texte
     * long se lit en entier, sur le serveur comme dans le moteur compilé en JavaScript (R159 de #573 et de #576).
     */
    private static final Pattern TOKEN = Pattern.compile(String.join("|",
        "tf[adpr]_[A-Za-z0-9_-]{40}",                   // jetons de TaskForce (personnel, desktop, runner)
        "whsec_[A-Za-z0-9_-]{30}",                      // secret de signature d'un webhook
        "gh[pousr]_[A-Za-z0-9]{36}",                    // GitHub
        "github_pat_[A-Za-z0-9_]{50}",                  // GitHub, jeton à grain fin
        "glpat-[A-Za-z0-9_-]{20}",                      // GitLab
        "xox[abposr]-[A-Za-z0-9-]{10}",                 // Slack
        "sk-[A-Za-z0-9_-]{32}",                         // OpenAI, Anthropic (sk-ant-...) et compatibles
        "gsk_[A-Za-z0-9]{40}",                          // Groq
        "(?:sk|rk)_live_[A-Za-z0-9]{20}",               // Stripe, clés de production
        "AKIA[0-9A-Z]{16}",                             // AWS, identifiant de clé d'accès
        "AIza[0-9A-Za-z_-]{35}",                        // Google, clé d'API
        "npm_[A-Za-z0-9]{36}",                          // npm
        "hf_[A-Za-z0-9]{34}",                           // Hugging Face
        "lin_api_[A-Za-z0-9]{40}",                      // Linear
        "(?:secret|ntn)_[A-Za-z0-9]{40}"));             // Notion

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
        if (new Reader(text).next(0)) {
            return true;
        }
        String once = decoded(text);
        if (once.equals(text)) {
            return false;
        }
        if (new Reader(once).next(0)) {
            return true;
        }
        String twice = decoded(once);
        return !twice.equals(once) && new Reader(twice).next(0);
    }

    /**
     * Une lecture d'un texte, de gauche à droite : le secret trouvé va de {@code start} à {@code end}. Une suite de
     * caractères de jeton ne se parcourt qu'une fois, même quand plusieurs secrets y commencent ; la fin d'une clé privée
     * aussi.
     */
    private static final class Reader {

        private final String text;
        private final Matcher token;
        private int start;
        private int end;
        /** La fin de la dernière suite parcourue, et celle du jeton de session dont elle est la première part (-1 : aucun). */
        private int runEnd;
        private int sessionEnd = -1;
        /** La dernière ligne de la clé privée déjà lue, et sa fin ; celle du texte quand la clé n'y finit pas. */
        private int keyLastLine = -1;
        private int keyEnd;

        Reader(String text) {
            this.text = text;
            this.token = TOKEN.matcher(text);
        }

        /**
         * Le prochain secret à partir de {@code from}, ses bornes comprises : la première place où un format tient. La
         * borne de devant se lit avant d'essayer les formats, sauf devant un tiret : seule la clé privée commence par
         * lui, et elle n'a pas de borne.
         */
        boolean next(int from) {
            for (int at = from; at < text.length(); at++) {
                int found = -1;
                if (text.charAt(at) == '-') {
                    found = privateKey(at);
                } else if (at == 0 || !wordChar(text.charAt(at - 1))) {
                    found = text.startsWith("eyJ", at) ? sessionToken(at) : token(at);
                }
                if (found >= 0) {
                    start = at;
                    end = found;
                    return true;
                }
            }
            return false;
        }

        /**
         * Jusqu'où le secret trouvé est retenu : un jeton, jusqu'au bout de ses caractères, même au-delà de ce que son
         * format exige ; une clé privée, de sa première ligne à sa dernière, ou jusqu'à la fin du texte quand elle n'y
         * finit pas.
         */
        int withheldTo() {
            if (text.charAt(start) != '-') {
                return Math.max(end, run(start));
            }
            if (end > keyLastLine) {
                int tag = text.indexOf("-----END", end);
                int close = tag < 0 ? -1 : text.indexOf("-----", tag + 8);
                keyLastLine = tag < 0 ? text.length() : tag;
                keyEnd = close < 0 ? text.length() : close + 5;
            }
            return keyEnd;
        }

        /** La fin du jeton qui commence ici, à la longueur que sa forme demande, ou -1. */
        private int token(int at) {
            if (!token.region(at, text.length()).lookingAt()) {
                return -1;
            }
            int after = token.end();
            // Une clé AWS collée à la lettre, au chiffre ou au trait bas qui la suit : ce n'en est pas une.
            boolean glued = text.startsWith("AKIA", at) && after < text.length() && wordChar(text.charAt(after));
            return glued ? -1 : after;
        }

        /** La fin de la première ligne de la clé privée qui commence ici (« -----BEGIN ... PRIVATE KEY----- »), ou -1. */
        private int privateKey(int at) {
            if (!text.startsWith("-----BEGIN ", at)) {
                return -1;
            }
            int label = at + 11;
            int i = label;
            while (i < text.length() && (text.charAt(i) == ' ' || (text.charAt(i) >= 'A' && text.charAt(i) <= 'Z'))) {
                i++;
            }
            return i - label >= 11 && text.startsWith("PRIVATE KEY-----", i - 11) ? i + 5 : -1;
        }

        /**
         * La fin du jeton de session qui commence ici, ou -1 : trois parts séparées par un point, « eyJ » et dix
         * caractères au moins, deux fois, puis dix caractères au moins.
         */
        private int sessionToken(int at) {
            return run(at) - at >= 13 ? sessionEnd : -1;
        }

        /** La fin de la suite de caractères de jeton où se trouve {@code at} ; les places se lisent dans l'ordre du texte. */
        private int run(int at) {
            if (at >= runEnd) {
                runEnd = endOfRun(at);
                sessionEnd = sessionAfter(runEnd);
            }
            return runEnd;
        }

        /** La fin du jeton de session dont la première part finit en {@code first}, ou -1. */
        private int sessionAfter(int first) {
            if (!text.startsWith(".eyJ", first)) {
                return -1;
            }
            int second = endOfRun(first + 4);
            if (second - first < 14 || second == text.length() || text.charAt(second) != '.') {
                return -1;
            }
            int third = endOfRun(second + 1);
            return third - second >= 11 ? third : -1;
        }

        private int endOfRun(int from) {
            int i = from;
            while (i < text.length() && tokenChar(text.charAt(i))) {
                i++;
            }
            return i;
        }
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
     * Le texte, chaque secret d'un format reconnu remplacé par {@link #WITHHELD}, le reste tel quel : un texte qui part
     * en entier (le résumé de l'agent, la sortie de ses tests) garde ce qu'il dit sans ce qu'il ne doit pas porter. Le
     * jeton est retenu jusqu'au bout de ses caractères, même au-delà de ce que son format exige ; une clé privée, de sa
     * première ligne à sa dernière, ou jusqu'à la fin du texte quand elle n'y finit pas ; deux secrets qui se touchent ou
     * se chevauchent, chacun jusqu'à sa fin. Un mot (une suite sans blanc) qui ne porte un secret qu'une fois ses
     * {@code %XX} dépliés, une adresse le plus souvent, ou ses échappements JSON lus, est retenu entier : la même
     * reconnaissance que {@link #in}.
     */
    public static String mask(String text) {
        if (text == null || text.isEmpty()) {
            return text;
        }
        String raw = maskRaw(text);
        return raw.indexOf('%') < 0 && raw.indexOf('\\') < 0 ? raw : maskEscaped(raw);
    }

    /**
     * Les secrets écrits tels quels : la part retenue est l'union de ce que chacun retient. Un secret qui commence dans
     * une part déjà retenue et finit plus loin, une clé privée écrite juste après un jeton par exemple, la prolonge
     * jusqu'à sa fin.
     */
    private static String maskRaw(String text) {
        Reader reader = new Reader(text);
        StringBuilder out = null;
        int last = 0;
        for (int from = 0; last < text.length() && reader.next(from); from = reader.start + 1) {
            int end = reader.withheldTo();
            if (end <= last) {
                continue; // tout entier dans une part déjà retenue
            }
            if (reader.start >= last) {
                if (out == null) {
                    out = new StringBuilder(text.length());
                }
                out.append(text, last, reader.start).append(WITHHELD);
            }
            last = end;
        }
        return out == null ? text : out.append(text, last, text.length()).toString();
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
        return c == '-' || wordChar(c);
    }

    /**
     * Une lettre, un chiffre ou un trait bas, en ASCII : écrit ainsi pour que Java et le moteur compilé lisent les mêmes
     * bornes, quel que soit le caractère voisin (R159 de #565, M1).
     */
    private static boolean wordChar(char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
    }
}
