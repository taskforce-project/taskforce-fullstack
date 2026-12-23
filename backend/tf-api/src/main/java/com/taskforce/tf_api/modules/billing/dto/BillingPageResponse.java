package com.taskforce.tf_api.modules.billing.dto;

/**
 * Une page de Stripe que l'app ouvre dans le navigateur : le paiement, ou le portail client. Refusée, la réponse n'a pas
 * de page, et dit pourquoi pour que l'app y réponde : le nom d'un refus ({@code TeamBilling.Refusal}).
 *
 * @param url     la page, quand elle s'ouvre
 * @param refusal pourquoi elle ne s'ouvre pas, sinon
 */
public record BillingPageResponse(String url, String refusal) {

    public static BillingPageResponse page(String url) {
        return new BillingPageResponse(url, null);
    }

    public static BillingPageResponse refused(String refusal) {
        return new BillingPageResponse(null, refusal);
    }
}
