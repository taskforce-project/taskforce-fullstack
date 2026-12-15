package com.taskforce.tf_api.shared.config;

import java.util.concurrent.TimeUnit;

import jakarta.ws.rs.client.Client;
import lombok.Getter;
import lombok.extern.slf4j.Slf4j;
import org.jboss.resteasy.client.jaxrs.ResteasyClientBuilder;
import org.keycloak.admin.client.ClientBuilderWrapper;
import org.keycloak.admin.client.JacksonProvider;
import org.keycloak.admin.client.Keycloak;
import org.keycloak.admin.client.KeycloakBuilder;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Configuration Keycloak Admin Client
 * Permet de gérer les utilisateurs programmatiquement (création, modification, envoi d'emails, etc.)
 */
@Slf4j
@Getter
@Configuration
public class KeycloakConfig {

    @Value("${keycloak.url}")
    private String serverUrl;

    @Value("${keycloak.realm}")
    private String realm;

    @Value("${keycloak.client-id}")
    private String clientId;

    @Value("${keycloak.client-secret}")
    private String clientSecret;

    @Value("${keycloak.admin.username}")
    private String adminUsername;

    @Value("${keycloak.admin.password}")
    private String adminPassword;

    /**
     * Bean Keycloak Admin Client
     * Utilisé pour administrer Keycloak (création d'utilisateurs, envoi d'emails, etc.)
     */
    @Bean
    public Keycloak keycloakAdminClient() {
        log.info("Initializing Keycloak Admin Client - Server: {}, Realm: {}", serverUrl, realm);

        return KeycloakBuilder.builder()
                .serverUrl(serverUrl)
                .realm("master") // On se connecte au realm master pour administrer
                .clientId("admin-cli") // Client par défaut pour l'admin
                .username(adminUsername)
                .password(adminPassword)
                .resteasyClient(httpClient())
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
