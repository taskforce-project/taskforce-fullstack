package com.taskforce.tf_api.core.harness.rules;

import java.util.ArrayDeque;
import java.util.Deque;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * Le fait {@code secret} des arguments d'un appel d'outil, côté serveur (les outils de Cortex, le MCP de TaskForce) : les
 * arguments en entier, puis chacun de leurs textes, à toute profondeur, lu un par un comme le runner lit l'entrée d'un
 * outil ({@code inputCarriesSecret}, taskforce-runner/src/harness/facts.ts). Le serveur et le runner voient ainsi les mêmes
 * secrets dans les mêmes arguments (R159 de #565, troisième tour, F3).
 *
 * <p>Hors du moteur compilé en JavaScript : il lit du JSON avec Jackson, et le runner a sa propre lecture.</p>
 */
public final class ArgumentSecrets {

    private ArgumentSecrets() {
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
            } else if (node.isContainerNode()) {
                // Les valeurs d'un objet, les éléments d'un tableau ; un nombre ou un booléen ne porte pas de texte.
                node.forEach(next::push);
            }
        }
        return false;
    }
}
