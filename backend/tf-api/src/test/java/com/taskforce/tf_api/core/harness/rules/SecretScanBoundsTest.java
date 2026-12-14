package com.taskforce.tf_api.core.harness.rules;

import java.util.Random;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Les bornes d'un secret, lues en Java depuis R159 de #573, disent ce que disaient celles du motif : sur des textes tirés au
 * hasard, {@link SecretScan} trouve et retient exactement ce que trouvait {@link Before}, l'implémentation d'avant, gardée ici
 * comme témoin. Les cas écrits à la main sont dans contracts/rules/layer-cases.json, que le runner rejoue aussi.
 */
@DisplayName("SecretScan : les bornes lues en Java valent celles du motif")
class SecretScanBoundsTest {

    /** Assez de textes pour couvrir les rencontres entre formats, bornes, échappements et caractères voisins. */
    private static final int TEXTS = 60_000;

    @Test
    @DisplayName("même verdict et même texte retenu que l'ancien motif, sur des textes tirés au hasard")
    void sameAsThePatternBounds() {
        RandomTexts texts = new RandomTexts(573);
        int carrying = 0;
        for (int i = 0; i < TEXTS; i++) {
            String text = texts.next();
            boolean expected = Before.in(text);
            carrying += expected ? 1 : 0;
            assertThat(SecretScan.in(text)).as("in(« %s »)", text).isEqualTo(expected);
            assertThat(SecretScan.mask(text)).as("mask(« %s »)", text).isEqualTo(Before.mask(text));
        }
        // Le tirage couvre les deux réponses : sinon la comparaison ne dirait rien.
        assertThat(carrying).isBetween(TEXTS / 5, TEXTS * 4 / 5);
    }

    /** Des morceaux de jetons, entiers ou coupés, collés ou non à leurs voisins, échappés ou non. */
    private static final class RandomTexts {

        private static final String[] STARTS = {
            "tfa_", "tfd_", "tfp_", "tfr_", "tfx_", "whsec_", "ghp_", "gho_", "ghu_", "github_pat_", "glpat-", "xoxb-", "xoxp-",
            "sk-", "sk-ant-", "sk_live_", "rk_live_", "sk_test_", "gsk_", "AKIA", "AIza", "npm_", "hf_", "lin_api_", "secret_",
            "ntn_", "eyJ", "-----BEGIN ", "-----BEGIN RSA PRIVATE KEY-----", "-----END RSA PRIVATE KEY-----", "PRIVATE KEY-----",
            "-----", "" };
        private static final String[] NEIGHBOURS = {
            "", "", " ", "\n", "\t", "a", "Z", "7", "_", "-", ".", ".eyJ", "/", "\"", "'", "=", ":", "é", "😀", "%2F", "%2f", "%5F",
            "%41", "%0A", "%25", "%2541", "%", "\\n", "\\u0041", "\\u002d", "\\\"", "\\\\", "\\" };
        private static final int[] LENGTHS = { 0, 3, 9, 10, 15, 16, 17, 20, 34, 35, 36, 37, 40, 41, 50 };
        private static final String ALNUM = "abcXYZ0189klmNOP";
        private static final String WORD = ALNUM + "_-";
        private static final String UPPER = "ABCDEFGH01234567";

        private final Random random;

        RandomTexts(long seed) {
            random = new Random(seed);
        }

        String next() {
            StringBuilder out = new StringBuilder();
            int pieces = 1 + random.nextInt(4);
            for (int i = 0; i < pieces; i++) {
                out.append(pick(NEIGHBOURS)).append(pick(STARTS));
                String alphabet = switch (random.nextInt(3)) {
                    case 0 -> UPPER;
                    case 1 -> WORD;
                    default -> ALNUM;
                };
                for (int n = LENGTHS[random.nextInt(LENGTHS.length)]; n > 0; n--) {
                    out.append(alphabet.charAt(random.nextInt(alphabet.length())));
                }
                out.append(pick(NEIGHBOURS));
            }
            return out.toString();
        }

        private String pick(String[] from) {
            return from[random.nextInt(from.length)];
        }
    }

    /** {@link SecretScan} tel qu'il était : les bornes dans le motif, la recherche laissée à {@code find}. */
    private static final class Before {

        private static final String BEFORE = "(?<![A-Za-z0-9_])";
        private static final String AFTER = "(?![A-Za-z0-9_])";
        private static final Pattern SECRET = Pattern.compile(String.join("|",
            BEFORE + "tf[adpr]_[A-Za-z0-9_-]{40,}",
            BEFORE + "whsec_[A-Za-z0-9_-]{30,}",
            BEFORE + "gh[pousr]_[A-Za-z0-9]{36,}",
            BEFORE + "github_pat_[A-Za-z0-9_]{50,}",
            BEFORE + "glpat-[A-Za-z0-9_-]{20,}",
            BEFORE + "xox[abposr]-[A-Za-z0-9-]{10,}",
            BEFORE + "sk-[A-Za-z0-9_-]{32,}",
            BEFORE + "gsk_[A-Za-z0-9]{40,}",
            BEFORE + "(?:sk|rk)_live_[A-Za-z0-9]{20,}",
            BEFORE + "AKIA[0-9A-Z]{16}" + AFTER,
            BEFORE + "AIza[0-9A-Za-z_-]{35}",
            BEFORE + "npm_[A-Za-z0-9]{36}",
            BEFORE + "hf_[A-Za-z0-9]{34,}",
            BEFORE + "lin_api_[A-Za-z0-9]{40}",
            BEFORE + "(?:secret|ntn)_[A-Za-z0-9]{40,}",
            "-----BEGIN [A-Z ]*PRIVATE KEY-----",
            BEFORE + "eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}"));

        static boolean in(String text) {
            if (readable(text)) {
                return true;
            }
            String unescaped = SecretScan.jsonUnescaped(text);
            return !unescaped.equals(text) && readable(unescaped);
        }

        private static boolean readable(String text) {
            if (SECRET.matcher(text).find()) {
                return true;
            }
            String once = SecretScan.decoded(text);
            if (once.equals(text)) {
                return false;
            }
            if (SECRET.matcher(once).find()) {
                return true;
            }
            String twice = SecretScan.decoded(once);
            return !twice.equals(once) && SECRET.matcher(twice).find();
        }

        static String mask(String text) {
            String raw = maskRaw(text);
            return raw.indexOf('%') < 0 && raw.indexOf('\\') < 0 ? raw : maskEscaped(raw);
        }

        private static String maskRaw(String text) {
            Matcher matcher = SECRET.matcher(text);
            StringBuilder out = null;
            int last = 0;
            while (matcher.find()) {
                int start = matcher.start();
                if (start < last) {
                    continue;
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
                out.append(text, last, start).append(SecretScan.WITHHELD);
                last = end;
            }
            return out == null ? text : out.append(text, last, text.length()).toString();
        }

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
                out.append((word.indexOf('%') >= 0 || word.indexOf('\\') >= 0) && in(word) ? SecretScan.WITHHELD : word);
            }
            return out.toString();
        }

        private static boolean tokenChar(char c) {
            return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
        }
    }
}
