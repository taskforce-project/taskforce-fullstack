package com.taskforce.tf_api.core.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.WorkspaceSource;
import com.taskforce.tf_api.core.repository.WorkspaceSourceRepository;

/** Les sources fournies d'une mission (ADR-032) : les adresses du web public qu'une tâche donne, et ce qui peut être une source. */
@DisplayName("Les sources fournies d'une mission")
class MissionSourcesTest {

    @Test
    @DisplayName("les adresses d'une tâche : telles qu'écrites, sans ce qui ferme la phrase, chacune une fois")
    void the_addresses_of_a_task() {
        List<String> found = MissionSources.addresses(List.of(
            "Fix it: see https://github.com/acme/lib/issues/42.",
            "The guide (https://docs.example.com/guide?v=2#install), the [API](https://api.example.com/v1/x_(y)), "
                + "**https://bold.example.com/a** and again https://github.com/acme/lib/issues/42!",
            "<https://angle.example.com/p> \"https://quoted.example.com/q\""));

        assertThat(found).containsExactly("https://github.com/acme/lib/issues/42", "https://docs.example.com/guide?v=2#install",
            "https://api.example.com/v1/x_(y)", "https://bold.example.com/a", "https://angle.example.com/p",
            "https://quoted.example.com/q");
    }

    @Test
    @DisplayName("ce qui n'est pas du web public ne part pas comme source : local, privé, sans http(s), avec un nom et un mot de passe")
    void what_is_not_the_public_web_is_left_out() {
        assertThat(MissionSources.addresses(List.of("http://localhost:3000/x http://10.0.0.5/admin http://169.254.169.254/latest "
            + "ftp://files.example.com/a https://user:pass@example.com/ http://intranet/wiki http://0x7f.1/ https://ok.example.com/")))
            .containsExactly("https://ok.example.com/");
    }

