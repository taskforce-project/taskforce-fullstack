package com.taskforce.tf_api.core.service.agent;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * L'inventaire des appels au modèle (V142) : un texte qu'un modèle rédige depuis un contenu du dehors en est un, et une
 * mission qui le lit doit le savoir. Chaque classe qui appelle le modèle dit ici comment ce qu'il écrit garde son
 * niveau, ou pourquoi elle n'en a pas besoin, et combien de fois elle l'appelle. Une classe qui appelle le modèle sans y
 * être, ou un appel de plus dans une classe rangée, fait échouer l'essai : il faut d'abord le ranger, et redire pourquoi
 * ce qu'il écrit garde son niveau.
 */
@DisplayName("L'inventaire des appels au modèle (V142)")
class ModelCallsInventoryTest {

    private static final Path MAIN = Path.of("src/main/java");
    /** Un appel au modèle par le client de TaskForce, ou une référence à l'une de ses méthodes. */
    private static final Pattern CALL = Pattern.compile(
        "\\.(chatCompletion|rawChat|rawChatWithModel)\\(|\\.chat\\([^)]|::(chatCompletion|rawChat|rawChatWithModel|chat)\\b");
    /** Le client lui-même, et son interface. */
    private static final Set<String> CLIENT = Set.of("LlmClient.java", "AiGatewayClient.java");

    /** Une classe rangée : combien de fois elle appelle le modèle, et pourquoi ce qu'il écrit garde son niveau. */
    private record Listed(int calls, String why) {
    }

    private static Listed listed(int calls, String why) {
        return new Listed(calls, why);
    }

    /** Ce que le modèle écrit garde le niveau de ce qu'il a lu. */
    private static final Map<String, Listed> MARKED = Map.ofEntries(
        Map.entry("IssueAiService.java", listed(1,
            "la spec : son brouillon garde le pire niveau de l'issue et des notes lues, que l'approbation donne à "
            + "la note, à la description et à la checklist")),
        Map.entry("BrainIngestionService.java", listed(1,
            "la synthèse d'un cycle : la note prend le pire niveau de ses entrées")),
        Map.entry("TrialAgentLoop.java", listed(1,
            "l'agent à l'essai : ce qu'il écrit est d'un agent, pour sa mission")),
        Map.entry("McpImportService.java", listed(1,
            "un import : chaque issue garde l'outil d'où elle vient")),
        Map.entry("AgentService.java", listed(5,
            "Cortex : ses écritures prennent le niveau de ce que sa réponse a lu (cortexWrites), et la conversation "
            + "le garde avec sa réponse")),
        Map.entry("AiConversationService.java", listed(2,
            "le résumé d'une conversation garde le pire niveau de ce qu'il condense")),
        Map.entry("DecisionService.java", listed(1,
            "le brief d'une analyse garde le pire niveau des notes et du projet lus, que l'issue d'une priorité "
            + "acceptée prend")),
        Map.entry("SmartAssignService.java", listed(1,
            "ses raisons ne s'écrivent nulle part ; smart_assign les rend à une mission sur sa propre issue, comme un "
            + "contenu du dehors quand l'issue ou son projet en porte un")));

    /** Seuls les mots de personnes entrent dans l'appel, ou ce que le modèle écrit ne parvient à aucune mission. */
    private static final Map<String, Listed> UNMARKED = Map.ofEntries(
        Map.entry("RuleDraftService.java", listed(1,
            "une règle : seuls les mots de la personne, des noms de personnes et la clé d'un projet dont un agent a "
            + "écrit le nom entrent dans l'appel, et elle valide la règle ; si un nom de projet, une note ou une "
            + "issue entre aussi dans l'appel, la règle prend leur niveau")),
        Map.entry("AnalyticsService.java", listed(1,
            "les analyses d'un espace : montrées à la personne ; workspace_kpis ne rend que des nombres")),
        Map.entry("ChartSpecService.java", listed(1,
            "un graphique : montré à la personne, aucun outil ne le rend")),
        Map.entry("SkillSuggestionService.java", listed(1,
            "les compétences suggérées d'un membre : son profil, qu'aucun outil d'une mission ne lit")));

    @Test
    @DisplayName("chaque appel au modèle est rangé, classe par classe, et chaque classe rangée l'appelle encore autant")
    void every_model_call_is_accounted_for() throws IOException {
        Map<String, Integer> calling = new TreeMap<>();
        try (Stream<Path> files = Files.walk(MAIN)) {
            for (Path file : files.filter(path -> path.toString().endsWith(".java")).toList()) {
                String name = file.getFileName().toString();
                long calls = CLIENT.contains(name) ? 0 : CALL.matcher(Files.readString(file)).results().count();
                if (calls > 0) calling.merge(name, (int) calls, Integer::sum);
            }
        }
        Map<String, Integer> listed = new TreeMap<>();
        MARKED.forEach((name, entry) -> listed.put(name, entry.calls()));
        UNMARKED.forEach((name, entry) -> listed.put(name, entry.calls()));
        assertThat(MARKED.keySet()).doesNotContainAnyElementsOf(UNMARKED.keySet());
        assertThat(calling).as("les appels au modèle, par classe").isEqualTo(listed);
        assertThat(MARKED.values()).allSatisfy(entry -> assertThat(entry.why()).isNotBlank());
        assertThat(UNMARKED.values()).allSatisfy(entry -> assertThat(entry.why()).isNotBlank());
    }
}
