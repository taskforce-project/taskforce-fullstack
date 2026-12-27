package com.taskforce.tf_api.core.service.agent;

import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Supplier;

import com.taskforce.tf_api.core.model.TextOrigin;

/**
 * Ce qu'un outil de lecture de Cortex rend à la réponse, au niveau de son texte (V142) : une note du Brain OS, un projet
 * et sa description. L'outil le dit pendant qu'il s'exécute ({@link #saw}), le noyau le lit après ({@link #during}) : le
 * niveau entre dans ce que la réponse a lu, que ses écritures prennent, et un texte du dehors dans ce que le socle compte.
 * Hors d'un appel du noyau, rien n'est gardé.
 */
public final class ToolReads {

    private static final ThreadLocal<Collector> CURRENT = new ThreadLocal<>();

    private ToolReads() {
    }

    /**
     * Ce qu'un appel a rendu : le pire niveau de ses textes, et d'où vient ce qu'il a rendu du dehors, un texte entier, par
     * les clés de son origine ({@link CortexGate#NOTE_FROM_OUTSIDE}, {@link CortexGate#PROJECT_BY_AGENT}).
     */
    public record Seen(TextOrigin level, Set<String> whence) {
    }

    /** L'outil rend un texte de ce niveau, de cette origine quand c'en est un du dehors ; un niveau inconnu, un texte. */
    public static void saw(String whence, TextOrigin level) {
        Collector current = CURRENT.get();
        if (current == null) {
            return;
        }
        TextOrigin read = level == null ? TextOrigin.TEXT : level;
        current.level = current.level.worst(read);
        if (read == TextOrigin.TEXT) {
            current.whence.add(whence);
        }
    }

    /** L'appel d'un outil ; puis {@code after} reçoit ce qu'il a rendu, même quand il échoue. */
    public static <T> T during(Supplier<T> call, Consumer<Seen> after) {
        Collector outer = CURRENT.get();
        Collector mine = new Collector();
        CURRENT.set(mine);
        try {
            return call.get();
        } finally {
            if (outer == null) {
                CURRENT.remove();
            } else {
                CURRENT.set(outer);
            }
            after.accept(new Seen(mine.level, Collections.unmodifiableSet(mine.whence)));
        }
    }

    private static final class Collector {
        private TextOrigin level = TextOrigin.PEOPLE;
        private final Set<String> whence = new LinkedHashSet<>();
    }
}
