package com.taskforce.tf_api.core.cloud;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

@DisplayName("CloudRoutes : ce que le service en ligne sert, et rien d'autre")
class CloudRoutesTest {

    @ParameterizedTest(name = "{0} {1} est servie")
    @CsvSource({
        // La connexion de l'app desktop et des pages du compte.
        "POST, /api/auth/login",
        "POST, /api/auth/register",
        "POST, /api/auth/verify-otp",
        "POST, /api/auth/forgot-password",
        "POST, /api/auth/refresh-token",
        "GET, /api/auth/oauth/github/authorize",
        "POST, /api/auth/passkey/options",
        "POST, /api/auth/desktop/token",
        "POST, /api/auth/desktop/session",
        "POST, /api/auth/desktop/revoke",
        "POST, /api/auth/desktop/license",
        // Le paiement de l'équipe : sans ces routes, le service en ligne répondrait 404 au bouton et à Stripe.
        "POST, /api/auth/desktop/billing/checkout",
        "POST, /api/auth/desktop/billing/portal",
        "GET, /api/auth/desktop/billing/prices",
        "POST, /api/stripe/webhook",
        // Le compte.
        "GET, /api/users/me",
        "POST, /api/users/me/2fa/setup",
        "GET, /api/users/me/passkeys",
        "DELETE, /api/users/me/passkeys/AbC-_9",
        "POST, /api/users/me/desktop-sessions/authorize",
        "DELETE, /api/users/me/desktop-sessions/12",
        "GET, /api/gdpr/export",
        "DELETE, /api/gdpr/account",
        // Ce que l'app desktop, le navigateur et les conteneurs lisent.
        "GET, /api/mcp/oauth/desktop-client.json",
        "POST, /api/logs/client",
        "GET, /livez",
        "GET, /readyz"
    })
    void serves_the_accounts(String method, String path) {
        assertThat(CloudRoutes.isOpen(method, path)).isTrue();
    }

    @ParameterizedTest(name = "{0} {1} répond 404")
    @CsvSource({
        // Le travail, qui vit dans l'app desktop.
        "GET, /api/workspaces",
        "GET, /api/workspaces/acme/projects",
        "GET, /api/workspaces/acme/delivery/runs/1/evidence",
        "POST, /api/assistant/chat",
        // Ce que la licence vaut sur le poste : le backend de l'app le dit, sans réseau.
        "GET, /api/desktop/license",
        // La copie entre la webapp et l'app desktop : plus aucun espace n'est gardé en ligne.
        "POST, /api/auth/desktop/transfer/projects",
        "POST, /api/auth/desktop/transfer/workspace",
        // Les jetons personnels, qui ouvrent l'API des espaces, et le jeton d'un runner.
        "GET, /api/users/me/tokens",
        "DELETE, /api/users/me/tokens/3",
        "POST, /api/auth/runner/token",
        // Le profil, l'avatar (aucun fichier n'est gardé en ligne) et l'onboarding de la webapp.
        "PATCH, /api/users/me",
        "POST, /api/users/me/avatar",
        "POST, /api/users/me/onboarding",
        "GET, /api/users/search",
        // Une route ouverte, mais pas pour cette méthode.
        "DELETE, /api/users/me",
        "GET, /api/auth/login",
        "GET, /api/logs/client",
        "GET, /api/auth/desktop/license",
        "PUT, /api/users/me/2fa",
        "HEAD, /api/users/me",
        // R159 sur #569, F1 : la route des erreurs du navigateur est /api/logs/client.
        "POST, /api/logs",
        // Les autres connexions MCP, qui appartiennent à un espace.
        "GET, /api/mcp/oauth/client.json",
        "GET, /api/mcp/oauth/complete",
        // Un voisin d'une route ouverte n'en profite pas.
        "GET, /api/users/meanwhile",
        "GET, /api/users/42",
        "GET, /api/gdpr",
        "GET, /api/users/me/passkeys/x/y",
        "GET, /actuator/prometheus",
        "GET, /",
        "GET, ''"
    })
    void closes_the_rest(String method, String path) {
        assertThat(CloudRoutes.isOpen(method, path)).isFalse();
    }

    @ParameterizedTest(name = "{0} {1} est refusée")
    @CsvSource({
        "GET, /api/auth/../workspaces",
        "GET, /api/users/me/../../workspaces/acme",
        "GET, /api/users/me/./2fa",
        "GET, /api/users/me/2fa/.."
    })
    void refuses_a_path_that_climbs_out(String method, String path) {
        assertThat(CloudRoutes.isOpen(method, path)).isFalse();
    }

    @Test
    @DisplayName("une demande préalable passe seulement pour une méthode que la route sert")
    void a_preflight_passes_only_for_a_method_the_route_serves() {
        assertThat(CloudRoutes.isOpenPreflight("POST", "/api/auth/login")).isTrue();
        assertThat(CloudRoutes.isOpenPreflight("DELETE", "/api/users/me/passkeys/AbC")).isTrue();
        assertThat(CloudRoutes.isOpenPreflight("DELETE", "/api/auth/login")).isFalse();
        assertThat(CloudRoutes.isOpenPreflight("POST", "/api/workspaces")).isFalse();
        assertThat(CloudRoutes.isOpenPreflight(null, "/api/auth/login")).isFalse();
        assertThat(CloudRoutes.isOpenPreflight(" ", "/api/auth/login")).isFalse();
    }
}
