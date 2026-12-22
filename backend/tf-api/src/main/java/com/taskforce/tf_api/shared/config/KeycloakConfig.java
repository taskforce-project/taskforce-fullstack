package com.taskforce.tf_api.shared.config;

import java.util.concurrent.TimeUnit;

import jakarta.ws.rs.client.Client;

import org.jboss.resteasy.client.jaxrs.ResteasyClientBuilder;
import org.keycloak.OAuth2Constants;
import org.keycloak.admin.client.ClientBuilderWrapper;
import org.keycloak.admin.client.JacksonProvider;
import org.keycloak.admin.client.Keycloak;
import org.keycloak.admin.client.KeycloakBuilder;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;

import lombok.extern.slf4j.Slf4j;

/**
 * Le client d'administration de Keycloak : créer, lire, modifier et supprimer les comptes des personnes.
 */
@Slf4j
@Configuration
public class KeycloakConfig {

    /** Le royaume de l'administrateur de Keycloak. */
    private static final String MASTER = "master";

    /** Le mot de passe de l'administrateur nommé : lu seulement quand il y en a un. */
    private static final String ADMIN_PASSWORD = "keycloak.admin.password";

    /**
     * Sans administrateur nommé ({@code keycloak.admin.username} vide, le profil {@code cloud}) : le compte de service du
     * client du backend, dans le royaume des comptes. Son seul rôle, {@code manage-users}
     * (keycloak/realms/prod/taskforce-prod-realm.json), lui ouvre les comptes et rien d'autre : ni les réglages du royaume, ni
     * ses clients, ni {@code master}.
     *
     * <p>Sinon, l'administrateur de Keycloak : une instance auto-hébergée s'en sert aussi pour créer les clients des
     * runners ({@code RunnerProvisioningService}). Son mot de passe ({@code keycloak.admin.password}) n'est lu que
     * dans ce cas : le profil {@code cloud} n'en donne aucun, pas même vide.</p>
     *
     * <p>Rien ne joint Keycloak avant le premier appel.</p>
     */
    @Bean
    public Keycloak keycloakAdminClient(
        @Value("${keycloak.url}") String serverUrl,
        @Value("${keycloak.realm}") String realm,
        @Value("${keycloak.client-id}") String clientId,
        @Value("${keycloak.client-secret}") String clientSecret,
        @Value("${keycloak.admin.username}") String adminUsername,
        Environment environment,
        @Value("${keycloak.admin.client-id:admin-cli}") String adminClientId
    ) {
        KeycloakBuilder keycloak = KeycloakBuilder.builder().serverUrl(serverUrl).resteasyClient(httpClient());
        if (adminUsername.isBlank()) {
            log.info("Keycloak ({}) : comptes du royaume {} gérés par le compte de service de {}", serverUrl, realm, clientId);
            return keycloak.realm(realm)
                .grantType(OAuth2Constants.CLIENT_CREDENTIALS)
                .clientId(clientId)
                .clientSecret(clientSecret)
                .build();
        }
        log.info("Keycloak ({}) : comptes du royaume {} gérés par son administrateur", serverUrl, realm);
        return keycloak.realm(MASTER)
            .clientId(adminClientId)
            .username(adminUsername)
            .password(environment.getRequiredProperty(ADMIN_PASSWORD))
            .build();
    }

    /**
     * Le client HTTP de l'administration de Keycloak, celui de sa bibliothèque avec des délais. Au-delà de dix secondes l'appel
     * échoue : un Keycloak qui ne répond plus retiendrait la demande, et l'adresse qu'elle tient (OtpService).
     */
    public static Client httpClient() {
        return ((ResteasyClientBuilder) ClientBuilderWrapper.create(null, false))
                .connectionCheckoutTimeout(10, TimeUnit.SECONDS) // les dix connexions sont prises
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(10, TimeUnit.SECONDS)
                .register(JacksonProvider.class, 100)
                .build();
    }
}
