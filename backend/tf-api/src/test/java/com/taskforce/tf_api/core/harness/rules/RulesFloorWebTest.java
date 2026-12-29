package com.taskforce.tf_api.core.harness.rules;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * L'exception à R1 pour la lecture du web (ADR-032), au socle : une lecture qui dit ce qui part, sur l'internet public, est
 * une lecture au socle 2 ; au socle 1, celui des paquets d'avant, elle reste une sortie à sens unique ; un paquet d'un socle
 * plus récent ne se juge pas. Les cas partagés avec le runner sont dans contracts/rules ; ceux-ci gardent le reste.
 */
@DisplayName("Le socle et la lecture du web (ADR-032)")
class RulesFloorWebTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static RulesBundle defaults() {
        Path dir = Path.of(System.getProperty("contracts.dir", "../../contracts"));
        try {
            return JSON.readValue(Files.readString(dir.resolve("rules/default.rules.json")), RulesBundle.class);
        } catch (IOException e) {
            throw new IllegalStateException("Contract file not found", e);
        }
    }

    private static RulesBundle atFloor(Integer floor) {
        RulesBundle table = defaults();
        return new RulesBundle(table.format(), table.workspace(), null, 1, null, null, table.rules(), null, null, floor);
    }

    private static Map<String, String> page(String host) {
        Map<String, String> facts = new HashMap<>();
        facts.put("action", "web.fetch");
        facts.put("tool", "WebFetch");
        facts.put("url", "https://" + host + "/guide");
        facts.put("host", host);
        facts.put("actor", "agent");
        return facts;
    }

    @Test
    @DisplayName("la table par défaut dit le socle 2")
    void theTableIsForFloorTwo() {
        assertThat(defaults().floor()).isEqualTo(2);
        assertThat(RulesFloor.VERSION).isEqualTo(2);
    }

    @Test
    @DisplayName("au socle 1, celui d'un paquet sans numéro, une page reste demandée : un dossier d'avant se rejuge comme avant")
    void theFirstFloorStillAsks() {
        RulesEngine.Decision decision = RulesEngine.decide(atFloor(null), page("docs.spring.io"));
        assertThat(decision.effect()).isEqualTo(RulesEngine.ASK);
        assertThat(decision.rule().id()).isEqualTo("floor-irreversible");
        assertThat(RulesFloor.classOf(page("docs.spring.io"), 1)).isEqualTo(RulesFloor.IRREVERSIBLE);
    }

    @Test
    @DisplayName("au socle 2, la même page est une lecture, que la table permet")
    void theSecondFloorReads() {
        RulesEngine.Decision decision = RulesEngine.decide(atFloor(2), page("docs.spring.io"));
        assertThat(decision.effect()).isEqualTo(RulesEngine.ALLOW);
        assertThat(decision.rule().id()).isEqualTo("fetch-web");
    }

    @Test
    @DisplayName("à l'état léger, une commande que sa règle laisse sortir se demande ; une commande qui reste dans la copie passe")
    void theLightStateAsksBeforeACommandThatGoesOut() throws IOException {
        RulesBundle table = defaults();
        RulesBundle.Rule fetch = JSON.readValue("""
            { "id": "ws-curl", "when": { "action": "shell", "command": "curl **" }, "class": "reversible-exit",
              "effect": "allow", "inverse": "remove-file", "owner": "workspace-owner", "reason": "Fetching a file is allowed.",
              "review": "2027-01-31" }
            """, RulesBundle.Rule.class);
        List<RulesBundle.Rule> rules = new ArrayList<>(table.rules());
        rules.add(fetch);
        RulesBundle bundle = new RulesBundle(table.format(), table.workspace(), null, 1, null, null, rules, null, null, 2);
        Map<String, String> curl = new HashMap<>(Map.of("action", "shell", "tool", "Bash", "command", "curl https://example.com/a",
            "actor", "agent", "sensitive", "true"));
        assertThat(RulesEngine.decide(bundle, curl).effect()).isEqualTo(RulesEngine.ALLOW);

        curl.put("titles", "true");
        RulesEngine.Decision asked = RulesEngine.decide(bundle, curl);
        assertThat(asked.effect()).isEqualTo(RulesEngine.ASK);
        assertThat(asked.rule().id()).isEqualTo("floor-three-at-once");
        Map<String, String> status = Map.of("action", "shell", "tool", "Bash", "command", "git status", "actor", "agent",
            "sensitive", "true", "titles", "true");
        assertThat(RulesEngine.decide(bundle, status).effect()).isEqualTo(RulesEngine.ALLOW);
    }

    @Test
    @DisplayName("un paquet d'un socle plus récent ne se juge pas : le moteur le dit, plutôt que de juger avec ses gardes à lui")
    void aNewerFloorIsRefused() {
        assertThatThrownBy(() -> RulesEngine.decide(atFloor(3), page("docs.spring.io")))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("floor 3").hasMessageContaining("up to 2");
    }

    @ParameterizedTest(name = "{0} n'est pas l'internet public")
    @ValueSource(strings = {"localhost", "LOCALHOST.", "api.localhost", "printer.local", "metadata.google.internal", "nas.home.arpa",
        "jira", "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1",
        "100.100.0.1", "0.0.0.0", "198.18.0.1", "224.0.0.1", "[::1]", "[::]", "[fd00::1]", "[fe80::1%25eth0]", "[fec0::1]",
        "[ff02::1]", "[::ffff:7f00:1]", "[::ffff:a00:1]", "[::7f00:1]", "[not-an-address]", "[1::2::3]", "", ".",
        // R159 de #570, F1 : des noms jamais publics, et une IPv4 locale écrite en IPv6 autrement.
        "localhost.localdomain", "router.home", "app.test", "www.site.example", "x.invalid", "kubernetes.default.svc",
        "[64:ff9b::a9fe:a9fe]", "[64:ff9b:1::a]", "[2002:7f00:1::]", "[2002:a9fe:a9fe::1]", "[::ffff:0:7f00:1]"})
    void localHosts(String host) {
        assertThat(LocalHost.is(host)).isTrue();
        assertThat(RulesFloor.classOf(page(host), 2)).isEqualTo(RulesFloor.IRREVERSIBLE);
    }

    @ParameterizedTest(name = "{0} est sur l'internet public")
    @ValueSource(strings = {"docs.spring.io", "example.com", "xn--bcher-kva.com", "8.8.8.8", "172.32.0.1", "100.128.0.1",
        "192.169.0.1", "[2606:4700::1111]", "[2001:db8::1]", "[::ffff:808:808]", "[64:ff9b::808:808]", "[2002:808:808::]",
        "[::ffff:0:808:808]", "test.com", "home.example.com", "svc.io"})
    void publicHosts(String host) {
        assertThat(LocalHost.is(host)).isFalse();
        assertThat(RulesFloor.classOf(page(host), 2)).isEqualTo(RulesFloor.READ);
    }

    @Test
    @DisplayName("un hôte se compare sans la casse ni ses points finaux : une règle de site le vise toujours (R159 de #570, M2 et F4)")
    void aHostIsComparedWithoutCaseOrFinalDots() {
        assertThat(LocalHost.bare("WWW.Pastebin.com..")).isEqualTo("www.pastebin.com");
        assertThat(LocalHost.bare("docs.spring.io")).isEqualTo("docs.spring.io");
        RulesBundle.Condition paste = new RulesBundle.Condition("web.fetch", null, null, null, null, null, null, null, null,
            null, "Pastebin.com", null);
        assertThat(RulesEngine.matches(paste, page("pastebin.com."))).isTrue();
        assertThat(RulesEngine.matches(paste, page("PASTEBIN.COM"))).isTrue();
        assertThat(RulesEngine.matches(paste, page("pastebin.community"))).isFalse();
    }

    @Test
    @DisplayName("un jeton dans une adresse se voit, même échappé une ou deux fois ; un échappement ordinaire, non")
    void escapedSecrets() {
        String token = "gh" + "p_" + "x".repeat(36);
        assertThat(SecretScan.in("https://example.com/?key=" + token)).isTrue();
        assertThat(SecretScan.in("https://example.com/?key=" + token.replace("_", "%5F"))).isTrue();
        assertThat(SecretScan.in("https://example.com/?key=" + token.replace("_", "%255F"))).isTrue();
        assertThat(SecretScan.in("https://example.com/?key=" + token.replace("_", "%5f"))).isTrue();
        assertThat(SecretScan.in("https://shop.example.com/?discount=100%25&next=%2Fcart")).isFalse();
        assertThat(SecretScan.decoded("100%")).isEqualTo("100%");
        assertThat(SecretScan.decoded("%4")).isEqualTo("%4");
        assertThat(SecretScan.decoded("%zz%41")).isEqualTo("%zzA");
    }
}
