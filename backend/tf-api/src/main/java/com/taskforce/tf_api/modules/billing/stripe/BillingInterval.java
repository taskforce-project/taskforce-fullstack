package com.taskforce.tf_api.modules.billing.stripe;

import com.fasterxml.jackson.databind.JsonNode;

/** La période d'un abonnement d'équipe, celle de son prix : chaque mois, ou chaque année. */
public enum BillingInterval {
    MONTH,
    YEAR;

    /** La période d'un prix récurrent de Stripe ({@code recurring}) ; une autre que tous les mois ou tous les ans, vide. */
    public static BillingInterval of(JsonNode recurring) {
        if (recurring == null || recurring.path("interval_count").asInt(1) != 1) {
            return null;
        }
        return switch (recurring.path("interval").asText("")) {
            case "month" -> MONTH;
            case "year" -> YEAR;
            default -> null;
        };
    }
}
