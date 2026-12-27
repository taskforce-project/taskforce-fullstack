package com.taskforce.tf_api.core.service.delivery;

import java.net.IDN;
import java.net.URI;
import java.net.URISyntaxException;
import java.text.Normalizer;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.harness.rules.LocalHost;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.TextOrigin;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.WorkspaceSource;
import com.taskforce.tf_api.core.repository.WorkspaceSourceRepository;

import lombok.RequiredArgsConstructor;

/**
 * Les sources fournies d'une mission (ADR-032) : les adresses du web que donne la tâche (son titre, sa description, les
 * commentaires d'une reprise), puis les sources de l'espace. Le runner les reçoit avec la mission : une page dont l'adresse
 * en est une est « fournie », et le socle ne la demande pas, même après une lecture du web. Le dossier les garde dans
 * {@code mission.started}, d'où le vérificateur recalcule chaque page « fournie ».
 *
 * <p>Une adresse de la tâche ne vaut que lue à l'identique : la tâche a pu être écrite au-dehors (une issue importée), et une
 * adresse qui couvrirait ce qui est sous elle laisserait de la place pour des données. Le runner et le vérificateur comparent
 * les adresses avec l'URL standard (WHATWG) ; le serveur ne fait que les trouver dans le texte, et écarter ce qui n'est pas
 * une adresse du web public.</p>
 */
@Component
@RequiredArgsConstructor
public class MissionSources {

    /** Une adresse écrite dans la tâche. */
    public static final String TASK = "task";
    /** Une source de l'espace. */
    public static final String WORKSPACE = "workspace";
    /** Ce qu'une mission emporte d'adresses de sa tâche, au plus. */
    static final int MAX_TASK = 20;
    /** Ce qu'un espace garde de sources, au plus. */
    public static final int MAX_WORKSPACE = 100;
    /** La longueur d'une adresse, au plus : celle de sa colonne. */
    public static final int MAX_URL = 2048;

    /** Une adresse du web dans un texte : jusqu'à un blanc, un guillemet, un chevron ou un crochet. */
    private static final Pattern ADDRESS = Pattern.compile("https?://[^\\s<>\"'`\\\\^{}|\\[\\]]+", Pattern.CASE_INSENSITIVE);
    /** Ce qui ferme une phrase après une adresse, et n'en fait pas partie. */
    private static final String TRAILING = ".,;:!?*_~";
    /** Un dernier nombre que l'URL standard lit comme une IPv4 : en décimal, ou en hexadécimal. */
    private static final Pattern NUMERIC = Pattern.compile("^(0x[0-9a-f]*|[0-9]+)$");
    /** Un nombre d'une IPv4 écrite en entier : sans zéro devant, d'au plus 255. */
    private static final Pattern BYTE = Pattern.compile("^(0|25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9][0-9]?)$");
    /** Un segment de chemin « . » ou « .. », écrit aussi en {@code %2e} : l'URL standard le résout. */
    private static final Pattern DOT_SEGMENT = Pattern.compile("^(\\.|%2[eE]){1,2}$");
    /**
     * Ceux des caractères lus de deux façons qui ne se voient pas : les deux liants, les bouche-trous du hangeul, deux voyelles
     * khmères, et le trait d'union conditionnel mongol, qui ne se montre qu'en fin de ligne : l'IDN de Java l'ôte, le
     * navigateur le garde (R159 de #595).
     */
    private static final String INVISIBLE = "\u200c\u200d\u115f\u1160\u17b4\u17b5\u3164\uffa0\u1806";
    /** Le début d'une adresse : son schéma, puis ce qui nomme le site, jusqu'au chemin. */
    private static final Pattern AUTHORITY = Pattern.compile("^([a-zA-Z][a-zA-Z0-9+.-]*://)([^/?#]*)(.*)$", Pattern.DOTALL);
    /**
     * Les caractères qu'un navigateur et l'IDN de Java, qui lit les noms avec Unicode 3.2, ne lisent pas de la même façon :
     * « ß » reste « ß » ou devient « ss », « Ӏ » devient « ӏ » ou reste « Ӏ », un caractère qui ne se voit pas tombe ou
     * reste. Un tel nom désigne deux sites. La liste est celle que donne la comparaison des deux lectures, caractère par
     * caractère, sur tout Unicode (R161 de #570, second tour, N4), chacun lu seul puis au milieu d'une étiquette (R159 de #595).
     */
    private static final Pattern TWO_READINGS = Pattern.compile("[\u00df\u03c2\u04c0\u10a0-\u10c5\u2132\u2183" + INVISIBLE
        + "\\x{2F868}\\x{2F874}\\x{2F91F}\\x{2F95F}\\x{2F9BF}]");
    /**
     * Ce que fait la personne d'un nom que TaskForce ne lit pas comme un navigateur : l'écrire sous la forme ASCII que le
     * navigateur lit, celle qui a {@code xn--}, que l'app donne sous le refus ({@link #READ_OTHERWISE}). La barre d'adresse
     * ne la donne pas à coup sûr : elle montre souvent le nom lisible (R161 de #595, M2, après N1 de #570).
     */
    static final String IN_ASCII = "write its name in ASCII, as browsers read it (the form with xn--).";
    private static final String WRITE_IN_ASCII = "W" + IN_ASCII.substring(1);
    /** Le code du refus d'un nom que TaskForce ne lit pas comme un navigateur ({@link #readOtherwise}). */
    public static final String READ_OTHERWISE = "SITE_NAME_READ_OTHERWISE";
    static final String NOT_A_SITE_NAME = "This site's name isn't one the web can use: check how it is written.";
    static final String NOT_WEB = "This isn't a web address: give one that starts with https://.";
    static final String UNREADABLE = "This address can't be read as it is written: check it, or copy it from your browser's address bar.";
    /** Le début d'une adresse du web, en majuscules ou non. */
    private static final Pattern WEB = Pattern.compile("^https?://", Pattern.CASE_INSENSITIVE);
    /** Ce qu'une adresse du web ne tient pas tel quel, hors des espaces et des caractères qui ne se voient pas. */
    private static final String UNSAFE = "\"<>\\^`{|}";
    /** Ce qui se lit d'une adresse avant le caractère qu'elle ne tient pas, au plus. */
    private static final int BEFORE = 60;

