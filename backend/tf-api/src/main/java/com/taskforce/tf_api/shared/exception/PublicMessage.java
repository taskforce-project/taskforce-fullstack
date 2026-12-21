package com.taskforce.tf_api.shared.exception;

import jakarta.ws.rs.ProcessingException;
import jakarta.ws.rs.WebApplicationException;

/**
 * Le texte d'une erreur qu'une route renvoie à l'écran : celui que TaskForce a écrit pour la personne. Le texte d'une
 * bibliothèque (base de données, client HTTP, Keycloak) ne lui dit rien : il reste au journal, et elle lit un texte
 * général.
 */
public final class PublicMessage {

    private PublicMessage() {
    }

    public static String of(Exception e) {
        // Le client de Keycloak : il n'a pas répondu, ou a refusé l'appel (KeycloakConfig.httpClient).
        if (e instanceof ProcessingException || e instanceof WebApplicationException) {
            return GlobalExceptionHandler.IDENTITY_SERVICE_DOWN;
        }
        // Écrit par TaskForce : une RuntimeException simple, ou une exception de l'application (BusinessException…).
        boolean written = e.getClass() == RuntimeException.class || e.getClass().getName().startsWith("com.taskforce.");
        String message = e.getMessage();
        return written && message != null && !message.isBlank() ? message : GlobalExceptionHandler.UNEXPECTED_ERROR;
    }
}
