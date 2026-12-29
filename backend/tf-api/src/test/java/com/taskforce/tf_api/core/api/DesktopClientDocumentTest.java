package com.taskforce.tf_api.core.api;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.service.mcp.McpOAuthSettings;

/**
 * Le document de métadonnées client de l'app desktop est un fichier du site
 * ({@code landing-page/public/mcp/desktop-client.json}) : le backend du poste le nomme sans le lire, et le serveur
 * d'autorisation d'un éditeur le lit à cette adresse. Un document cassé ferait échouer chaque connexion qui le présente :
 * le fichier reste ce que le serveur publierait, à l'adresse que nomme le profil desktop. Le site se lit à
 * {@code ../../landing-page} depuis {@code backend/tf-api}, ou là où {@code -Dlanding.dir} l'indique.
 */
@DisplayName("Le document client de l'app desktop, publié par le site")
class DesktopClientDocumentTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String SITE_FILE = "public/mcp/desktop-client.json";

    private static String desktopProfile() throws IOException {
        try (InputStream in = DesktopClientDocumentTest.class.getResourceAsStream("/application-desktop.yml")) {
            assertThat(in).as("application-desktop.yml").isNotNull();
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static String setting(String profile, String name) {
        Matcher m = Pattern.compile("(?m)^\\s+" + Pattern.quote(name) + ":\\s*(\\S+)\\s*$").matcher(profile);
        return m.find() ? m.group(1) : null;
    }

    private static JsonNode siteFile() throws IOException {
        Path landing = Path.of(System.getProperty("landing.dir", "../../landing-page"));
        return JSON.readTree(landing.resolve(SITE_FILE).toFile());
    }

    @Test
    @DisplayName("le profil desktop nomme le fichier du site, en HTTPS, sans www ni port")
    void theDesktopProfileNamesTheSiteFile() throws IOException {
        URI url = URI.create(setting(desktopProfile(), "cimd-url"));

        assertThat(url.getScheme()).isEqualTo("https");
        assertThat(url.getHost()).isEqualTo("taskforce-project.fr");
        assertThat(url.getPort()).isEqualTo(-1);
        assertThat(url.getPath()).isEqualTo("/" + SITE_FILE.substring("public/".length()));
        assertThat(url.getQuery()).isNull();
    }

    @Test
    @DisplayName("le fichier du site est le document que le serveur publie pour l'app desktop, avec son adresse pour identifiant")
    void theSiteFileIsTheDesktopDocument() throws IOException {
        String profile = desktopProfile();
        String url = setting(profile, "cimd-url");
        String clientName = setting(profile, "client-name");
        McpOAuthSettings settings = new McpOAuthSettings("https://api.example.test", "", "https://app.example.test",
            clientName == null ? "TaskForce" : clientName, setting(profile, "application-type"), url);
        ObjectNode expected = JSON.valueToTree(new McpOAuthCallbackController(null, settings, null).desktopClient().getBody());
        expected.put("client_id", url);

        assertThat(siteFile()).isEqualTo(expected);
        assertThat(siteFile().path("redirect_uris")).hasSize(McpOAuthSettings.DESKTOP_CALLBACK_PORTS.size());
    }
}