    private final WorkspaceSourceRepository workspaceSources;

    /**
     * Une source telle qu'elle part avec la mission.
     *
     * @param url  l'adresse, telle qu'elle a été écrite ou donnée
     * @param from {@link #TASK} ou {@link #WORKSPACE}
     * @param by   pour une source de l'espace, qui l'a donnée ; null sinon, ou quand cette personne n'existe plus
     * @param at   pour une source de l'espace, quand ; null sinon
     */
    public record Source(String url, String from, User by, LocalDateTime at) {
    }

    /**
     * Les sources d'une mission : les adresses de sa tâche, puis celles de son espace. Une issue importée d'un outil de
     * l'entreprise a été écrite par n'importe qui dans cet outil, un contenu du dehors (R158), comme une issue dont un agent
     * a écrit le texte par TaskForce : ni son titre ni sa description ne donnent de source, et le runner part avec le
     * contenu de dehors en main (R159 de #570, B2). Un texte qu'un modèle a rédigé depuis des titres marqués n'en donne pas
     * non plus : aucune personne n'a fourni ses adresses (V142). Les commentaires d'une reprise, écrits dans TaskForce par
     * la personne qui reprend, en donnent toujours.
     */
    @Transactional(readOnly = true)
    public List<Source> of(Issue issue, Long workspaceId, List<String> comments) {
        List<String> texts = new ArrayList<>();
        if (issue.textOrigin() == TextOrigin.PEOPLE) {
            texts.add(issue.getTitle());
            texts.add(issue.getDescription());
        }
        if (comments != null) texts.addAll(comments);
        List<Source> sources = new ArrayList<>();
        for (String url : addresses(texts)) {
            sources.add(new Source(url, TASK, null, null));
        }
        for (WorkspaceSource source : workspaceSources.findByWorkspaceIdOrderByAddedAtAscIdAsc(workspaceId)) {
            if (sources.size() >= MAX_TASK + MAX_WORKSPACE) break;
            sources.add(new Source(source.getUrl(), WORKSPACE, source.getAddedBy(), source.getAddedAt()));
        }
        return sources;
    }

    /** Les adresses du web public écrites dans ces textes, chacune une fois, {@link #MAX_TASK} au plus. */
    static List<String> addresses(List<String> texts) {
        Set<String> found = new LinkedHashSet<>();
        for (String text : texts) {
            if (text == null || text.isBlank()) continue;
            Matcher m = ADDRESS.matcher(text);
            while (m.find() && found.size() < MAX_TASK) {
                String url = trimmed(m.group());
                if (refusal(url) == null) found.add(url);
            }
        }
        return List.copyOf(found);
    }

