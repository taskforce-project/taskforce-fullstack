package com.taskforce.tf_api.core.cloud;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Properties;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.config.YamlPropertiesFactoryBean;
import org.springframework.core.io.ClassPathResource;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.LoggerContext;
import ch.qos.logback.classic.PatternLayout;
import ch.qos.logback.classic.spi.LoggingEvent;
import ch.qos.logback.core.util.OptionHelper;

/**
 * Le journal du service en ligne ne désigne personne (R159 sur #569, M2) : le motif de {@code application-cloud.yml},
 * appliqué par Logback comme au démarrage, sur les lignes que le backend et ses bibliothèques écrivent.
 */
@DisplayName("Profil cloud — ni adresse e-mail ni adresse IP d'une personne dans le journal")
class CloudLogPatternTest {

    private final LoggerContext context = new LoggerContext();
    private final PatternLayout layout = new PatternLayout();

    @BeforeEach
    void readThePattern() throws Exception {
        // Spring Boot donne le motif à Logback par cette propriété, et Logback y résout ses variables.
        context.putProperty("CONSOLE_LOG_PATTERN", cloud("logging.pattern.console"));
        layout.setContext(context);
        layout.setPattern(OptionHelper.substVars("${CONSOLE_LOG_PATTERN}", context));
        layout.start();
        assertThat(context.getStatusManager().getCopyOfStatusList()).allMatch(status -> status.getEffectiveLevel() == 0);
    }

    private static String cloud(String property) {
        YamlPropertiesFactoryBean yaml = new YamlPropertiesFactoryBean();
        yaml.setResources(new ClassPathResource("application-cloud.yml"));
        Properties properties = yaml.getObject();
        return properties == null ? "" : properties.getProperty(property, "");
    }

    private String written(String message, Throwable thrown, Object... values) {
        Logger logger = context.getLogger("com.taskforce");
        return layout.doLayout(new LoggingEvent(CloudLogPatternTest.class.getName(), logger, Level.INFO, message, thrown, values));
    }

    @Test
    @DisplayName("une adresse e-mail s'écrit [e-mail], quel que soit ce qui l'entoure")
    void an_email_address_is_not_written() {
        assertThat(written("Connexion réussie pour : {}", null, "ada.lovelace+test@example.com"))
            .contains(" INFO  - Connexion réussie pour : [e-mail]").doesNotContain("ada").doesNotContain("example.com");
        for (String line : List.of(
            "[client] user=ada@example.com source=window : TypeError",
            "550 5.1.1 <ada@example.com>: Recipient address rejected",
            "{\"email\":\"ada@example.com\",\"name\":\"x\"}",
            "GET http://keycloak:8080/admin/realms/taskforce-prod/users?username=ada%40example.com&exact=true",
            "GET /users?email=ada%2Btest%40example.com",
            "Key (email)=(ada@example.com) already exists.",
            "from ada@example.com to ada@sub.example.co.uk.")) {
            assertThat(written(line, null)).as(line).contains("[e-mail]").doesNotContain("ada").doesNotContain("example");
        }
    }

    @Test
    @DisplayName("ni dans une exception, ni dans ce qui l'a causée")
    void nor_in_an_exception() {
        String line = written("Échec de l'envoi", new IllegalStateException("Cannot send to ada@example.com",
            new IllegalArgumentException("Invalid address: <ada@example.com>")));

        assertThat(line).contains("IllegalStateException: Cannot send to [e-mail]")
            .contains("Caused by: java.lang.IllegalArgumentException: Invalid address: <[e-mail]>")
            .contains("at com.taskforce.tf_api.core.cloud.CloudLogPatternTest").doesNotContain("ada@");
    }

    @Test
    @DisplayName("l'adresse IP d'un client s'écrit [ip]")
    void the_address_of_a_client_is_not_written() {
        assertThat(written("Rate limit dépassé — ip={} path={} profile={} retryAfter={}s", null, "203.0.113.7", "/api/auth/login", "AUTH_STRICT", 42))
            .contains("ip=[ip] path=/api/auth/login profile=AUTH_STRICT retryAfter=42s");
        assertThat(written("Rate limit dépassé — ip={} path={}", null, "2001:db8::7", "/api/auth/login"))
            .contains("ip=[ip] path=/api/auth/login").doesNotContain("2001");
    }

    @Test
    @DisplayName("le reste s'écrit tel quel, et un long texte sans adresse ne coûte rien")
    void everything_else_is_written_as_it_is() {
        String line = "Compte 12 purgé : 1 workspace(s) transféré(s), 100 % en 3 ms, zip=abc, http://keycloak:8080/realms/taskforce-prod";
        assertThat(written(line, null)).endsWith(" INFO  - " + line + System.lineSeparator());

        long started = System.nanoTime();
        written("x".repeat(200_000) + " " + "a%".repeat(100_000), null);
        assertThat(System.nanoTime() - started).isLessThan(2_000_000_000L);
    }

    @Test
    @DisplayName("aucun second journal dans le conteneur")
    void there_is_no_log_file() {
        assertThat(cloud("logging.file.name")).isEmpty();
    }
}
