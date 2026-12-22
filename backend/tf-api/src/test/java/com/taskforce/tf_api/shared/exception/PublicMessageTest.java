package com.taskforce.tf_api.shared.exception;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.stream.Stream;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.web.client.ResourceAccessException;

import jakarta.ws.rs.BadRequestException;
import jakarta.ws.rs.ProcessingException;

@DisplayName("PublicMessage : ce que la personne lit d'une erreur")
class PublicMessageTest {

    private static final String UNEXPECTED = "An unexpected error occurred. Please try again later.";

    @Test
    @DisplayName("un texte écrit par TaskForce passe tel quel")
    void writtenText_isShown() {
        assertThat(PublicMessage.of(new RuntimeException("This email is already in use. Please sign in.")))
            .isEqualTo("This email is already in use. Please sign in.");
        assertThat(PublicMessage.of(new BusinessException("Enter the code from your authenticator app.")))
            .isEqualTo("Enter the code from your authenticator app.");
        assertThat(PublicMessage.of(new ResourceNotFoundException("Workspace not found")))
            .isEqualTo("Workspace not found");
    }

    @Test
    @DisplayName("Keycloak qui ne répond pas, ou refuse l'appel : le service d'identité est indisponible, sans son adresse")
    void identityServiceError_saysItIsDown() {
        assertThat(PublicMessage.of(new ProcessingException(
            "RESTEASY004655: Unable to invoke request: org.apache.http.NoHttpResponseException: keycloak:8080 failed to respond")))
            .isEqualTo("The identity service is unavailable. Please try again later.");
        assertThat(PublicMessage.of(new BadRequestException()))
            .isEqualTo("The identity service is unavailable. Please try again later.");
    }

    static Stream<Exception> notWrittenForThePerson() {
        return Stream.of(
            new DataIntegrityViolationException("could not execute statement [ERROR: duplicate key value violates unique "
                + "constraint \"users_keycloak_id_key\"]; SQL [insert into users (email) values (?)]"),
            new ResourceAccessException("I/O error on POST request for \"http://keycloak:8080/realms/taskforce/protocol/"
                + "openid-connect/token\": Connection refused"),
            new IllegalStateException("Connection pool shut down"),
            new NullPointerException(),
            new RuntimeException((String) null),
            new RuntimeException("   "));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("notWrittenForThePerson")
    @DisplayName("le texte d'une bibliothèque, ou une erreur sans texte, devient le texte général")
    void otherErrors_sayTheGeneralText(Exception error) {
        assertThat(PublicMessage.of(error)).isEqualTo(UNEXPECTED);
    }
}