    /** L'adresse sans ce qui ferme la phrase autour d'elle : un point final, une parenthèse ouverte avant elle. */
    private static String trimmed(String url) {
        String u = url;
        while (!u.isEmpty()) {
            char c = u.charAt(u.length() - 1);
            if (TRAILING.indexOf(c) >= 0 || (c == ')' && count(u, '(') < count(u, ')'))) {
                u = u.substring(0, u.length() - 1);
            } else {
                break;
            }
        }
        return u;
    }

    private static int count(String text, char c) {
        int n = 0;
        for (int i = 0; i < text.length(); i++) {
            if (text.charAt(i) == c) n++;
        }
        return n;
    }

    /**
     * Pourquoi cette adresse ne peut pas être une source, en mots pour la personne qui la donne, ou null si elle le peut :
     * une adresse {@code http(s)} du web public, sans nom ni mot de passe, d'au plus {@link #MAX_URL} caractères. Un hôte
     * écrit en nombres ne passe qu'en IPv4 de quatre nombres : l'URL standard lit {@code 0x7f.1} comme 127.0.0.1.
     */
    public static String refusal(String url) {
        if (url == null || url.isBlank()) {
            return "Give the address of a web page.";
        }
        if (url.length() > MAX_URL) {
            return "A source is 2,048 characters at most.";
        }
        if (!WEB.matcher(url).lookingAt()) {
            return NOT_WEB;
        }
        // Une espace, un guillemet ou une accolade : l'adresse les tient en %XX, et la personne lit lequel, et où (N2).
        String unsafe = unsafeCharacter(url);
        if (unsafe != null) {
            return unsafe;
        }
        // Un port s'écrit jusqu'à 65535 : au-delà, l'URL standard ne lit pas l'adresse, et la source ne servirait à rien (N6).
        Matcher site = AUTHORITY.matcher(url);
        boolean parts = site.matches();
        String port = parts ? portIn(site.group(2)) : null;
        if (port != null && !portHolds(port)) {
            return portTooHigh(port);
        }
        // Un nom de site hors ASCII (« bücher.de ») se lit sous sa forme ASCII (« xn--bcher-kva.de ») : l'URL standard
        // n'en donne pas l'hôte autrement (R161 de #570, F3).
        String ascii = asciiHost(url);
        if (ascii == null) {
            String host = parts ? hostIn(site.group(2)) : "";
            String twice = twoReadings(host);
            if (twice != null) return twice;
            String newer = newerCharacter(host);
            return newer != null ? newer : NOT_A_SITE_NAME;
        }
        URI uri;
        try {
            uri = new URI(ascii);
        } catch (URISyntaxException e) {
            return UNREADABLE;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !scheme.equals("http")) {
            return NOT_WEB;
        }
        if (uri.getHost() == null || uri.getHost().isEmpty()) {
            return NOT_A_SITE_NAME;
        }
        if (uri.getRawUserInfo() != null) {
            return "A source can't carry a user name or a password.";
        }
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        // Une étiquette xn-- qui ne se décode pas en un nom que le web lit (xn--a) : le navigateur et le runner refusent ce nom,
        // l'espace le gardait, et la liste le montrait décodé, un caractère de contrôle en tête (R159 de #595).
        String unreadable = unreadableLabel(host);
        if (unreadable != null) {
            return "This site's name has \u201c" + unreadable + "\u201d, which doesn't decode to a name the web can use: check how it "
                + "is written.";
        }
        String bare = host.endsWith(".") ? host.substring(0, host.length() - 1) : host;
        String last = bare.substring(bare.lastIndexOf('.') + 1);
        if (NUMERIC.matcher(last).matches() && !ipv4(bare)) {
            return "Write the site's name, or its IP address as four numbers.";
        }
        if (LocalHost.is(host)) {
            return "This address isn't on the public web (it is on a local or private network): it can't be a source.";
        }
        return null;
    }

