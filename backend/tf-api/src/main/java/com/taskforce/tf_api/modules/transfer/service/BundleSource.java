package com.taskforce.tf_api.modules.transfer.service;

import com.taskforce.tf_api.shared.exception.BusinessException;

/**
 * D'où vient un fichier de projet ou d'espace, selon la personne qui l'importe : le niveau des textes qu'il apporte en
 * dépend (ADR-032). Un fichier se modifie à la main, ou vient de quelqu'un d'autre : sans la réponse d'une personne,
 * tout ce qu'il apporte est un contenu du dehors, quoi qu'il dise de ses textes ({@link ImportedLevels}).
 */
public enum BundleSource {

    /** De quelqu'un d'autre, ou sans réponse : chaque texte compte comme importé, quoi que dise le fichier. */
    SOMEONE_ELSE("someone-else"),

    /** De son propre TaskForce, selon la personne qui l'importe : les niveaux du fichier sont gardés. */
    MINE("mine"),

    /**
     * Le transfert direct entre la webapp et l'app desktop, par la session de l'app : la personne y tire ses propres
     * données, et rien ne passe par un fichier entre ses mains. Les niveaux sont gardés.
     */
    TRANSFER("transfer");

    public static final String NOT_AN_ANSWER = "Say where the file comes from: mine, or someone-else.";
    public static final String NO_PERSON = "Only a person can say that a file comes from their own TaskForce.";

    private final String answer;

    BundleSource(String answer) {
        this.answer = answer;
    }

    /**
     * La réponse que porte une demande d'import ({@code from}) : sans réponse, le fichier vient de quelqu'un d'autre.
     * Rien n'est coché d'avance qui affaiblisse.
     */
    public static BundleSource answered(String from) {
        if (from == null || from.isBlank() || SOMEONE_ELSE.answer.equals(from)) {
            return SOMEONE_ELSE;
        }
        if (MINE.answer.equals(from)) {
            return MINE;
        }
        throw new BusinessException(NOT_AN_ANSWER);
    }

    /** La réponse telle que le journal la garde. */
    public String answer() {
        return answer;
    }

    /** Les niveaux du fichier sont gardés : la personne dit qu'il vient de son propre TaskForce. */
    boolean keepsLevels() {
        return this != SOMEONE_ELSE;
    }
}
