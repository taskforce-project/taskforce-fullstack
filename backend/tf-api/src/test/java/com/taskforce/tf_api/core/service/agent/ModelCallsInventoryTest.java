package com.taskforce.tf_api.core.service.agent;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * L'inventaire des appels au modèle (V142) : un texte qu'un modèle rédige depuis un contenu du dehors en est un, et une
 * mission qui le lit doit le savoir. Chaque classe qui appelle le modèle dit ici comment ce qu'il écrit garde son
 * niveau, ou pourquoi elle n'en a pas besoin. Une classe qui appelle le modèle sans y être fait échouer l'essai : il
 * faut d'abord la ranger.
 */
@DisplayName("L'inventaire des appels au modèle (V142)")
class ModelCallsInventoryTest {

    private static final Path MAIN = Path.of("src/main/java");
    /** Un appel au modèle par le client de TaskForce. */
    private static final Pattern CALL = Pattern.compile("\\.(chatCompletion|rawChat|rawChatWithModel)\\(|\\.chat\\([^)]");
    /** Le client lui-même, et son interface. */
    private static final Set<String> CLIENT = Set.of("LlmClient.java", "AiGatewayClient.java");

    /** Ce que le modèle écrit garde le niveau de ce qu'il a lu. */
    private static final Map<String, String> MARKED = Map.ofEntries(
        Map.entry("IssueAiService.java", "la spec : son brouillon garde le pire niveau de l'issue et des notes lues, que "
            + "l'approbation donne à la note, à la description et à la checklist"),
        Map.entry("BrainIngestionService.java", "la synthèse d'un cycle : la note prend le pire niveau de ses entrées"),
        Map.entry("TrialAgentLoop.java", "l'agent à l'essai : ce qu'il écrit est d'un agent, pour sa mission"),
        Map.entry("McpImportService.java", "un import : chaque issue garde l'outil d'où elle vient"),
        Map.entry("AgentService.java", "Cortex : ses écritures prennent le niveau de ce que sa réponse a lu (cortexWrites), "
            + "et la conversation le garde avec sa réponse"),
        Map.entry("AiConversationService.java", "le résumé d'une conversation garde le pire niveau de ce qu'il condense"),
        Map.entry("DecisionService.java", "le brief d'une analyse garde le pire niveau des notes et du projet lus, que "
            + "l'issue d'une priorité acceptée prend"),
        Map.entry("SmartAssignService.java", "ses raisons ne s'écrivent nulle part ; smart_assign les rend à une mission sur "
            + "sa propre issue, comme un contenu du dehors quand l'issue ou son projet en porte un"));

    /** Seuls les mots de personnes entrent dans l'appel, ou ce que le modèle écrit ne parvient à aucune mission. */
    private static final Map<String, String> UNMARKED = Map.ofEntries(
        Map.entry("RuleDraftService.java", "une règle : seuls les mots de la personne, des noms de personnes et la clé d'un "
            + "projet dont un agent a écrit le nom entrent dans l'appel, et elle valide la règle ; si un nom de projet, une "
            + "note ou une issue entre aussi dans l'appel, la règle prend leur niveau"),
        Map.entry("AnalyticsService.java", "les analyses d'un espace : montrées à la personne ; workspace_kpis ne rend que des "
            + "nombres"),
        Map.entry("ChartSpecService.java", "un graphique : montré à la personne, aucun outil ne le rend"),
        Map.entry("SkillSuggestionService.java", "les compétences suggérées d'un membre : son profil, qu'aucun outil d'une "
            + "mission ne lit"));

    @Test
    @DisplayName("chaque classe qui appelle le modèle est rangée, et chaque classe rangée l'appelle encore")
    void every_model_call_is_accounted_for() throws IOException {
        Set<String> calling = new TreeSet<>();
        try (Stream<Path> files = Files.walk(MAIN)) {
            for (Path file : files.filter(path -> path.toString().endsWith(".java")).toList()) {
                String name = file.getFileName().toString();
                if (!CLIENT.contains(name) && CALL.matcher(Files.readString(file)).find()) calling.add(name);
            }
        }
        Set<String> listed = new TreeSet<>(MARKED.keySet());
        listed.addAll(UNMARKED.keySet());
        assertThat(MARKED.keySet()).doesNotContainAnyElementsOf(UNMARKED.keySet());
        assertThat(calling).as("les classes qui appellent le modèle").containsExactlyInAnyOrderElementsOf(listed);
        assertThat(MARKED.values()).allSatisfy(why -> assertThat(why).isNotBlank());
        assertThat(UNMARKED.values()).allSatisfy(why -> assertThat(why).isNotBlank());
    }
}
