package com.taskforce.tf_api.core.service.agent;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Le seul passage des écritures de Cortex (V142) : chaque appel d'un outil de Cortex, dans le code de l'API, passe par
 * {@link AgentService#cortexWrites}, qui pose le niveau de ce que la réponse a lu. Les essais d'{@code AgentServiceTest}
 * vérifient ce niveau à chaque entrée (la boucle, l'accord d'une carte, la reprise d'une question) ; celui-ci trouve un
 * appel qui y échapperait. Cortex sans personne, par {@code ask_cortex}, écrit pour un agent ({@code throughMcp}) : un
 * contenu du dehors, quel que soit ce niveau.
 */
@DisplayName("Le seul passage des écritures de Cortex (V142)")
class CortexWritesPassageTest {

    private static final Path MAIN = Path.of("src/main/java");
    /** Un appel d'outil : {@code perform} ou {@code execute}, avec le contexte de l'agent en dernier argument. */
    private static final Pattern CALL = Pattern.compile("\\.(perform|execute)\\(([^()]|\\([^()]*\\))*,\\s*(ctx|context|agentContext)\\)");
    /** Les appels qui ne sont pas des écritures de Cortex, et pourquoi. */
    private static final Map<String, String> ELSEWHERE = Map.of(
        "McpActionService.java", "la console : la personne lance elle-même l'outil d'un serveur connecté, avec ses arguments ; "
            + "rien ne s'écrit dans TaskForce",
        "McpImportService.java", "l'import d'un projet, que la personne lance : chaque issue qu'il crée garde l'outil d'où "
            + "elle vient, un contenu du dehors");

    @Test
    @DisplayName("chaque appel d'un outil de Cortex passe par cortexWrites")
    void every_tool_call_goes_through_the_one_passage() throws IOException {
        List<String> escaped = new ArrayList<>();
        int passed = 0;
        try (Stream<Path> files = Files.walk(MAIN)) {
            for (Path file : files.filter(path -> path.toString().endsWith(".java")).toList()) {
                String name = file.getFileName().toString();
                List<String> lines = Files.readAllLines(file);
                for (int i = 0; i < lines.size(); i++) {
                    if (!CALL.matcher(lines.get(i)).find()) continue;
                    if (lines.get(i).contains("cortexWrites(")) passed++;
                    else if (!ELSEWHERE.containsKey(name)) escaped.add(name + ":" + (i + 1) + "  " + lines.get(i).strip());
                }
            }
        }
        assertThat(escaped).as("des appels d'outil hors de AgentService.cortexWrites").isEmpty();
        // L'accord d'une carte et la boucle, qui reprend aussi une question : un geste ou un outil, chacun.
        assertThat(passed).isEqualTo(4);
    }
}
