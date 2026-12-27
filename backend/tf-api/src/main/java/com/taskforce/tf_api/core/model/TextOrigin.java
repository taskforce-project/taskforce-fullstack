package com.taskforce.tf_api.core.model;

import java.util.Collection;
import java.util.Objects;

/**
 * D'où vient un texte qu'un agent lit par TaskForce (ADR-032, V142), du moins sûr au plus sûr : {@link #TEXT}, un texte
 * qu'un agent a écrit, qu'un import a apporté, ou qu'un modèle a rédigé depuis un tel texte ; {@link #TITLES}, un texte
 * qu'un modèle a rédigé depuis des titres ou des noms seuls, dont l'un était marqué ; {@link #PEOPLE}, un texte de
 * personnes. Un texte écrit par plusieurs prend le pire de ses auteurs ({@link #worst}), et son niveau ne descend jamais :
 * une personne qui le modifie garde la marque. Seul le serveur le pose, jamais un champ du client.
 */
public enum TextOrigin {
    PEOPLE,
    TITLES,
    TEXT;

    /** Le pire des deux : celui qui demande le plus de prudence à qui lit. */
    public TextOrigin worst(TextOrigin other) {
        return other == null || other.ordinal() <= ordinal() ? this : other;
    }

    /** Le pire de tous, {@link #PEOPLE} pour aucun. */
    public static TextOrigin worst(Collection<TextOrigin> origins) {
        return origins.stream().filter(Objects::nonNull).reduce(PEOPLE, TextOrigin::worst);
    }

    /**
     * Un niveau gardé en mots (au dossier d'une réponse, dans une conversation) : {@link #TEXT} quand il manque ou ne se
     * lit pas, une provenance inconnue comptant comme marquée.
     */
    public static TextOrigin kept(String level) {
        for (TextOrigin origin : values()) {
            if (origin.name().equals(level)) return origin;
        }
        return TEXT;
    }

    /** Un texte entier du dehors : marqué en entier, ou d'un niveau inconnu. */
    public static boolean whole(TextOrigin level) {
        return level == null || level == TEXT;
    }

    /** Un contenu du dehors, entier ou par ses titres. */
    public boolean marked() {
        return this != PEOPLE;
    }

    /**
     * Ce que vaut le titre seul d'un texte de ce niveau, lu sans le reste (une liste d'issues, la note d'un cycle) : un
     * titre marqué donne l'état léger, jamais le texte entier.
     */
    public TextOrigin titleOnly() {
        return this == PEOPLE ? PEOPLE : TITLES;
    }

    /** Ce qu'un titre ou un nom du dehors montre de lui quand il compte comme un titre seul : ses premiers caractères. */
    public static final int TITLE_SHOWN = 120;

    /**
     * Un titre ou un nom de niveau {@code level}, tel qu'un agent le lit seul, sans le reste de son texte : entier quand des
     * personnes l'ont écrit ; coupé à {@link #TITLE_SHOWN} caractères sinon, avec des points de suite, pour qu'un titre du
     * dehors reste un titre. Un niveau inconnu compte comme marqué.
     */
    public static String titleShown(TextOrigin level, String title) {
        if (level == PEOPLE || title == null || title.codePointCount(0, title.length()) <= TITLE_SHOWN) return title;
        return title.substring(0, title.offsetByCodePoints(0, TITLE_SHOWN)) + "\u2026";
    }

    /**
     * Le run gardé à côté de la marque d'un texte qui vient d'être écrit, son niveau d'avant ({@code before}) et son run
     * d'avant ({@code run}) donnés : la mission qui écrit ({@code writer}), si le texte n'avait pas de marque ou ne portait
     * que la sienne ; sinon aucun, et le texte compte comme un contenu du dehors pour toutes les missions, la sienne
     * comprise. Une personne, ou un agent hors d'une mission ({@code writer} nul), n'en laisse aucun : la mission ne relit
     * plus seulement ce qu'elle a écrit.
     */
    public static Long runAfter(TextOrigin before, Long run, Long writer) {
        if (writer == null) return null;
        if (before == null || !before.marked()) return writer;
        return writer.equals(run) ? run : null;
    }
}
