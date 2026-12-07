package com.taskforce.tf_api.core.cloud;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

@DisplayName("CloudRoutes — ce que le service en ligne sert, et rien d'autre")
class CloudRoutesTest {

    @ParameterizedTest(name = "{0} est servie")
    @ValueSource(strings = {
        // La connexion de la webapp et de l'app desktop.
        "/api/auth/login",
        "/api/auth/register",
        "/api/auth/verify-otp",
        "/api/auth/forgot-password",
        "/api/auth/refresh-token",
        "/api/auth/oauth/github/authorize",
        "/api/auth/passkey/options",
        "/api/auth/desktop/token",
        "/api/auth/desktop/session",
        "/api/auth/desktop/revoke",
        // Le compte.
        "/api/users/me",
        "/api/users/me/2fa/setup",
        "/api/users/me/passkeys",
        "/api/users/me/desktop-sessions/authorize",
        "/api/gdpr/export",
        "/api/gdpr/account",
        // Ce que l'app desktop et les conteneurs lisent.
        "/api/mcp/oauth/desktop-client.json",
        "/api/logs",
        "/livez",
        "/readyz"
    })
    void serves_the_accounts(String path) {
        assertThat(CloudRoutes.isOpen(path)).isTrue();
    }

    @ParameterizedTest(name = "{0} répond 404")
    @ValueSource(strings = {
        // Le travail, qui vit dans l'app desktop.
        "/api/workspaces",
        "/api/workspaces/acme/projects",
        "/api/workspaces/acme/delivery/runs/1/evidence",
        "/api/assistant/chat",
        // La copie entre la webapp et l'app desktop : plus aucun espace n'est gardé en ligne.
        "/api/auth/desktop/transfer/projects",
        "/api/auth/desktop/transfer/workspace",
        // Les jetons personnels, qui ouvrent l'API des espaces.
        "/api/users/me/tokens",
        "/api/users/me/tokens/3",
        // Les autres connexions MCP, qui appartiennent à un espace.
        "/api/mcp/oauth/client.json",
        "/api/mcp/oauth/complete",
        // Un voisin d'une route ouverte n'en profite pas.
        "/api/users/meanwhile",
        "/api/users/42",
        "/api/gdpr",
        "/actuator/prometheus",
        "/",
        ""
    })
    void closes_the_rest(String path) {
        assertThat(CloudRoutes.isOpen(path)).isFalse();
    }

    @ParameterizedTest(name = "{0} est refusée")
    @ValueSource(strings = {"/api/auth/../workspaces", "/api/users/me/../../workspaces/acme"})
    void refuses_a_path_that_climbs_out(String path) {
        assertThat(CloudRoutes.isOpen(path)).isFalse();
    }
}