    /**
     * Une source de l'espace telle que l'espace la garde, et telle que l'écran et le dossier la montrent : le schéma et
     * l'hôte en minuscules, sans le port par défaut ni l'ancre, un caractère hors ASCII écrit en {@code %XX}. Son chemin
     * reste tel qu'il a été donné : sa fin dit si la source couvre ce qui est sous elle (« / »), et le runner comme le
     * vérificateur en jugent sur ce texte (R159 de #570, M1). Null quand le chemin a un segment « . » ou « .. » : l'URL
     * standard le résout, et le texte ne dirait plus ce que la source couvre. Pour une adresse que {@link #refusal} admet.
     */
    public static String normalized(String url) {
        return normalized(url, false);
    }

    /**
     * Ce qui fait de deux sources une seule adresse : leur forme gardée, le chemin vide d'un site devenant « / ».
     * {@code https://x.com} et {@code https://x.com/} sont la même adresse, l'une sans ce qui est sous elle : l'espace n'en
     * garde qu'une (R159 de #570, F7). Une adresse que {@link #normalized} ne garde pas se compare telle quelle.
     */
    public static String sameAddress(String url) {
        String address = refusal(url) == null ? normalized(url, true) : null;
        return address == null ? url : address;
    }

    private static String normalized(String url, boolean siteAsSlash) {
        URI uri = URI.create(asciiHost(url.strip()));
        String path = uri.getRawPath() == null ? "" : uri.getRawPath();
        for (String segment : path.split("/", -1)) {
            if (DOT_SEGMENT.matcher(segment).matches()) return null;
        }
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        int port = uri.getPort();
        StringBuilder address = new StringBuilder(scheme).append("://").append(uri.getHost().toLowerCase(Locale.ROOT));
        if (port != -1 && port != ("https".equals(scheme) ? 443 : 80)) address.append(':').append(port);
        address.append(path.isEmpty() && siteAsSlash ? "/" : path);
        if (uri.getRawQuery() != null) address.append('?').append(uri.getRawQuery());
        return URI.create(address.toString()).toASCIIString();
    }

