package com.taskforce.tf_api.core.harness.rules;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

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
    @ParameterizedTest(name = "{0} : {2}")
    @CsvSource(delimiter = '|', nullValues = "-", value = {
        "pas d'arguments             | -                                        | false",
        "des arguments vides         | ' '                                      | false",
        "des arguments ordinaires    | {\"title\": \"Deploy\", \"count\": 3}      | false",
        "une valeur                  | {\"title\": \"TOKEN\"}                     | true",
        "un corps JSON dans un texte | {\"body\": \"{\\\"a\\\": \\\"Done.\\\\nTOKEN\\\"}\"} | true",
        "un texte qui n'est pas JSON | not json: TOKEN                          | true",
        "pas JSON, et sans secret    | {not json                                | false",
    })
    void the_text_as_it_came(String label, String arguments, boolean secret) {
        assertThat(ArgumentSecrets.inJson(arguments == null ? null : arguments.replace("TOKEN", TOKEN))).isEqualTo(secret);
    }
}
