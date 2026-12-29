package com.taskforce.tf_api.core.service.mcpserver;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Le texte d'une erreur que le serveur MCP rend à l'agent (V142) : il ne compte pas comme un texte du dehors, alors il ne
 * porte que des noms qu'une mission a déjà en main, le nom du projet et ses colonnes, des numéros, et ce que l'agent a écrit
 * lui-même. Le serveur rend le message d'une {@code InvalidArgumentException}, d'un refus, d'un introuvable ou d'une
 * {@code BusinessException} tel quel (McpServerService) : une de ces erreurs, partout dans le code, qui se met à porter le
 * titre, la description, le contenu ou le texte d'une chose fait échouer cet essai. Il faut alors compter l'erreur comme un
 * texte du dehors, ou dire ici pourquoi elle n'arrive jamais à un agent.
 *
 * <p>Un garde-fou, pas une preuve : l'essai lit le code qui suit un {@code new} de ces cinq classes. Il ne voit ni leurs
 * sous-classes ({@code QuestionNeeded}, {@code VendorError}...), ni un texte passé par une variable dont le nom ne le dit pas.
 * Une erreur qui rend un texte à l'agent se relit avec le code qui la lève.
 */
@DisplayName("Le texte d'une erreur du serveur MCP ne porte pas de texte du dehors (V142)")
class McpErrorTextsTest {

    private static final Path MAIN = Path.of("src/main/java");
    /** Les erreurs dont le serveur MCP rend le message à l'agent. */
    private static final Pattern ERROR = Pattern.compile(
        "new\\s+(?:\\w+\\.)*(InvalidArgumentException|ForbiddenException|AccessDeniedException|ResourceNotFoundException"
            + "|BusinessException)\\s*\\(");
    /** Un texte qu'une personne, un import ou un agent écrit : titre, description, contenu, corps, texte, résumé. */
    private static final Pattern TEXT = Pattern.compile(
        "\\.(?:get(?:Title|Description|Content|Text|Body|Summary)|title|description|content|text|body|summary)\\(\\)"
            + "|\\b(?:title|description|content|body|summary)\\b");
    /** Les erreurs qui n'arrivent jamais à un agent, et pourquoi. */
    private static final Map<String, String> NEVER_TO_AN_AGENT = Map.of(
        "CortexUndo.java", "le geste Undo d'une personne dans l'assistant : aucun outil du serveur MCP ne l'appelle");

    @Test
    @DisplayName("aucune erreur ne porte le titre, la description, le contenu ou le texte d'une chose")
    void no_error_carries_a_text() throws IOException {
        List<String> found = new ArrayList<>();
        try (Stream<Path> files = Files.walk(MAIN)) {
            for (Path file : files.filter(p -> p.toString().endsWith(".java")).toList()) {
                if (NEVER_TO_AN_AGENT.containsKey(file.getFileName().toString())) continue;
                String source = Files.readString(file);
                Matcher error = ERROR.matcher(source);
                while (error.find()) {
                    String code = codeOf(source, error.end());
                    if (TEXT.matcher(code).find()) found.add(MAIN.relativize(file) + ": " + code.strip());
                }
            }
        }
        assertThat(found).isEmpty();
        assertThat(NEVER_TO_AN_AGENT.values()).allSatisfy(why -> assertThat(why).isNotBlank());
    }

    @Test
    @DisplayName("l'essai voit une erreur qui porte un texte, sans lire ce que disent ses mots")
    void the_check_sees_a_text() {
        String bad = "throw new BusinessException(\"The issue \" + issue.getTitle() + \" is closed.\");";
        String named = "throw new BusinessException(\"There is no column 4 in \" + project.getName() + \".\");";
        String words = "throw new BusinessException(\"The title and the description are too long.\");";
        assertThat(TEXT.matcher(codeOf(bad, bad.indexOf('(') + 1)).find()).isTrue();
        assertThat(TEXT.matcher(codeOf(named, named.indexOf('(') + 1)).find()).isFalse();
        assertThat(TEXT.matcher(codeOf(words, words.indexOf('(') + 1)).find()).isFalse();
    }

    /** Le code des arguments d'une erreur, sans ses chaînes : ce qui s'ajoute aux mots, pas les mots eux-mêmes. */
    private static String codeOf(String source, int from) {
        StringBuilder code = new StringBuilder();
        int depth = 1;
        boolean inString = false;
        for (int i = from; i < source.length() && depth > 0; i++) {
            char c = source.charAt(i);
            if (c == '"' && source.charAt(i - 1) != '\\') {
                inString = !inString;
                continue;
            }
            if (inString) continue;
            if (c == '(') depth++;
            else if (c == ')') depth--;
            if (depth > 0) code.append(c);
        }
        return code.toString();
    }
}
