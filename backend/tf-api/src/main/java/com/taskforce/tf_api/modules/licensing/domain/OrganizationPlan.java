package com.taskforce.tf_api.modules.licensing.domain;

/** L'offre d'une organisation, telle que la licence de ses membres la montre. */
public enum OrganizationPlan {
    /** L'essai, sans carte : attribué à la main en attendant le paiement en ligne. */
    TRIAL,
    /** Attribuée à la main, sans paiement : le pilote. */
    GRANTED,
    /** Payée par un abonnement. */
    TEAM
}
