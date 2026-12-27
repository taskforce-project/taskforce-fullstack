package com.taskforce.tf_api.modules.billing.stripe;

import java.util.Optional;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * Un prix Stripe, tel que le service le relit pour dire à l'app ce que coûte un siège : son montant par siège dans la plus
 * petite unité de sa devise (des centimes), sa devise, sa période, et la façon dont la TVA s'y ajoute.
 *
 * @param unitAmount   le montant d'un siège, en centimes ; vide pour un prix par paliers
 * @param interval     la période, au mois ou à l'année ; vide pour une autre
 * @param billingScheme {@code per_unit} pour un prix par siège, {@code tiered} par paliers
 * @param usageType    {@code licensed} pour une quantité choisie, {@code metered} pour un usage mesuré
 * @param taxBehavior  {@code exclusive} (la TVA s'ajoute), {@code inclusive} (elle est dedans), ou {@code unspecified}
 */
public record StripePrice(
    String id,
    boolean active,
    String currency,
    Long unitAmount,
    BillingInterval interval,
    String billingScheme,
    String usageType,
    String taxBehavior
) {

    /** Le prix d'une réponse de Stripe ; vide si elle n'en est pas un. */
    public static Optional<StripePrice> from(JsonNode json) {
        if (json == null || !"price".equals(json.path("object").asText()) || json.path("id").asText("").isBlank()) {
            return Optional.empty();
        }
        JsonNode recurring = json.path("recurring");
        JsonNode amount = json.path("unit_amount");
        return Optional.of(new StripePrice(
            json.path("id").asText(),
            json.path("active").asBoolean(false),
            json.path("currency").asText(""),
            amount.canConvertToLong() ? amount.asLong() : null,
            BillingInterval.of(recurring),
            json.path("billing_scheme").asText(""),
            recurring.path("usage_type").asText(""),
            json.path("tax_behavior").asText("")));
    }
}
