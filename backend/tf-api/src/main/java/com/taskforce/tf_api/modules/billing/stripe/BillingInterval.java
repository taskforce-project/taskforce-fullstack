package com.taskforce.tf_api.modules.billing.stripe;

/** La période d'un abonnement d'équipe : 12 € HT par personne et par mois, ou 120 € HT par an (le CEO). */
public enum BillingInterval {
    MONTH,
    YEAR
}
