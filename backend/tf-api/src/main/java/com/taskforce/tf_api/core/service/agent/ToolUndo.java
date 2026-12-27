package com.taskforce.tf_api.core.service.agent;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Ce qu'un outil de Cortex qui crée garde pour se défaire : ce qu'il a créé, qu'il dit pendant qu'il s'exécute
 * ({@link #keep}), et que le noyau garde au dossier de la réponse, au résultat de l'outil ({@code undo}). « Undo » le
 * relit là ({@link CortexUndo}), jamais dans la phrase de l'outil : un texte du modèle y passe, et pourrait y nommer
 * autre chose. Hors d'un appel du noyau, rien n'est gardé.
 */
public final class ToolUndo {

    private static final ThreadLocal<Map<String, Object>> CURRENT = new ThreadLocal<>();

    private ToolUndo() {
    }

    /** L'outil a créé ce que {@code key} désigne : « Undo » le retrouvera par cette valeur. */
    public static void keep(String key, Object value) {
        Map<String, Object> current = CURRENT.get();
        if (current != null && value != null) {
            current.put(key, value);
        }
    }

    /** L'appel d'un outil ; puis {@code after} reçoit ce qu'il a gardé, ou {@code null}, même quand il échoue. */
    public static <T> T during(Supplier<T> call, Consumer<Map<String, Object>> after) {
        Map<String, Object> outer = CURRENT.get();
        Map<String, Object> mine = new LinkedHashMap<>();
        CURRENT.set(mine);
        try {
            return call.get();
        } finally {
            if (outer == null) {
                CURRENT.remove();
            } else {
                CURRENT.set(outer);
            }
            after.accept(mine.isEmpty() ? null : Map.copyOf(mine));
        }
    }
}
