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
    /**
     * La licence n'a pas été renouvelée, la grâce est passée, et l'offre court encore : l'app a été hors ligne trop
     * longtemps pour la garder. Se connecter la fait revenir.
     */
    LAPSED,
    /** L'offre est finie : sa date de fin est passée. */
    EXPIRED,
    /**
     * Le service ne rend plus de licence à ce compte alors que l'offre qu'il avait sur ce poste n'est pas finie, ou n'a pas
     * de fin : la personne n'est plus dans une offre d'équipe sur ce poste. L'app ne dit pas pourquoi, elle ne le sait pas.
     */
    LEFT,
    /**
     * L'horloge du poste est en retard de plus d'un jour sur la dernière heure vue. Fausse, la remettre à l'heure suffit ;
     * juste (elle avançait quand l'heure a été vue), rouvrir l'app en ligne : la licence neuve repart de l'heure du service.
     */
    CLOCK
}
