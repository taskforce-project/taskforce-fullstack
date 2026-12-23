package com.taskforce.tf_api.modules.billing.dto;

import com.taskforce.tf_api.modules.billing.service.TeamPrices;

/**
 * Ce que coûte un siège de l'offre Équipe, tel que Stripe le facture : la devise (ISO 4217, en minuscules, comme Stripe),
 * le prix d'un siège par mois et par an dans la plus petite unité de la devise (des centimes), et la TVA :
 * {@code ADDED} (elle s'ajoute), {@code INCLUDED} (elle est comprise), ou null quand l'app n'en dit rien.
 */
public record BillingPricesResponse(String currency, long monthly, long yearly, String vat) {

    public static BillingPricesResponse of(TeamPrices.Prices prices) {
        return new BillingPricesResponse(prices.currency(), prices.monthly(), prices.yearly(),
            prices.vat() == null ? null : prices.vat().name());
    }
}
