package com.taskforce.tf_api.modules.transfer.service;

import java.util.HashSet;
import java.util.Set;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

/**
 * Le niveau des textes qu'un fichier de projet ou d'espace apporte (ADR-032, V142), posé ligne par ligne avant qu'elle
 * soit recréée.
 *
 * <ul>
 *   <li>Un fichier de quelqu'un d'autre, ou sans réponse ({@link BundleSource#SOMEONE_ELSE}) : tout est du dehors, quoi
 *   que dise le fichier. Chaque issue porte la marque d'un import ({@code imported_from} : celle du fichier, sinon
 *   {@value #FROM_A_FILE}), qui vaut pour son texte, son fil, sa checklist et son historique ; le projet, les lignes de
 *   checklist et les notes prennent {@code TEXT}. Rien ne dit à tort qu'un agent a écrit un texte : les marques que le
 *   fichier pose restent, aucune n'est ajoutée.</li>
 *   <li>Un fichier que la personne dit sien ({@link BundleSource#MINE}) : ses niveaux sont gardés. Un niveau absent ou
 *   illisible (un fichier d'avant V142) compte comme un texte du dehors : {@code TEXT} pour une colonne de niveau, la
 *   marque d'un import pour une issue dont le texte ou un commentaire ne dit pas le sien.</li>
 * </ul>
 *
 * <p>Dans tous les cas, l'id du run qui a écrit un texte ne voyage pas : il ne vaut que pour les missions de l'instance
 * qui l'a posé, et une mission d'ici qui porterait le même id lirait sinon ce texte comme le sien. Le texte garde sa
 * marque et compte comme du dehors pour toutes les missions.</p>
 */
final class ImportedLevels {

    /** La marque d'une issue venue d'un fichier qui ne dit pas d'où elle vient ({@code issues.imported_from}). */
    static final String FROM_A_FILE = "a TaskForce project file";

    private static final Set<String> LEVELS = Set.of("PEOPLE", "TITLES", "TEXT");
    private static final String TEXT = "TEXT";
    private static final int IMPORTED_FROM_MAX = 64;

    private final BundleSource source;
    /** Les issues du fichier (ses identifiants) dont un commentaire ne dit pas son niveau. */
    private final Set<Long> unreadThreads = new HashSet<>();

    /**
     * @param tables les tables du fichier de projet ({@code project.json}), lues une fois pour les commentaires
     */
    ImportedLevels(BundleSource source, JsonNode tables) {
        this.source = source;
        for (JsonNode comment : tables.path("issue_comments")) {
            if (!comment.path("written_by_agent").isBoolean() && comment.path("issue_id").canConvertToLong()) {
                unreadThreads.add(comment.get("issue_id").asLong());
            }
        }
    }

    /**
     * Pose les niveaux d'une ligne de la table {@code table}.
     *
     * @param oldId l'identifiant de la ligne dans le fichier, ou {@code null}
     */
    void apply(String table, ObjectNode row, Long oldId) {
        switch (table) {
            case "projects" -> level(row, "origin");
            case "issues" -> issue(row, oldId);
            case "issue_comments" -> {
                row.putNull("written_by_run_id");
                if (!row.path("written_by_agent").isBoolean()) row.remove("written_by_agent");
            }
            case "issue_checklist_items" -> {
                row.putNull("written_by_run_id");
                // La mission qui a coché la ligne non plus (V143), mais la marque d'un agent reste (V144) : un fichier d'avant
                // la dit par la mission. Ce qu'une personne a décoché reste, s'il se lit.
                boolean byAgent = row.path("is_done").asBoolean(false) && (row.path("checked_by_agent").asBoolean(false)
                    || row.path("checked_by_run_id").canConvertToLong());
                row.put("checked_by_agent", byAgent);
                row.putNull("checked_by_run_id");
                if (!row.path("unchecked_by_person").isBoolean()) row.remove("unchecked_by_person");
                level(row, "origin");
            }
            default -> {
            }
        }
    }

    /**
     * Pose le niveau d'une note du Brain OS d'un fichier d'espace. Il ne descend jamais sous ce que le remplissage de
     * V142 aurait posé sur la même ligne : une note importée d'un outil ({@code metadata.source}) ou rédigée par un
     * modèle autrement que par l'ingestion ({@code metadata.generatedBy}) compte {@code TEXT}.
     */
    void note(ObjectNode row) {
        level(row, "origin");
        JsonNode metadata = row.path("metadata");
        JsonNode generatedBy = metadata.path("generatedBy");
        if (metadata.hasNonNull("source")
                || (!generatedBy.isMissingNode() && !generatedBy.isNull() && !"ingestion-auto".equals(generatedBy.asText()))) {
            row.put("origin", TEXT);
        }
    }

    private void issue(ObjectNode row, Long oldId) {
        row.putNull("text_written_by_run_id");
        boolean unread = false;
        for (String mark : new String[] {"written_by_agent", "text_from_titles"}) {
            if (!row.path(mark).isBoolean()) {
                row.remove(mark);
                unread = true;
            }
        }
        unread |= oldId != null && unreadThreads.contains(oldId);
        JsonNode spec = row.get("spec_draft_origin");
        if (spec != null && !spec.isNull() && (!source.keepsLevels() || !readable(spec))) {
            row.put("spec_draft_origin", TEXT);
        }
        JsonNode imported = row.get("imported_from");
        String mark = imported != null && imported.isTextual() ? imported.asText().strip() : "";
        if (!mark.isEmpty()) {
            row.put("imported_from", mark.length() > IMPORTED_FROM_MAX ? mark.substring(0, IMPORTED_FROM_MAX) : mark);
        } else if (!source.keepsLevels() || unread || (imported != null && !imported.isNull())) {
            row.put("imported_from", FROM_A_FILE);
        }
    }

    private void level(ObjectNode row, String column) {
        if (!source.keepsLevels() || !readable(row.get(column))) {
            row.put(column, TEXT);
        }
    }

    private static boolean readable(JsonNode level) {
        return level != null && level.isTextual() && LEVELS.contains(level.asText());
    }
}
