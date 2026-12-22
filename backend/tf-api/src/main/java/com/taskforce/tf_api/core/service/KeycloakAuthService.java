package com.taskforce.tf_api.core.service;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.stereotype.Service;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestTemplate;

import java.util.Map;
import com.taskforce.tf_api.shared.util.LogSafe;

/**
 * Service pour l'authentification via Keycloak OAuth2/OpenID Connect
 *
 * Flow: Resource Owner Password Credentials Grant (Direct Access)
 *
 * 1. Frontend → API Backend : { email, password }
 * 2. API Backend → Keycloak Token Endpoint : grant_type=password
 * 3. Keycloak → API Backend : { access_token, refresh_token, ... }
 * 4. API Backend → Frontend : { JWT custom tokens }
 *
 * Avantages:
 * - Formulaire de login custom (pas de redirection Keycloak)
 * - Contrôle total du flow d'authentification
 * - Tokens Keycloak validés côté backend
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class KeycloakAuthService {

    @Qualifier("keycloakRestTemplate")
    private final RestTemplate restTemplate;

    @Value("${keycloak.url}")
    private String keycloakUrl;

    @Value("${keycloak.realm}")
    private String realm;

    @Value("${keycloak.client-id}")
    private String clientId;

    @Value("${keycloak.client-secret}")
    private String clientSecret;

    /**
     * Le mot de passe est le bon, mais Keycloak attend encore une étape (adresse à confirmer, par exemple) : il ne le dit
     * qu'après avoir vérifié le mot de passe.
     */
    public static class AccountNotReady extends RuntimeException {
        public AccountNotReady() {
            super("Account is not fully set up");
        }
    }

    /**
     * Authentifie un utilisateur via Keycloak et récupère les tokens OAuth2
     *
     * @param email Email de l'utilisateur
     * @param password Mot de passe de l'utilisateur
     * @return TokenResponse contenant les tokens OAuth2
     * @throws AccountNotReady  si le mot de passe est le bon mais que le compte n'est pas prêt
     * @throws RuntimeException si l'authentification échoue
     */
    public KeycloakTokenResponse authenticate(String email, String password) {
        log.info("Authentification de l'utilisateur via Keycloak : {}", LogSafe.of(email));

        String tokenUrl = keycloakUrl + "/realms/" + realm + "/protocol/openid-connect/token";

        // Préparer les paramètres de la requête
        MultiValueMap<String, String> params = new LinkedMultiValueMap<>();
        params.add("grant_type", "password");
        params.add("username", email);
        params.add("password", password);
        params.add("client_id", clientId);
        params.add("client_secret", clientSecret);

        // Préparer les headers
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_FORM_URLENCODED);

        HttpEntity<MultiValueMap<String, String>> request = new HttpEntity<>(params, headers);

        try {
            // Appeler l'endpoint de token Keycloak
            ResponseEntity<Map> response = restTemplate.postForEntity(tokenUrl, request, Map.class);

            if (response.getStatusCode() == HttpStatus.OK && response.getBody() != null) {
                Map<String, Object> body = response.getBody();

                KeycloakTokenResponse tokenResponse = KeycloakTokenResponse.builder()
                    .accessToken((String) body.get("access_token"))
                    .refreshToken((String) body.get("refresh_token"))
                    .tokenType((String) body.get("token_type"))
                    .expiresIn(((Number) body.get("expires_in")).intValue())
                    .refreshExpiresIn(((Number) body.get("refresh_expires_in")).intValue())
                    .build();

                log.info("Authentification réussie pour : {}", LogSafe.of(email));
                return tokenResponse;
            } else {
                throw new RuntimeException("Authentication with the identity provider failed");
            }

        } catch (HttpClientErrorException.Unauthorized e) {
            log.error("Échec d'authentification pour {} : credentials invalides", LogSafe.of(email));
            throw new RuntimeException("Invalid email or password");

        } catch (HttpClientErrorException e) {
            if (e.getResponseBodyAsString().contains("Account is not fully set up")) {
                log.warn("Compte pas encore prêt pour : {}", LogSafe.of(email));
                throw new AccountNotReady();
            }
            log.error("Erreur HTTP lors de l'authentification : {}", e.getMessage());
            throw new RuntimeException("Authentication error: " + e.getMessage());

        } catch (Exception e) {
            log.error("Erreur lors de l'authentification Keycloak : {}", e.getMessage());
            throw new RuntimeException("Authentication error");
        }
    }

    /**
     * Session d'une personne qui s'est connectée sans mot de passe (passkey vérifiée par le backend) : le client du backend
     * demande à Keycloak des jetons à son nom, par l'échange de jetons (« impersonation » directe). Keycloak ne l'admet que
     * pour ce client, qui a la permission d'agir pour les comptes du realm (keycloak/scripts/passkey-sessions.sh).
     */
    public KeycloakTokenResponse impersonate(String keycloakUserId) {
        String tokenUrl = keycloakUrl + "/realms/" + realm + "/protocol/openid-connect/token";

        MultiValueMap<String, String> params = new LinkedMultiValueMap<>();
        params.add("grant_type", "urn:ietf:params:oauth:grant-type:token-exchange");
        params.add("client_id", clientId);
        params.add("client_secret", clientSecret);
        params.add("requested_subject", keycloakUserId);
        params.add("requested_token_type", "urn:ietf:params:oauth:token-type:refresh_token");

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_FORM_URLENCODED);

        try {
            @SuppressWarnings("rawtypes")
            ResponseEntity<Map> response = restTemplate.postForEntity(tokenUrl, new HttpEntity<>(params, headers), Map.class);
            if (response.getStatusCode() == HttpStatus.OK && response.getBody() != null) {
                @SuppressWarnings("unchecked")
                Map<String, Object> body = response.getBody();
                Object refreshExpires = body.get("refresh_expires_in");
                return KeycloakTokenResponse.builder()
                    .accessToken((String) body.get("access_token"))
                    .refreshToken((String) body.get("refresh_token"))
                    .tokenType((String) body.get("token_type"))
                    .expiresIn(((Number) body.get("expires_in")).intValue())
                    .refreshExpiresIn(refreshExpires instanceof Number n ? n.intValue() : 0)
                    .build();
            }
            throw new RuntimeException("The account service did not open a session");
        } catch (HttpClientErrorException e) {
            log.error("Échange de jetons refusé par Keycloak : {}", e.getStatusCode());
            throw new RuntimeException("The account service did not open a session");
        }
    }

    /**
     * Rafraîchit un token d'accès
     *
     * @param refreshToken Token de rafraîchissement
     * @return Nouveau token d'accès
     */
    public KeycloakTokenResponse refreshToken(String refreshToken) {
        log.info("Rafraîchissement du token d'accès via Keycloak");

        String tokenUrl = keycloakUrl + "/realms/" + realm + "/protocol/openid-connect/token";

        MultiValueMap<String, String> params = new LinkedMultiValueMap<>();
        params.add("grant_type", "refresh_token");
        params.add("refresh_token", refreshToken);
        params.add("client_id", clientId);
        params.add("client_secret", clientSecret);

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_FORM_URLENCODED);

        HttpEntity<MultiValueMap<String, String>> request = new HttpEntity<>(params, headers);

        try {
            @SuppressWarnings("rawtypes")
            ResponseEntity<Map> response = restTemplate.postForEntity(tokenUrl, request, Map.class);

            if (response.getStatusCode() == HttpStatus.OK && response.getBody() != null) {
                @SuppressWarnings("unchecked")
                Map<String, Object> body = response.getBody();

                return KeycloakTokenResponse.builder()
                    .accessToken((String) body.get("access_token"))
                    .refreshToken((String) body.get("refresh_token"))
                    .tokenType((String) body.get("token_type"))
                    .expiresIn(((Number) body.get("expires_in")).intValue())
                    .refreshExpiresIn(((Number) body.get("refresh_expires_in")).intValue())
                    .build();
            } else {
                throw new RuntimeException("Token refresh failed");
            }

        } catch (Exception e) {
            log.error("Erreur lors du rafraîchissement du token : {}", e.getMessage());
            throw new RuntimeException("Invalid refresh token");
        }
    }

    /**
     * Révoque un token (logout)
     *
     * @param refreshToken Token à révoquer
     */
    public void revokeToken(String refreshToken) {
        log.info("Révocation du token Keycloak");

        String logoutUrl = keycloakUrl + "/realms/" + realm + "/protocol/openid-connect/logout";

        MultiValueMap<String, String> params = new LinkedMultiValueMap<>();
        params.add("client_id", clientId);
        params.add("client_secret", clientSecret);
        params.add("refresh_token", refreshToken);

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_FORM_URLENCODED);

        HttpEntity<MultiValueMap<String, String>> request = new HttpEntity<>(params, headers);

        try {
            restTemplate.postForEntity(logoutUrl, request, Void.class);
            log.info("Token révoqué avec succès");

        } catch (Exception e) {
            log.error("Erreur lors de la révocation du token : {}", e.getMessage());
            // Ne pas lever d'exception, car le token peut déjà être expiré
        }
    }
}
