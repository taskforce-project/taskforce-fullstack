package com.taskforce.tf_api.modules.billing.dto;

/** Une page de Stripe que l'app ouvre dans le navigateur : le paiement, ou le portail client. */
public record BillingPageResponse(String url) {
}
