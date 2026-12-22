package com.taskforce.tf_api.shared.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.keycloak.admin.client.Keycloak;
import org.springframework.beans.factory.config.YamlPropertiesFactoryBean;
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.core.env.Environment;
import org.springframework.core.io.ClassPathResource;
import org.springframework.mock.env.MockEnvironment;

import com.sun.net.httpserver.HttpServer;

/** Le compte qui administre Keycloak, vu de Keycloak : le royaume où il se connecte, et avec quoi. */
@DisplayName("KeycloakConfig : le compte qui gère les personnes")
class KeycloakConfigTest {

    /** Les réglages comme au démarrage : application.yml, puis les fichiers des profils actifs. */
    private final ApplicationContextRunner startup = new ApplicationContextRunner()
        .withInitializer(new ConfigDataApplicationContextInitializer());

    private HttpServer keycloak;
    private String path;
    private String body;
    private String authorization;

    @BeforeEach
    void listen() throws Exception {
        keycloak = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        keycloak.createContext("/", exchange -> {
            path = exchange.getRequestURI().getPath();
            body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            authorization = exchange.getRequestHeaders().getFirst("Authorization");
            byte[] token = "{\"access_token\":\"t\",\"expires_in\":300,\"token_type\":\"Bearer\"}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, token.length);
            exchange.getResponseBody().write(token);
            exchange.close();
        });
        keycloak.start();
    }

    @AfterEach
    void stop() {
        keycloak.stop(0);
    }

    /** Le client du bean sur ce faux Keycloak, avec ce nom et les réglages où lire le mot de passe. */
    private void signIn(String adminUsername, Environment settings) {
        String url = "http://" + keycloak.getAddress().getHostString() + ":" + keycloak.getAddress().getPort();
        try (Keycloak client = new KeycloakConfig().keycloakAdminClient(
                url, "taskforce-prod", "taskforce-api", "the-secret", adminUsername, settings, "admin-cli")) {
            assertThat(path).as("rien n'est demandé avant le premier appel").isNull();
            assertThat(client.tokenManager().getAccessTokenString()).isEqualTo("t");
        }
    }

    /** Le même client, avec les réglages de ces profils et ces variables d'environnement. */
    private void signInWith(String profiles, String... variables) {
        startup.withPropertyValues("spring.profiles.active=" + profiles).withPropertyValues(variables).run(context -> {
            Environment settings = context.getEnvironment();
            signIn(settings.getProperty("keycloak.admin.username"), settings);
        });
    }

    @Test
    @DisplayName("sans administrateur nommé : le compte de service du backend, dans le royaume des comptes")
    void the_backend_uses_its_own_account() {
        signIn("", new MockEnvironment()); // aucun mot de passe : le lire échouerait

        assertThat(path).isEqualTo("/realms/taskforce-prod/protocol/openid-connect/token");
        assertThat(body).contains("grant_type=client_credentials").doesNotContain("username");
        String client = Base64.getEncoder().encodeToString("taskforce-api:the-secret".getBytes(StandardCharsets.UTF_8));
        assertThat(authorization + body).containsAnyOf("Basic " + client, "client_secret=the-secret");
    }

    @Test
    @DisplayName("avec un administrateur : lui, sur le royaume master (auto-hébergement)")
    void a_named_administrator_signs_in_on_master() {
        signIn("admin", new MockEnvironment().withProperty("keycloak.admin.password", "s3cret"));

        assertThat(path).isEqualTo("/realms/master/protocol/openid-connect/token");
        assertThat(body).contains("grant_type=password").contains("username=admin").contains("password=s3cret")
            .contains("client_id=admin-cli").doesNotContain("the-secret");
    }

    @Test
    @DisplayName("le profil cloud ne donne aucun mot de passe d'administrateur, pas même vide")
    void the_cloud_profile_gives_no_administrator_password() {
        YamlPropertiesFactoryBean cloud = new YamlPropertiesFactoryBean();
        cloud.setResources(new ClassPathResource("application-cloud.yml"));

        assertThat(cloud.getObject()).containsEntry("keycloak.admin.username", "")
            .doesNotContainKey("keycloak.admin.password");
    }

    @Test
    @DisplayName("dev : l'administrateur de ses réglages, avec son mot de passe")
    void dev_reads_the_administrator_password() {
        signInWith("dev", "KEYCLOAK_ADMIN_USERNAME=the-admin", "KEYCLOAK_ADMIN_PASSWORD=the-admin-password");

        assertThat(path).isEqualTo("/realms/master/protocol/openid-connect/token");
        assertThat(body).contains("grant_type=password").contains("username=the-admin")
            .contains("password=the-admin-password");
    }

    @Test
    @DisplayName("auto-hébergement et production (profil prod) : leur administrateur, avec son mot de passe")
    void self_hosting_and_production_read_the_administrator_password() {
        signInWith("prod", "KEYCLOAK_ADMIN_USERNAME=the-admin", "KEYCLOAK_ADMIN_PASSWORD=the-admin-password");

        assertThat(path).isEqualTo("/realms/master/protocol/openid-connect/token");
        assertThat(body).contains("grant_type=password").contains("username=the-admin")
            .contains("password=the-admin-password");
    }

    @Test
    @DisplayName("le service en ligne (profils prod et cloud) : le compte de service, sans mot de passe à lire")
    void the_online_service_reads_no_administrator_password() {
        signInWith("prod,cloud"); // KEYCLOAK_ADMIN_PASSWORD manque : le lire échouerait

        assertThat(path).isEqualTo("/realms/taskforce-prod/protocol/openid-connect/token");
        assertThat(body).contains("grant_type=client_credentials").doesNotContain("password");
    }
}
