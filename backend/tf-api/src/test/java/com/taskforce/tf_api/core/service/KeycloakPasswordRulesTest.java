package com.taskforce.tf_api.core.service;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.keycloak.admin.client.Keycloak;
import org.springframework.mock.env.MockEnvironment;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import com.taskforce.tf_api.shared.config.KeycloakConfig;
import com.taskforce.tf_api.shared.exception.BusinessException;

import jakarta.ws.rs.BadRequestException;

/**
 * Un realm qui a des règles de mot de passe refuse celui qui ne les suit pas, à la création du compte comme au
 * changement. Un faux Keycloak répond comme le vrai, et le service passe par le client du bean.
 */
@DisplayName("KeycloakAdminService : un mot de passe refusé par les règles du realm")
class KeycloakPasswordRulesTest {

    private HttpServer keycloak;
    private volatile int status;
    private volatile String body;
    private Keycloak client;
    private KeycloakAdminService service;

    @BeforeEach
    void start() throws IOException {
        keycloak = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        keycloak.createContext("/realms/taskforce/protocol/openid-connect/token", exchange ->
            answer(exchange, 200, "{\"access_token\":\"t\",\"expires_in\":300,\"token_type\":\"Bearer\"}"));
        keycloak.createContext("/admin/realms/taskforce/users", exchange -> answer(exchange, status, body));
        keycloak.start();
        client = new KeycloakConfig().keycloakAdminClient("http://127.0.0.1:" + keycloak.getAddress().getPort(),
            "taskforce", "taskforce-api", "the-secret", "", new MockEnvironment(), "admin-cli");
        service = new KeycloakAdminService(client, "taskforce");
    }

    @AfterEach
    void stop() {
        client.close();
        keycloak.stop(0);
    }

    private static void answer(HttpExchange exchange, int code, String json) throws IOException {
        exchange.getRequestBody().readAllBytes();
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json");
        exchange.sendResponseHeaders(code, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    private void refuse(String error, String description) {
        status = 400;
        body = "{\"error\":\"" + error + "\",\"error_description\":\"" + description + "\"}";
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', value = {
        "invalidPasswordMinLengthMessage | Invalid password: minimum length 24. | This password doesn't meet the password rules: minimum length 24. Choose another one.",
        "invalidPasswordMinDigitsMessage | Invalid password: must contain at least 2 numerical digits. | This password doesn't meet the password rules: must contain at least 2 numerical digits. Choose another one.",
        "invalidPasswordMinLengthMessage | Mot de passe invalide : longueur minimale 24. | This password doesn't meet the password rules. Choose another one.",
    })
    @DisplayName("à la création du compte, la personne lit la règle, pas la réponse de Keycloak")
    void createUser_passwordRefused_saysTheRule(String error, String description, String said) {
        refuse(error, description);

        assertThatThrownBy(() -> service.createUser("ada@example.com", "short", "Ada", "Lovelace"))
            .isInstanceOf(BusinessException.class)
            .hasMessage(said);
    }

    @Test
    @DisplayName("une création refusée pour une autre raison dit que le compte n'a pas pu être créé, sans la réponse")
    void createUser_otherRefusal_isSaidWithoutTheAnswer() {
        status = 400;
        body = "{\"field\":\"email\",\"errorMessage\":\"error-invalid-email\",\"params\":[\"email\",\"ada\"]}";

        assertThatThrownBy(() -> service.createUser("ada@example.com", "a-long-password", "Ada", "Lovelace"))
            .hasMessage("The account couldn't be created. Please try again later.");
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', value = {
        "invalidPasswordMinLengthMessage | Invalid password: minimum length 24. | This password doesn't meet the password rules: minimum length 24. Choose another one.",
        "invalidPasswordHistoryMessage | Invalid password: must not be equal to any of last 3 passwords. | This password doesn't meet the password rules: must not be equal to any of last 3 passwords. Choose another one.",
    })
    @DisplayName("au changement de mot de passe, la personne lit la règle, pas « HTTP 400 Bad Request »")
    void updatePassword_passwordRefused_saysTheRule(String error, String description, String said) {
        refuse(error, description);

        assertThatThrownBy(() -> service.updatePassword("u-1", "short"))
            .isInstanceOf(BusinessException.class)
            .hasMessage(said);
    }

    @Test
    @DisplayName("un changement refusé pour une autre raison reste un refus de Keycloak")
    void updatePassword_otherRefusal_staysARefusal() {
        refuse("readOnlyUserMessage", "User is read only!");

        assertThatThrownBy(() -> service.updatePassword("u-1", "a-long-password"))
            .isInstanceOf(BadRequestException.class);
    }
}
