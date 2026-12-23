package com.taskforce.tf_api.core.harness.rules;

/**
 * Un hôte qui n'est pas sur l'internet public (ADR-032) : la machine elle-même, un réseau privé, un lien local, un nom sans
 * domaine. Une page lue là n'est pas « le web » : c'est le réseau de l'entreprise, et le socle n'en fait pas une lecture.
 * L'hôte est lu tel que l'URL standard (WHATWG) le donne : en minuscules, une IPv4 en quatre nombres, une IPv6 entre
 * crochets. Un nom public qui pointe vers le réseau local ne se voit pas ici, faute de le résoudre : c'est une limite.
 * Code déterministe, compilé en JavaScript avec le moteur : le runner et le serveur voient les mêmes hôtes. Le serveur s'en
 * sert aussi pour refuser une adresse locale dans les sources de l'espace.
 */
public final class LocalHost {

    private LocalHost() {
    }

    /**
     * Un hôte tel qu'on le compare : en minuscules ASCII, sans ses points finaux. {@code pastebin.com.} est le même site que
     * {@code pastebin.com} : le point final ne change pas ce que le nom désigne (R159 de #570, M2).
     */
    public static String bare(String host) {
        String h = lower(host);
        while (h.endsWith(".")) {
            h = h.substring(0, h.length() - 1);
        }
        return h;
    }

    /** Vrai pour un hôte local, ou qu'on ne sait pas lire : dans le doute, ce n'est pas l'internet public. */
    public static boolean is(String host) {
        String h = bare(host);
        if (h.isEmpty()) {
            return true;
        }
        if (h.startsWith("[")) {
            return !h.endsWith("]") || ipv6Local(h.substring(1, h.length() - 1));
        }
        int[] v4 = ipv4(h);
        if (v4 != null) {
            return ipv4Local(v4[0], v4[1]);
        }
        if (h.indexOf('.') < 0) {
            return true;
        }
        return h.equals("localhost") || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")
            || h.endsWith(".home.arpa") || h.endsWith(".lan") || h.endsWith(".intranet") || h.endsWith(".corp")
            || reserved(h);
    }

    /**
     * Des noms qui ne sont jamais publics (R159 de #570, F1) : {@code localhost.localdomain} et un réseau domestique
     * ({@code .localdomain}, {@code .home}), les domaines réservés aux essais et aux exemples ({@code .test},
     * {@code .example}, {@code .invalid}), le nom d'un service dans une grappe Kubernetes ({@code .svc}).
     */
    private static boolean reserved(String h) {
        return h.endsWith(".localdomain") || h.endsWith(".home") || h.endsWith(".test") || h.endsWith(".example")
            || h.endsWith(".invalid") || h.endsWith(".svc");
    }

    /** Les quatre nombres d'une IPv4 écrite en décimal, ou null. */
    private static int[] ipv4(String h) {
        String[] parts = h.split("\\.", -1);
        if (parts.length != 4) {
            return null;
        }
        int[] out = new int[4];
        for (int i = 0; i < 4; i++) {
            String p = parts[i];
            if (p.isEmpty() || p.length() > 3) {
                return null;
            }
            int n = 0;
            for (int j = 0; j < p.length(); j++) {
                char c = p.charAt(j);
                if (c < '0' || c > '9') {
                    return null;
                }
                n = n * 10 + (c - '0');
            }
            if (n > 255) {
                return null;
            }
            out[i] = n;
        }
        return out;
    }

    /**
     * Les plages qui ne sont pas l'internet public : 0/8, 10/8, 100.64/10 (le réseau partagé, Tailscale compris), 127/8,
     * 169.254/16 (le lien local, et l'adresse des métadonnées d'un nuage), 172.16/12, 192.168/16, 198.18/15, et à partir de
     * 224 (multidiffusion, réservé).
     */
    private static boolean ipv4Local(int a, int b) {
        return a == 0 || a == 10 || a == 127 || a >= 224
            || (a == 100 && b >= 64 && b <= 127)
            || (a == 169 && b == 254)
            || (a == 172 && b >= 16 && b <= 31)
            || (a == 192 && b == 168)
            || (a == 198 && (b == 18 || b == 19));
    }

