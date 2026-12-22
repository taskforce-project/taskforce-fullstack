package com.taskforce.tf_api.core.service;

import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.SocketTimeoutException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.keycloak.admin.client.Keycloak;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.util.ReflectionTestUtils;

import com.taskforce.tf_api.shared.config.KeycloakConfig;
import com.taskforce.tf_api.shared.config.MailConfig;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Un serveur qui accepte la connexion et ne dit plus rien : ce que fait un serveur de courrier ou un Keycloak en panne.
 * L'inscription et le nouveau mot de passe tiennent leur adresse pendant ces deux appels ({@link OtpService}).
 */
@DisplayName("Un serveur muet ne retient pas une demande")
class SilentServerTest {

    @Test
    @DisplayName("le courrier et Keycloak, par son administrateur ou par le compte de service, abandonnent après dix secondes")
    void givesUpAfterTenSeconds() throws Exception {
        // Le système accepte les connexions à la place de ce serveur, qui ne lit ni n'écrit rien. Fermé le premier, il rend la
        // main aux appels encore en attente.
        try (ExecutorService calls = Executors.newFixedThreadPool(3);
             ServerSocket silent = new ServerSocket(0, 10, InetAddress.getLoopbackAddress())) {
            SimpleMailMessage message = new SimpleMailMessage();
            message.setFrom("noreply@example.com");
            message.setTo("ada@example.com");
            JavaMailSender mail = mailTo(silent);
            KeycloakAdminService administrator = keycloakAt(silent, "admin");
            KeycloakAdminService serviceAccount = keycloakAt(silent, "");

            List<Future<?>> waiting = List.of(
                calls.submit(() -> mail.send(message)),
                calls.submit(() -> administrator.emailExists("ada@example.com")),
                calls.submit(() -> serviceAccount.emailExists("ada@example.com")));

            for (Future<?> call : waiting) {
                assertThatThrownBy(() -> call.get(20, TimeUnit.SECONDS))
                    .isInstanceOf(ExecutionException.class)
                    .hasRootCauseInstanceOf(SocketTimeoutException.class);
            }
        }
    }

    private static JavaMailSender mailTo(ServerSocket server) {
        MailConfig config = new MailConfig();
        Map.of("host", "127.0.0.1", "port", server.getLocalPort(), "username", "", "password", "")
            .forEach((field, value) -> ReflectionTestUtils.setField(config, field, value));
        return config.javaMailSender();
    }

    /** Le client du bean : avec un administrateur nommé, ou, sans nom, avec le compte de service du backend. */
    private static KeycloakAdminService keycloakAt(ServerSocket server, String adminUsername) {
        Keycloak client = new KeycloakConfig().keycloakAdminClient("http://127.0.0.1:" + server.getLocalPort(), "taskforce",
            "taskforce-api", "the-secret", adminUsername,
            new MockEnvironment().withProperty("keycloak.admin.password", "admin"), "admin-cli");
        return new KeycloakAdminService(client, "taskforce");
    }
}
