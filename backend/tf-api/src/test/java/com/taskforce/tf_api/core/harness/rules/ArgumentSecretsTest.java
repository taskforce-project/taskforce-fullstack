package com.taskforce.tf_api.core.harness.rules;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/** Le fait {@code secret} des arguments d'un appel, côté serveur : en entier, puis texte par texte (R159 de #565, F3). */
@DisplayName("Les arguments d'un appel, lus en entier puis texte par texte")
class ArgumentSecretsTest {

    private static final String TOKEN = "ghp_" + "x".repeat(36);
    private final ObjectMapper json = new ObjectMapper();

    private JsonNode tree(Object value) {
        return json.valueToTree(value);
    }

    @Test
    @DisplayName("pas d'arguments, pas de secret")
    void nothing_to_read() {
        assertThat(ArgumentSecrets.in(null)).isFalse();
        assertThat(ArgumentSecrets.in(json.missingNode())).isFalse();
        assertThat(ArgumentSecrets.in(json.nullNode())).isFalse();
        assertThat(ArgumentSecrets.in(tree(Map.of("title", "Deploy", "count", 3, "draft", true)))).isFalse();
    }

    @Test
    @DisplayName("un texte à toute profondeur, dans un objet ou un tableau, et un nom d'argument")
    void every_text_at_any_depth() {
        assertThat(ArgumentSecrets.in(tree(Map.of("note", "token " + TOKEN)))).isTrue();
        assertThat(ArgumentSecrets.in(tree(Map.of("items", List.of(Map.of("lines", List.of("ok", "use " + TOKEN))))))).isTrue();
        assertThat(ArgumentSecrets.in(tree(Map.of(TOKEN, 1)))).isTrue();
        assertThat(ArgumentSecrets.in(tree(List.of("a", List.of("b", TOKEN))))).isTrue();
        assertThat(ArgumentSecrets.in(json.getNodeFactory().textNode(TOKEN))).isTrue();
    }

    @Test
    @DisplayName("chaque texte se lit aussi seul, une valeur comme un nom : un corps JSON, que les arguments entiers n'ouvrent pas")
    void each_text_alone() {
        String body = "{\"text\": \"Done.\\n" + TOKEN + "\"}";

        assertThat(SecretScan.in(tree(Map.of("body", body)).toString())).isFalse();
        assertThat(ArgumentSecrets.in(tree(Map.of("body", body)))).isTrue();
        assertThat(ArgumentSecrets.in(tree(Map.of("items", List.of(Map.of(body, 1)))))).isTrue();
        assertThat(ArgumentSecrets.in(tree(Map.of("body", body.replace(TOKEN, "all good"))))).isFalse();
    }
}