    /**
     * Une IPv6 locale : non précisée ({@code ::}), de bouclage ({@code ::1}), unique locale ({@code fc00::/7}), de lien ou
     * de site local ({@code fe80::/10}, {@code fec0::/10}), de multidiffusion ({@code ff00::/8}), ou une IPv4 locale
     * écrite en IPv6 : en fin d'adresse ({@code ::ffff:0:0/96} compris), par NAT64 ({@code 64:ff9b::/96} ; le reste de
     * {@code 64:ff9b::/32}, d'usage local, l'est toujours) ou par 6to4 ({@code 2002::/16}), comme
     * {@code 64:ff9b::a9fe:a9fe} vers 169.254.169.254 (R159 de #570, F1). Une adresse qu'on ne sait pas lire compte comme
     * locale.
     */
    private static boolean ipv6Local(String address) {
        int[] g = groups(address);
        if (g == null) {
            return true;
        }
        if (g[0] == 0x64 && g[1] == 0xff9b) {
            boolean wellKnown = g[2] == 0 && g[3] == 0 && g[4] == 0 && g[5] == 0;
            return !wellKnown || ipv4Local(g[6] >> 8, g[6] & 0xff);
        }
        if (g[0] == 0x2002) {
            return ipv4Local(g[1] >> 8, g[1] & 0xff);
        }
        if (g[0] == 0 && g[1] == 0 && g[2] == 0 && g[3] == 0 && g[4] == 0xffff && g[5] == 0) {
            return ipv4Local(g[6] >> 8, g[6] & 0xff);
        }
        boolean zeros = true;
        for (int i = 0; i < 5; i++) {
            zeros &= g[i] == 0;
        }
        if (zeros && (g[5] == 0xffff || g[5] == 0)) {
            if (g[5] == 0 && g[6] == 0 && (g[7] == 0 || g[7] == 1)) {
                return true;
            }
            return ipv4Local(g[6] >> 8, g[6] & 0xff);
        }
        return (g[0] & 0xfe00) == 0xfc00 || (g[0] & 0xffc0) == 0xfe80 || (g[0] & 0xffc0) == 0xfec0
            || (g[0] & 0xff00) == 0xff00;
    }

    /** Les huit groupes d'une IPv6 en hexadécimal, {@code ::} déplié ; null pour ce qui ne s'y lit pas. */
    private static int[] groups(String address) {
        String a = address;
        int zone = a.indexOf('%');
        if (zone >= 0) {
            a = a.substring(0, zone);
        }
        int gap = a.indexOf("::");
        if (gap >= 0 && a.indexOf("::", gap + 1) >= 0) {
            return null;
        }
        String[] head = gap >= 0 ? split(a.substring(0, gap)) : split(a);
        String[] tail = gap >= 0 ? split(a.substring(gap + 2)) : new String[0];
        if (head == null || tail == null || head.length + tail.length > 8 || (gap < 0 && head.length != 8)) {
            return null;
        }
        int[] out = new int[8];
        for (int i = 0; i < head.length; i++) {
            out[i] = hex(head[i]);
        }
        for (int i = 0; i < tail.length; i++) {
            out[8 - tail.length + i] = hex(tail[i]);
        }
        for (int value : out) {
            if (value < 0) {
                return null;
            }
        }
        return out;
    }

    private static String[] split(String part) {
        if (part.isEmpty()) {
            return new String[0];
        }
        String[] out = part.split(":", -1);
        for (String group : out) {
            if (group.isEmpty()) {
                return null;
            }
        }
        return out;
    }

    private static int hex(String group) {
        if (group.length() > 4) {
            return -1;
        }
        int n = 0;
        for (int i = 0; i < group.length(); i++) {
            int d = Character.digit(group.charAt(i), 16);
            if (d < 0) {
                return -1;
            }
            n = n * 16 + d;
        }
        return n;
    }

    /** En minuscules ASCII, sans dépendre de la langue de la machine. */
    static String lower(String text) {
        StringBuilder out = new StringBuilder(text.length());
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            out.append(c >= 'A' && c <= 'Z' ? (char) (c + 32) : c);
        }
        return out.toString();
    }
}