    /**
     * L'adresse, son nom de site écrit sous sa forme ASCII quand il ne l'est pas (`IDN`) : c'est elle que l'espace garde
     * et montre, et elle se compare telle quelle à l'adresse d'une page, que le runner et le vérificateur lisent avec l'URL
     * standard. Null quand le nom ne s'écrit pas ainsi, ou se lit comme deux sites. Une adresse ASCII reste telle quelle.
     */
    private static String asciiHost(String url) {
        Matcher m = AUTHORITY.matcher(url);
        if (!m.matches() || m.group(2).chars().allMatch(c -> c < 0x80)) return url;
        String authority = m.group(2);
        String host = hostIn(authority);
        if (host.isEmpty() || TWO_READINGS.matcher(host).find()) return null;
        int at = authority.lastIndexOf('@');
        String user = authority.substring(0, at + 1);
        String port = authority.substring(at + 1 + host.length());
        try {
            return m.group(1) + user + IDN.toASCII(host, IDN.USE_STD3_ASCII_RULES) + port + m.group(3);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** Le port écrit dans ce qui nomme le site, en chiffres ; null quand il n'y en a pas. */
    private static String portIn(String authority) {
        String site = authority.substring(authority.lastIndexOf('@') + 1);
        int colon = site.lastIndexOf(':');
        String digits = colon < 0 ? "" : site.substring(colon + 1);
        return !digits.isEmpty() && digits.chars().allMatch(c -> c >= '0' && c <= '9') ? digits : null;
    }

    /** Un port que l'URL standard lit : au plus 65535, des zéros devant ou non. */
    private static boolean portHolds(String digits) {
        String value = digits.replaceFirst("^0+(?=.)", "");
        return value.length() <= 5 && Integer.parseInt(value) <= 65535;
    }

    /** Le refus d'un port trop grand, le port écrit tel quel, ses 20 premiers chiffres au plus (R161 de #570, second tour, N6). */
    static String portTooHigh(String digits) {
        String shown = digits.length() > 20 ? digits.substring(0, 20) + "\u2026" : digits;
        return "A port is a number up to 65535, and this address has " + shown
            + ": check it, or copy the address from your browser's address bar.";
    }

    /** Le nom du site dans ce qui le donne : sans le nom d'utilisateur qui le précède, ni le port qui le suit. */
    private static String hostIn(String authority) {
        String site = authority.substring(authority.lastIndexOf('@') + 1);
        int colon = site.lastIndexOf(':');
        boolean port = colon >= 0 && site.substring(colon + 1).chars().allMatch(c -> c >= '0' && c <= '9');
        return port ? site.substring(0, colon) : site;
    }

    /**
     * Pourquoi ce nom se lit comme deux sites, en mots qu'on suit : la lettre et ce qu'en fait chaque lecture ; pour un
     * caractère qui ne se voit pas, qu'il y en a un, et où ; puis ce qu'il faut faire (R161 de #570, second tour, N1), qui
     * marche à coup sûr : « ss » ou « σ », que tous lisent de même, pour ce site-là ; sinon le nom en ASCII tel que le
     * navigateur le lit (R161 de #595, M2). Null quand le nom n'a aucun de ces caractères.
     */
    static String twoReadings(String host) {
        Matcher m = TWO_READINGS.matcher(host);
        if (!m.find()) return null;
        int letter = host.codePointAt(m.start());
        String shown = Character.toString(letter);
        String readings;
        String instead = WRITE_IN_ASCII;
        if (letter >= 0x2F800) {
            readings = "This site's name has \u201c" + shown + "\u201d: programs don't all read it the same way, and each reading is a "
                + "different site.";
        } else if (INVISIBLE.indexOf(letter) < 0) {
            String as = letter == '\u00df' ? "ss" : letter == '\u03c2' ? "\u03c3" : Character.toString(Character.toLowerCase(letter));
            readings = "This site's name has \u201c" + shown + "\u201d: some programs read it as \u201c" + as
                + "\u201d, others keep it, and each reading is a different site.";
            // « ss » et « σ » se lisent de même partout. La minuscule d'une autre lettre est venue dans Unicode après l'IDN de
            // Java : seule la forme ASCII reste.
            if (letter == '\u00df' || letter == '\u03c2') {
                instead = "For the site with \u201c" + as + "\u201d, write \u201c" + as + "\u201d; for the site with \u201c" + shown
                    + "\u201d, " + IN_ASCII;
            }
        } else {
            String before = host.substring(0, m.start());
            String after = host.substring(m.end());
            String where = before.isEmpty() ? "at the start of the name, before \u201c" + after + "\u201d"
                : after.isEmpty() ? "at the end of the name, after \u201c" + before + "\u201d"
                : "between \u201c" + before + "\u201d and \u201c" + after + "\u201d";
            readings = "This site's name has an invisible character " + where
                + ": some programs drop it, others keep it, and each reading is a different site.";
            instead = "Remove it, unless the site's name has it: then " + IN_ASCII;
        }
        return readings + " " + instead;
    }

    /**
     * Ce refus vient-il d'un nom que TaskForce ne lit pas comme un navigateur : lu de deux façons ({@link #twoReadings}), ou
     * avec un caractère venu dans Unicode après l'IDN de Java ({@link #newerCharacter}) ? L'app donne alors, sous le refus,
     * l'adresse telle que le navigateur la lit, en ASCII (R161 de #595, M2). Faux pour tout autre refus, et pour une adresse
     * admise.
     */
    public static boolean readOtherwise(String url) {
        String refused = url == null ? null : refusal(url);
        Matcher site = refused == null ? null : AUTHORITY.matcher(url);
        if (site == null || !site.matches()) return false;
        String host = hostIn(site.group(2));
        return refused.equals(twoReadings(host)) || refused.equals(newerCharacter(host));
    }

    /**
     * Le premier caractère du nom que l'IDN de Java ne connaît pas : il lit les noms avec Unicode 3.2, et ce caractère y est
     * venu après (« ӏ » en 5.0, un émoji). Null quand le nom n'en a aucun. Le navigateur le lit : la personne écrit le nom en
     * ASCII, tel qu'il le lit (R161 de #570, second tour, N4 ; R161 de #595, M2). {@code ALLOW_UNASSIGNED} ne sert qu'à le
     * reconnaître : la forme qu'il donne n'est pas toujours celle du navigateur (« ẞ » y reste « ẞ »), et le nom n'est jamais
     * converti ainsi.
     */
    static String newerCharacter(String host) {
        for (int i = 0; i < host.length(); ) {
            int c = host.codePointAt(i);
            i += Character.charCount(c);
            if (c < 0x80 || !Character.isDefined(c)) continue;
            String alone = Character.toString(c);
            try {
                IDN.toASCII(alone, IDN.USE_STD3_ASCII_RULES);
            } catch (IllegalArgumentException unknown) {
                try {
                    IDN.toASCII(alone, IDN.USE_STD3_ASCII_RULES | IDN.ALLOW_UNASSIGNED);
                } catch (IllegalArgumentException other) {
                    continue;
                }
                return "This site's name has \u201c" + alone + "\u201d (" + codeOf(c) + "), which came into Unicode after the version "
                    + "TaskForce reads site names with: TaskForce can't read the name as it is written. " + WRITE_IN_ASCII;
            }
        }
        return null;
    }

    /**
     * Le premier caractère qu'une adresse du web ne tient pas tel quel, en mots : lequel, après quoi, et ce qui s'écrit à sa
     * place, comme le navigateur et le runner l'écrivent (R161 de #570, second tour, N2). Une espace, un caractère qui ne se
     * voit pas, ou {@code " < > \ ^ ` { | }}. Null quand elle n'en a aucun. L'app dit la même chose avant tout envoi.
     */
    static String unsafeCharacter(String url) {
        for (int i = 0; i < url.length(); ) {
            int c = url.codePointAt(i);
            String name = c == ' ' ? "a space"
                : c == '"' ? "a double quote"
                : c == '\\' ? "a backslash"
                : UNSAFE.indexOf(c) >= 0 ? "\u201c" + (char) c + "\u201d"
                : Character.isISOControl(c) ? "an invisible character (" + codeOf(c) + ")"
                : c > 0x7f && Character.isSpaceChar(c) ? "a space (" + codeOf(c) + ")"
                : null;
            if (name != null) {
                String before = url.substring(0, i);
                if (before.length() > BEFORE) before = "\u2026" + before.substring(before.length() - BEFORE);
                return "This address has " + name + " after \u201c" + before + "\u201d, which a web address can't hold as it is: write "
                    + percentOf(c) + " in its place, or copy the address from your browser's address bar.";
            }
            i += Character.charCount(c);
        }
        return null;
    }

    /** Le code d'un caractère : {@code U+00A0}. */
    private static String codeOf(int c) {
        return String.format(Locale.ROOT, "U+%04X", c);
    }

    /** Un caractère tel qu'une adresse l'écrit : chacun de ses octets en UTF-8, en {@code %XX}. */
    private static String percentOf(int c) {
        StringBuilder out = new StringBuilder();
        for (byte b : Character.toString(c).getBytes(java.nio.charset.StandardCharsets.UTF_8)) {
            out.append('%').append(String.format(Locale.ROOT, "%02X", b & 0xff));
        }
        return out.toString();
    }

    /**
     * La première étiquette {@code xn--} de ce nom que le web ne lit pas ; null quand chacune se lit. Une étiquette se lit quand
     * elle se décode (RFC 3492) en un nom hors ASCII, qui se réencode à l'identique, en NFC, sans caractère de contrôle, de
     * format (hors les deux liants), privé, de substitution, d'espace, ni non-caractère (R159 de #595). L'IDN de Java ne décode
     * pas une étiquette ASCII : {@code xn--a}, qui se décode en U+0080, passait. Un caractère qu'Unicode n'avait pas encore
     * donné à Java ne compte pas ici : le navigateur peut le connaître. Le nom est en minuscules.
     */
    static String unreadableLabel(String host) {
        for (String label : host.split("\\.", -1)) {
            if (!label.startsWith("xn--")) continue;
            String encoded = label.substring(4);
            String decoded = punycodeDecode(encoded);
            if (decoded == null || decoded.chars().allMatch(c -> c < 0x80) || !encoded.equals(punycodeEncode(decoded))
                || !Normalizer.isNormalized(decoded, Normalizer.Form.NFC) || decoded.codePoints().anyMatch(MissionSources::unfit)) {
                return label;
            }
        }
        return null;
    }

    /** Un caractère qu'aucun nom de site ne tient : de contrôle, de format hors les deux liants, privé, de substitution, d'espace, ou un non-caractère. */
    private static boolean unfit(int c) {
        int type = Character.getType(c);
        boolean format = type == Character.FORMAT && c != 0x200C && c != 0x200D;
        boolean noncharacter = (c >= 0xFDD0 && c <= 0xFDEF) || (c & 0xFFFE) == 0xFFFE;
        return type == Character.CONTROL || format || type == Character.PRIVATE_USE || type == Character.SURROGATE
            || type == Character.SPACE_SEPARATOR || type == Character.LINE_SEPARATOR || type == Character.PARAGRAPH_SEPARATOR
            || noncharacter;
    }

    private static final int BASE = 36;
    private static final int T_MIN = 1;
    private static final int T_MAX = 26;
    private static final int SKEW = 38;
    private static final int DAMP = 700;
    private static final int INITIAL_BIAS = 72;
    private static final int INITIAL_N = 128;

    private static int adapt(int delta, int points, boolean first) {
        int d = first ? delta / DAMP : delta / 2;
        d += d / points;
        int k = 0;
        while (d > ((BASE - T_MIN) * T_MAX) / 2) {
            d /= BASE - T_MIN;
            k += BASE;
        }
        return k + (BASE - T_MIN + 1) * d / (d + SKEW);
    }

    private static int digitOf(char c) {
        if (c >= '0' && c <= '9') return c - '0' + 26;
        if (c >= 'a' && c <= 'z') return c - 'a';
        if (c >= 'A' && c <= 'Z') return c - 'A';
        return BASE;
    }

    private static char digitChar(int digit) {
        return (char) (digit < 26 ? 'a' + digit : '0' + digit - 26);
    }

    /** Une étiquette Punycode (RFC 3492), sans son {@code xn--}, en Unicode ; null quand elle ne se décode pas. */
    static String punycodeDecode(String input) {
        int basic = Math.max(input.lastIndexOf('-'), 0);
        List<Integer> output = new ArrayList<>();
        for (int j = 0; j < basic; j++) {
            char c = input.charAt(j);
            if (c >= 0x80) return null;
            output.add((int) c);
        }
        int n = INITIAL_N;
        int i = 0;
        int bias = INITIAL_BIAS;
        for (int at = basic > 0 ? basic + 1 : 0; at < input.length(); ) {
            int old = i;
            int w = 1;
            for (int k = BASE; ; k += BASE) {
                if (at >= input.length()) return null;
                int digit = digitOf(input.charAt(at++));
                if (digit >= BASE || digit > (Integer.MAX_VALUE - i) / w) return null;
                i += digit * w;
                int t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
                if (digit < t) break;
                if (w > Integer.MAX_VALUE / (BASE - t)) return null;
                w *= BASE - t;
            }
            int points = output.size() + 1;
            bias = adapt(i - old, points, old == 0);
            if (i / points > Integer.MAX_VALUE - n) return null;
            n += i / points;
            i %= points;
            if (n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF)) return null;
            output.add(i++, n);
        }
        StringBuilder decoded = new StringBuilder();
        output.forEach(decoded::appendCodePoint);
        return decoded.toString();
    }

    /** Un nom en Punycode (RFC 3492), sans {@code xn--}, ses chiffres en minuscules ; null quand il déborde. */
    static String punycodeEncode(String input) {
        int[] points = input.codePoints().toArray();
        StringBuilder out = new StringBuilder();
        for (int c : points) {
            if (c < 0x80) out.append((char) c);
        }
        int b = out.length();
        int h = b;
        if (b > 0) out.append('-');
        int n = INITIAL_N;
        int delta = 0;
        int bias = INITIAL_BIAS;
        while (h < points.length) {
            int m = Integer.MAX_VALUE;
            for (int c : points) {
                if (c >= n && c < m) m = c;
            }
            if ((long) (m - n) * (h + 1) > Integer.MAX_VALUE - delta) return null;
            delta += (m - n) * (h + 1);
            n = m;
            for (int c : points) {
                if (c < n) {
                    if (delta == Integer.MAX_VALUE) return null;
                    delta++;
                }
                if (c == n) {
                    int q = delta;
                    for (int k = BASE; ; k += BASE) {
                        int t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
                        if (q < t) break;
                        out.append(digitChar(t + (q - t) % (BASE - t)));
                        q = (q - t) / (BASE - t);
                    }
                    out.append(digitChar(q));
                    bias = adapt(delta, h + 1, h == b);
                    delta = 0;
                    h++;
                }
            }
            delta++;
            n++;
        }
        return out.toString();
    }

    /** Une IPv4 en quatre nombres décimaux, chacun écrit en entier. */
    private static boolean ipv4(String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        for (String part : parts) {
            if (!BYTE.matcher(part).matches()) return false;
        }
        return true;
    }
}
