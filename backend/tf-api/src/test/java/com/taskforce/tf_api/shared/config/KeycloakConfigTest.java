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

import com.sun.net.httpserver.HttpServer;

/** Le compte qui administre Keycloak, vu de Keycloak : le royaume où il se connecte, et avec quoi. */
@DisplayName("KeycloakConfig — le compte qui gère les personnes")
class KeycloakConfigTest {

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

    private void signIn(String adminUsername, String adminPassword) {
        String url = "http://" + keycloak.getAddress().getHostString() + ":" + keycloak.getAddress().getPort();
        try (Keycloak client = new KeycloakConfig().keycloakAdminClient(
                url, "taskforce-prod", "taskforce-api", "the-secret", adminUsername, adminPassword, "admin-cli")) {
            assertThat(path).as("rien n'est demandé avant le premier appel").isNull();
            assertThat(client.tokenManager().getAccessTokenString()).isEqualTo("t");
        }
    }

    @Test
    @DisplayName("sans administrateur nommé : le compte de service du backend, dans le royaume des comptes")
    void the_backend_uses_its_own_account() {
        signIn("", "");

        assertThat(path).isEqualTo("/realms/taskforce-prod/protocol/openid-connect/token");
        assertThat(body).contains("grant_type=client_credentials").doesNotContain("username");
        String client = Base64.getEncoder().encodeToString("taskforce-api:the-secret".getBytes(StandardCharsets.UTF_8));
        assertThat(authorization + body).containsAnyOf("Basic " + client, "client_secret=the-secret");
    }

    @Test
    @DisplayName("avec un administrateur : lui, sur le royaume master (auto-hébergement)")
    void a_named_administrator_signs_in_on_master() {
        signIn("admin", "s3cret");

        assertThat(path).isEqualTo("/realms/master/protocol/openid-connect/token");
        assertThat(body).contains("grant_type=password").contains("username=admin").contains("password=s3cret")
            .contains("client_id=admin-cli").doesNotContain("the-secret");
    }
}
