package com.taskforce.tf_api.modules.billing.stripe;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * Un abonnement Stripe, tel que le service le relit au moment d'un événement : l'état d'à présent, quel que soit l'ordre
 * dans lequel Stripe livre ses événements.
 *
 * @param periodStart le début de la période en cours, que la dernière facture couvre
 * @param periodEnd   sa fin : le prochain renouvellement, si l'abonnement se renouvelle
 * @param cancelAt    la fin prévue d'un abonnement résilié, s'il en a une
 * @param endedAt     la fin d'un abonnement arrêté
 * @param metadata    ce que le Checkout y a écrit : l'équipe ({@link #ORGANIZATION}), ou la personne et le nom de l'équipe
 *                    à créer ({@link #OWNER}, {@link #TEAM})
 * @param interval    la période de son prix, au mois ou à l'année ; vide si Stripe en dit une autre
 */
public record StripeSubscription(
    String id,
    String customerId,
    String status,
    boolean cancelAtPeriodEnd,
    Instant cancelAt,
    Instant endedAt,
    Instant periodStart,
    Instant periodEnd,
    int quantity,
    String priceId,
    Map<String, String> metadata,
    BillingInterval interval
) {

    /** Un abonnement dont la période n'est pas lue. */
    public StripeSubscription(String id, String customerId, String status, boolean cancelAtPeriodEnd, Instant cancelAt,
                              Instant endedAt, Instant periodStart, Instant periodEnd, int quantity, String priceId,
                              Map<String, String> metadata) {
        this(id, customerId, status, cancelAtPeriodEnd, cancelAt, endedAt, periodStart, periodEnd, quantity, priceId,
            metadata, null);
    }

    /** L'équipe qui paie, quand elle existait au Checkout : son identifiant public. */
    public static final String ORGANIZATION = "tf_organization";
    /** La personne qui crée son équipe en payant : l'identifiant de son compte. */
    public static final String OWNER = "tf_owner";
    /** Le nom de l'équipe à créer. */
    public static final String TEAM = "tf_team";

    /**
     * L'abonnement d'une réponse de Stripe. Les dates de la période sont sur l'abonnement jusqu'à la version d'API
     * 2025-03-31, sur son article depuis : les deux se lisent. Vide si la réponse n'en est pas un.
     */
    public static Optional<StripeSubscription> from(JsonNode json) {
        if (json == null || !"subscription".equals(json.path("object").asText()) || text(json, "id") == null) {
            return Optional.empty();
        }
        JsonNode item = json.path("items").path("data").path(0);
        Map<String, String> metadata = new LinkedHashMap<>();
        json.path("metadata").fields().forEachRemaining(entry -> {
            if (entry.getValue().isTextual()) {
                metadata.put(entry.getKey(), entry.getValue().asText());
            }
        });
        return Optional.of(new StripeSubscription(
            text(json, "id"),
            customer(json.path("customer")),
            text(json, "status"),
            json.path("cancel_at_period_end").asBoolean(false),
            instant(json, "cancel_at"),
            instant(json, "ended_at"),
            first(instant(item, "current_period_start"), instant(json, "current_period_start")),
            first(instant(item, "current_period_end"), instant(json, "current_period_end")),
            item.path("quantity").asInt(0),
            text(item.path("price"), "id"),
            Map.copyOf(metadata),
            interval(item.path("price").path("recurring"))));
    }

    /** La période d'un prix récurrent, une fois par mois ou par an ; une autre n'est pas celle d'une offre d'équipe. */
    private static BillingInterval interval(JsonNode recurring) {
        if (recurring.path("interval_count").asInt(1) != 1) {
            return null;
        }
        return switch (recurring.path("interval").asText("")) {
            case "month" -> BillingInterval.MONTH;
            case "year" -> BillingInterval.YEAR;
            default -> null;
        };
    }

    /** Le client : son identifiant, ou l'objet entier quand la réponse l'a développé. */
    private static String customer(JsonNode customer) {
        return customer.isObject() ? text(customer, "id") : (customer.isTextual() ? customer.asText() : null);
    }

    private static Instant first(Instant value, Instant otherwise) {
        return value != null ? value : otherwise;
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.isTextual() && !value.asText().isBlank() ? value.asText() : null;
    }

    /** Un instant de Stripe : des secondes depuis l'époque Unix. */
    private static Instant instant(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.canConvertToLong() && value.asLong() > 0 ? Instant.ofEpochSecond(value.asLong()) : null;
    }

    /** Le nom d'une donnée écrite par le Checkout, s'il y en a une. */
    public String meta(String key) {
        String value = metadata.get(key);
        return value == null || value.isBlank() ? null : value.strip();
    }
}
