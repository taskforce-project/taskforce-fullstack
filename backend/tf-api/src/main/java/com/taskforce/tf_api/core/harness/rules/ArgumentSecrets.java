package com.taskforce.tf_api.core.harness.rules;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Map;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * Le fait {@code secret} des arguments d'un appel d'outil, côté serveur (les outils de Cortex, le MCP de TaskForce) : les
 * arguments en entier, puis chacun de leurs textes, noms et valeurs, à toute profondeur, lu un par un comme le runner lit
 * l'entrée d'un outil ({@code inputCarriesSecret}, taskforce-runner/src/harness/facts.ts ; les cas {@code arguments} de
 * contracts/rules/layer-cases.json). Le serveur et le runner voient ainsi les mêmes
 * secrets dans les mêmes arguments (R159 de #565, troisième tour, F3).
 *
 * <p>Hors du moteur compilé en JavaScript : il lit du JSON avec Jackson, et le runner a sa propre lecture.</p>
 */
public final class ArgumentSecrets {

    /**
     * Ce qu'un dossier garde à la place d'un texte qui porte un secret : la marque du runner ({@code WITHHELD},
     * taskforce-runner/src/harness/facts.ts).
     */
    public static final String WITHHELD = "[TaskForce withheld this text: it carries a secret]";

    private static final ObjectMapper JSON = new ObjectMapper();

    private ArgumentSecrets() {
    }

    /**
     * Vrai quand les arguments d'un appel portent un secret : leur texte tel qu'il est arrivé, puis lu en JSON quand il se
     * lit ({@link #in}).
     */
    public static boolean inJson(String arguments) {
        if (arguments == null || arguments.isBlank()) {
            return false;
        }
        if (SecretScan.in(arguments)) {
            return true;
        }
        try {
            return in(JSON.readTree(arguments));
        } catch (JsonProcessingException e) {
            return false;
        }
    }

    /** Vrai quand les arguments, lus en entier puis texte par texte, portent un secret d'un format reconnu. */
    public static boolean in(JsonNode arguments) {
        if (arguments == null || arguments.isMissingNode() || arguments.isNull()) {
            return false;
        }
        if (SecretScan.in(arguments.toString())) {
            return true;
        }
        Deque<JsonNode> next = new ArrayDeque<>();
        next.push(arguments);
        while (!next.isEmpty()) {
            JsonNode node = next.pop();
            if (node.isTextual()) {
                if (SecretScan.in(node.textValue())) {
                    return true;
                }
            } else if (node.isObject()) {
                for (Map.Entry<String, JsonNode> argument : node.properties()) {
                    if (SecretScan.in(argument.getKey())) {
                        return true;
                    }
                    next.push(argument.getValue());
                }
            } else {
                // Les éléments d'un tableau ; un nombre ou un booléen ne porte pas de texte.
                node.forEach(next::push);
            }
        }
        return false;
    }
}
