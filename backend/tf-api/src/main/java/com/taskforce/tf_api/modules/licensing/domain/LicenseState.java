package com.taskforce.tf_api.modules.licensing.domain;

/** Ce que la licence du poste vaut, pour l'app desktop. */
public enum LicenseState {
    /** Aucune licence pour ce compte sur ce poste : l'usage seul, gratuit. */
    FREE,
    /** La licence vaut. */
    ACTIVE,
    /** La licence vaut, et l'offre finit dans moins de 14 jours : l'app prévient. */
    ENDING,
    /** La licence n'a pas été renouvelée (pas de réseau) : 14 jours de grâce, avec un bandeau. */
    GRACE,
    /** La licence ne vaut plus : l'offre est finie, ou la grâce passée. */
    EXPIRED,
    /** L'horloge du poste recule de plus d'un jour sous la dernière heure vue : l'app demande de la remettre à l'heure. */
    CLOCK
}