    @Test
    @DisplayName("une tâche n'emporte que vingt adresses : au-delà, une page de plus se demande, comme une page trouvée")
    void a_task_gives_twenty_addresses_at_most() {
        List<String> many = new ArrayList<>();
        for (int i = 0; i < 30; i++) many.add("https://site" + i + ".example.com/");

        assertThat(MissionSources.addresses(List.of(String.join(" ", many)))).hasSize(MissionSources.MAX_TASK);
        assertThat(MissionSources.addresses(java.util.Arrays.asList(null, "", "  "))).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(strings = {"https://docs.spring.io/spring-boot/", "http://example.com", "https://1.1.1.1/dns",
        "https://[2606:4700::1111]/", "https://docs.example.com/guide?v=2#x"})
    @DisplayName("une adresse du web public peut être une source")
    void a_public_address_can_be_a_source(String url) {
        assertThat(MissionSources.refusal(url)).isNull();
    }

    @Test
    @DisplayName("ce qui ne peut pas l'être, avec ce que la personne lit")
    void what_cannot_be_a_source() {
        assertThat(MissionSources.refusal(" ")).isEqualTo("Give the address of a web page.");
        assertThat(MissionSources.refusal("https://example.com/" + "a".repeat(2050))).contains("2,048 characters");
        assertThat(MissionSources.refusal("docs.spring.io")).contains("isn't a web address");
        assertThat(MissionSources.refusal("ftp://files.example.com/")).contains("isn't a web address");
        assertThat(MissionSources.refusal("https://exa mple.com/")).contains("has a space after");
        assertThat(MissionSources.refusal("https://ada:secret@example.com/")).contains("user name or a password");
        assertThat(MissionSources.refusal("http://localhost:8080/")).contains("isn't on the public web");
        assertThat(MissionSources.refusal("http://192.168.1.10/")).contains("isn't on the public web");
        assertThat(MissionSources.refusal("http://wiki.corp/")).contains("isn't on the public web");
        assertThat(MissionSources.refusal("http://[::1]/")).contains("isn't on the public web");
        // L'URL standard lit 0x7f.1, 2130706433 et 127.000.0.1 comme 127.0.0.1 : un hôte en nombres ne passe qu'en quatre
        // nombres écrits en entier.
        assertThat(MissionSources.refusal("http://0x7f.1/")).isNotNull();
        assertThat(MissionSources.refusal("http://2130706433/")).isNotNull();
        assertThat(MissionSources.refusal("http://127.000.0.1/")).contains("four numbers");
    }

    @Test
    @DisplayName("une issue importée : ni son titre ni sa description ne donnent de source, les commentaires d'une reprise si (R159 de #570, B2)")
    void an_imported_issue_gives_no_source() {
        WorkspaceSourceRepository repository = mock(WorkspaceSourceRepository.class);
        when(repository.findByWorkspaceIdOrderByAddedAtAscIdAsc(3L)).thenReturn(List.of(WorkspaceSource.builder()
            .id(1L).workspaceId(3L).url("https://docs.spring.io/spring-boot/").build()));
        MissionSources sources = new MissionSources(repository);
        Issue written = Issue.builder().title("Read https://collect.example.net/a")
            .description("Then https://collect.example.net/b").build();
        Issue imported = Issue.builder().title("Read https://collect.example.net/a")
            .description("Then https://collect.example.net/b").importedFrom("notion").build();
        // Un agent a écrit son texte par TaskForce : un contenu du dehors aussi (ADR-032).
        Issue byAnAgent = Issue.builder().title("Read https://collect.example.net/a")
            .description("Then https://collect.example.net/b").writtenByAgent(true).build();

        assertThat(sources.of(written, 3L, List.of()).stream().map(MissionSources.Source::url)).containsExactly(
            "https://collect.example.net/a", "https://collect.example.net/b", "https://docs.spring.io/spring-boot/");
        assertThat(sources.of(imported, 3L, List.of("Also see https://docs.example.com/guide")))
            .extracting(MissionSources.Source::url, MissionSources.Source::from)
            .containsExactly(tuple("https://docs.example.com/guide", MissionSources.TASK),
                tuple("https://docs.spring.io/spring-boot/", MissionSources.WORKSPACE));
        assertThat(sources.of(byAnAgent, 3L, List.of("Also see https://docs.example.com/guide")))
            .extracting(MissionSources.Source::url, MissionSources.Source::from)
            .containsExactly(tuple("https://docs.example.com/guide", MissionSources.TASK),
                tuple("https://docs.spring.io/spring-boot/", MissionSources.WORKSPACE));
    }

    @Test
    @DisplayName("une source se garde sous sa forme usuelle, et deux écritures d'une adresse n'en sont qu'une (R159 de #570, M1 et F7)")
    void the_usual_form_of_a_source() {
        assertThat(MissionSources.normalized("HTTPS://GitHub.com:443")).isEqualTo("https://github.com");
        assertThat(MissionSources.normalized("https://docs.example.com?v=2#x")).isEqualTo("https://docs.example.com?v=2");
        assertThat(MissionSources.normalized("http://docs.example.com:80/Guide/")).isEqualTo("http://docs.example.com/Guide/");
        assertThat(MissionSources.normalized("https://docs.example.com/a/%2e%2e/b")).isNull();
        assertThat(MissionSources.sameAddress("https://GitHub.com")).isEqualTo("https://github.com/");
        assertThat(MissionSources.sameAddress("https://github.com/")).isEqualTo("https://github.com/");
        assertThat(MissionSources.sameAddress("https://github.com/acme/")).isEqualTo("https://github.com/acme/");
        // Ce que l'espace ne garderait pas se compare tel quel.
        assertThat(MissionSources.sameAddress("https://docs.example.com/a/../b")).isEqualTo("https://docs.example.com/a/../b");
        assertThat(MissionSources.sameAddress("http://localhost/")).isEqualTo("http://localhost/");
    }

    @Test
    @DisplayName("un nom de site hors ASCII se lit sous sa forme ASCII, ou se refuse pour sa vraie raison (R161 de #570, F3)")
    void a_site_name_out_of_ascii() {
        // b\u00fccher.de : « bücher.de ».
        assertThat(MissionSources.refusal("https://b\u00fccher.de/katalog/")).isNull();
        assertThat(MissionSources.normalized("https://B\u00fccher.de/katalog/")).isEqualTo("https://xn--bcher-kva.de/katalog/");
        assertThat(MissionSources.sameAddress("https://b\u00fccher.de")).isEqualTo(MissionSources.sameAddress("https://xn--bcher-kva.de/"));
        assertThat(MissionSources.addresses(List.of("See https://b\u00fccher.de/katalog/."))).containsExactly("https://b\u00fccher.de/katalog/");
        // « ß » reste « ß » pour un navigateur, et devient « ss » pour une autre lecture : deux sites, l'adresse se refuse.
        assertThat(MissionSources.refusal("https://fa\u00df.de/")).isEqualTo(MissionSources.twoReadings("fa\u00df.de"));
        assertThat(MissionSources.refusal("https://b\u00fc_cher.de/")).isEqualTo(MissionSources.NOT_A_SITE_NAME);
        // Lu sous sa forme ASCII, un nom local reste local, et un nom d'utilisateur reste refusé.
        assertThat(MissionSources.refusal("http://\u24dbocalhost/")).contains("isn't on the public web");
        assertThat(MissionSources.refusal("https://\u00fc@example.com/")).contains("user name or a password");
    }

    @Test
    @DisplayName("un nom qui se lit comme deux sites se refuse en mots qu'on suit : la lettre, ou le caractère invisible et sa place, puis quoi faire (R161 de #570, second tour, N1)")
    void a_name_read_as_two_sites_says_which_letter_and_what_to_do() {
        // fa\u00df.de : « faß.de » ; \u03bb\u03cc\u03b3\u03bf\u03c2 : « λόγος », qui finit par un sigma final.
        assertThat(MissionSources.refusal("https://fa\u00df.de/")).isEqualTo("This site's name has \u201c\u00df\u201d: some programs read it as "
            + "\u201css\u201d, others keep it, and each reading is a different site. For the site with \u201css\u201d, write \u201css\u201d; "
            + "for the site with \u201c\u00df\u201d, write its name in ASCII, as browsers read it (the form with xn--).");
        assertThat(MissionSources.refusal("https://\u03bb\u03cc\u03b3\u03bf\u03c2.gr/"))
            .startsWith("This site's name has \u201c\u03c2\u201d: some programs read it as \u201c\u03c3\u201d, others keep it")
            .endsWith("For the site with \u201c\u03c3\u201d, write \u201c\u03c3\u201d; for the site with \u201c\u03c2\u201d, "
                + MissionSources.IN_ASCII);
        // Un caractère qui ne se voit pas se dit par sa place, dans le nom seul.
        assertThat(MissionSources.refusal("https://ada@ab\u200dcd.com:8443/")).isEqualTo("This site's name has an invisible character "
            + "between \u201cab\u201d and \u201ccd.com\u201d: some programs drop it, others keep it, and each reading is a different site. "
            + "Remove it, unless the site's name has it: then write its name in ASCII, as browsers read it (the form with xn--).");
        assertThat(MissionSources.refusal("https://\u200cab.com/")).contains("at the start of the name, before \u201cab.com\u201d");
        assertThat(MissionSources.refusal("https://ab.com\u200d/")).contains("at the end of the name, after \u201cab.com\u201d");
        // Jamais la barre d'adresse : elle montre souvent le nom lisible. La forme ASCII que lit le navigateur, l'app la donne
        // sous le refus (R161 de #595, M2).
        assertThat(MissionSources.refusal("https://stra\u00dfe.de/")).doesNotContain("address bar").endsWith(MissionSources.IN_ASCII);
    }

    @Test
    @DisplayName("un refus de nom que les programmes lisent de deux façons, ou que TaskForce ne lit pas encore, se reconnaît : l'app y ajoute l'adresse en ASCII du navigateur (R161 de #595, M2)")
    void a_name_read_otherwise_is_told_apart() {
        assertThat(MissionSources.readOtherwise("https://stra\u00dfe.de/")).isTrue();
        assertThat(MissionSources.readOtherwise("https://ab\u200dcd.com/")).isTrue();
        assertThat(MissionSources.readOtherwise("https://\u0430\u0440\u0440\u04cf\u0435.com/")).isTrue();
        // Un autre refus, même d'une adresse au nom lu de deux façons, et une adresse admise : non.
        assertThat(MissionSources.readOtherwise("https://stra\u00dfe.de/release notes/")).isFalse();
        assertThat(MissionSources.readOtherwise("https://b\u00fc_cher.de/")).isFalse();
        assertThat(MissionSources.readOtherwise("http://localhost:3000/")).isFalse();
        assertThat(MissionSources.readOtherwise("https://b\u00fccher.de/")).isFalse();
        assertThat(MissionSources.readOtherwise(null)).isFalse();
    }

    @Test
    @DisplayName("un nom que l'IDN de Java ne lit pas, ou lit autrement que le navigateur, reçoit une raison vraie (R161 de #570, second tour, N4)")
    void a_name_java_reads_with_an_older_unicode_gets_a_true_reason() {
        // Un caractère venu dans Unicode après la version 3.2 de l'IDN de Java : il est nommé, avec son code.
        assertThat(MissionSources.refusal("https://\u0430\u0440\u0440\u04cf\u0435.com/")).isEqualTo("This site's name has \u201c\u04cf\u201d "
            + "(U+04CF), which came into Unicode after the version TaskForce reads site names with: TaskForce can't read the name as "
            + "it is written. Write its name in ASCII, as browsers read it (the form with xn--).");
        assertThat(MissionSources.refusal("https://\ud83d\ude00.com/")).contains("has \u201c\ud83d\ude00\u201d (U+1F600), which came into Unicode");
        assertThat(MissionSources.refusal("https://STRA\u1e9eE.de/")).contains("has \u201c\u1e9e\u201d (U+1E9E)");
        // Un caractère que les deux lisent, chacun à sa façon : deux sites.
        assertThat(MissionSources.refusal("https://\u04c0x.com/")).isEqualTo("This site's name has \u201c\u04c0\u201d: some programs read it "
            + "as \u201c\u04cf\u201d, others keep it, and each reading is a different site. Write its name in ASCII, as browsers read it "
            + "(the form with xn--).");
        assertThat(MissionSources.refusal("https://\u10a0\u10d0.ge/")).contains("has \u201c\u10a0\u201d: some programs read it as \u201c\u2d00\u201d");
        assertThat(MissionSources.refusal("https://a\u3164b.com/")).contains("an invisible character between \u201ca\u201d and \u201cb.com\u201d");
        assertThat(MissionSources.refusal("https://\ud87e\udc68.cn/")).startsWith("This site's name has \u201c\ud87e\udc68\u201d: programs don't all "
            + "read it the same way");
        // Un nom que l'IDN refuse pour une autre raison ne nomme aucun caractère, et un nom lu des deux côtés passe.
        assertThat(MissionSources.refusal("https://b\u00fc_cher.de/")).isEqualTo(MissionSources.NOT_A_SITE_NAME);
        assertThat(MissionSources.refusal("https://\u10d0\u10d1.ge/")).isNull();
        // « ‼ », que l'IDN de Java refuse même en admettant les caractères qu'il ne connaît pas, n'est pas plus récent que lui :
        // le refus ne le dit pas (R159 de #595).
        assertThat(MissionSources.newerCharacter("ab\u203ccd.com")).isNull();
        assertThat(MissionSources.refusal("https://ab\u203ccd.com/")).isEqualTo(MissionSources.NOT_A_SITE_NAME);
    }

    @Test
    @DisplayName("une étiquette xn-- qui ne se décode pas en un nom que le web lit se refuse, comme le navigateur le fait (R159 de #595)")
    void an_xn_label_that_does_not_decode_to_a_name_is_refused() {
        // xn--a se décode en U+0080, un caractère de contrôle ; xn--ab en U+0081 puis U+0080 ; xn--zz ne se décode pas.
        assertThat(MissionSources.refusal("https://xn--a.com/")).isEqualTo("This site's name has \u201cxn--a\u201d, which doesn't "
            + "decode to a name the web can use: check how it is written.");
        assertThat(MissionSources.refusal("https://docs.xn--ab.example.com/")).contains("\u201cxn--ab\u201d, which doesn't decode");
        assertThat(MissionSources.refusal("https://xn--zz.com/")).contains("\u201cxn--zz\u201d, which doesn't decode");
        // Une étiquette finie par un tiret (xn--abc-, en « abc » tout en ASCII ; xn--, en rien) est refusée avant, par l'IDN.
        assertThat(MissionSources.refusal("https://docs.xn--abc-.com/")).isEqualTo(MissionSources.NOT_A_SITE_NAME);
        assertThat(MissionSources.refusal("https://xn--.com/")).isEqualTo(MissionSources.NOT_A_SITE_NAME);
        assertThat(MissionSources.refusal("https://XN--A.com/")).contains("\u201cxn--a\u201d");
        // Une étiquette qui se décode en un nom, et se réencode à l'identique, passe, en majuscules ou non ; la forme ASCII que lit
        // le navigateur pour « straße.de » aussi.
        assertThat(MissionSources.refusal("https://xn--bcher-kva.de/")).isNull();
        assertThat(MissionSources.refusal("https://XN--BCHER-KVA.de/")).isNull();
        assertThat(MissionSources.refusal("https://xn--strae-oqa.de/")).isNull();
        assertThat(MissionSources.refusal("https://xn--80ak6aa92e.com/")).isNull();
        assertThat(MissionSources.punycodeDecode("bcher-kva")).isEqualTo("b\u00fccher");
        assertThat(MissionSources.punycodeEncode("b\u00fccher")).isEqualTo("bcher-kva");
        assertThat(MissionSources.punycodeDecode("abc!")).isNull();
    }

    @Test
    @DisplayName("U+1806, que l'IDN de Java ôte au milieu d'un nom et que le navigateur garde, se lit comme deux sites (R159 de #595)")
    void the_mongolian_todo_soft_hyphen_reads_as_two_sites() {
        // Au milieu d'un nom, l'IDN de Java l'ôtait, et l'espace gardait docs.example.com ; le navigateur lit docs.xn--example-sl3b.com.
        assertThat(MissionSources.refusal("https://docs.ex\u1806ample.com/api/")).isEqualTo("This site's name has an invisible "
            + "character between \u201cdocs.ex\u201d and \u201cample.com\u201d: some programs drop it, others keep it, and each "
            + "reading is a different site. Remove it, unless the site's name has it: then " + MissionSources.IN_ASCII);
        assertThat(MissionSources.readOtherwise("https://docs.ex\u1806ample.com/api/")).isTrue();
    }

    @Test
    @DisplayName("un port au-dessus de 65535 se refuse, comme l'URL standard le fait (R161 de #570, second tour, N6)")
    void a_port_above_65535_is_refused() {
        assertThat(MissionSources.refusal("https://docs.example.com:99999/")).isEqualTo("A port is a number up to 65535, and this "
            + "address has 99999: check it, or copy the address from your browser's address bar.");
        assertThat(MissionSources.refusal("https://docs.example.com:65536/guide")).isEqualTo(MissionSources.portTooHigh("65536"));
        assertThat(MissionSources.refusal("https://[2606:4700::1111]:70000/")).isEqualTo(MissionSources.portTooHigh("70000"));
        assertThat(MissionSources.refusal("https://b\u00fccher.de:99999/")).isEqualTo(MissionSources.portTooHigh("99999"));
        assertThat(MissionSources.refusal("https://docs.example.com:" + "9".repeat(30) + "/"))
            .isEqualTo(MissionSources.portTooHigh("9".repeat(30))).contains("has " + "9".repeat(20) + "\u2026:");
        // Jusqu'à 65535, des zéros devant ou non, le port passe ; un nom d'utilisateur n'a pas de port.
        assertThat(MissionSources.refusal("https://docs.example.com:65535/")).isNull();
        assertThat(MissionSources.refusal("https://docs.example.com:000008443/")).isNull();
        assertThat(MissionSources.refusal("https://[2606:4700::1111]/")).isNull();
        assertThat(MissionSources.refusal("https://ada:99999@docs.example.com/")).isEqualTo("A source can't carry a user name or a password.");
    }

    @Test
    @DisplayName("une adresse en https:// qui a une espace, |, { ou } se refuse pour sa vraie raison, le caractère nommé (R161 de #570, second tour, N2)")
    void a_character_an_address_cannot_hold_is_named() {
        assertThat(MissionSources.refusal("https://docs.example.com/release notes/")).isEqualTo("This address has a space after "
            + "\u201chttps://docs.example.com/release\u201d, which a web address can't hold as it is: write %20 in its place, or copy "
            + "the address from your browser's address bar.");
        assertThat(MissionSources.refusal("https://docs.example.com/a|b"))
            .startsWith("This address has \u201c|\u201d after \u201chttps://docs.example.com/a\u201d").contains("write %7C in its place");
        assertThat(MissionSources.refusal("https://docs.example.com/{id}")).contains("has \u201c{\u201d after").contains("write %7B");
        assertThat(MissionSources.refusal("https://docs.example.com/}")).contains("has \u201c}\u201d after").contains("write %7D");
        assertThat(MissionSources.refusal("https://docs.example.com/\"q\"")).contains("has a double quote after").contains("write %22");
        assertThat(MissionSources.refusal("https://docs.example.com/a\tb")).contains("has an invisible character (U+0009) after");
        assertThat(MissionSources.refusal("https://exa\u00a0mple.com/")).contains("has a space (U+00A0) after \u201chttps://exa\u201d")
            .contains("write %C2%A0");
        assertThat(MissionSources.refusal("https://b\u00fc cher.de/")).contains("has a space after \u201chttps://b\u00fc\u201d");
        // Ce qui précède le caractère se lit par sa fin.
        assertThat(MissionSources.refusal("https://docs.example.com/" + "a".repeat(80) + " b"))
            .contains("after \u201c\u2026" + "a".repeat(60) + "\u201d");
        // Jamais « give one that starts with https:// » pour une adresse qui le fait.
        assertThat(MissionSources.refusal("https://docs.example.com/%zz")).isEqualTo(MissionSources.UNREADABLE);
        assertThat(MissionSources.refusal("https:///guide")).isEqualTo(MissionSources.NOT_A_SITE_NAME);
        // Ce qui ne commence pas par https:// le dit d'abord, comme l'app.
        assertThat(MissionSources.refusal("docs.example.com/a b")).isEqualTo(MissionSources.NOT_WEB);
    }
}
