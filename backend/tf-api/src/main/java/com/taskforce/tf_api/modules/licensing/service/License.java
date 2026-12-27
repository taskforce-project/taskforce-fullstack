package com.taskforce.tf_api.modules.licensing.service;

import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationPlan;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;

/**
 * Ce qu'une licence dit, version 1 : à quel compte elle revient ({@code sub}, son identifiant, sans son adresse), son
 * organisation et son rôle, l'offre et les sièges, quand le service l'a signée ({@code iat}) et jusqu'à quand elle vaut
 * sans être renouvelée ({@code exp}, 30 jours au plus). {@code ends} est la fin de l'offre quand elle en a une (un essai, une attribution
 * à la main, un abonnement résilié ou dont le paiement a échoué) : la licence ne la dépasse pas, et l'app prévient avant.
 * Un abonnement qui se renouvelle n'en a pas : {@code renews} dit alors son prochain renouvellement. {@code payment}
 * vaut {@code failed} quand le dernier paiement a échoué : l'app le dit avec la fin. {@code interval} dit, tant que
 * l'équipe paie par un abonnement Stripe qui court, sa période ({@code MONTH} ou {@code YEAR}) : la propriétaire le gère
 * alors dans le portail, et sans lui elle paie l'équipe. {@code device} est l'empreinte
 * SHA-256 de la session du poste : copiée sur un autre poste, la licence ne vaut pas.
 *
 * <p>Le lecteur est tolérant, pour que le service puisse ajouter un champ sans casser les apps déjà installées : il
 * ignore ce qu'il ne connaît pas, et n'exige que ce que l'app lit (l'offre, les sièges, le nom de l'organisation et le
 * rôle, les instants, le poste). Ce qui changerait le sens d'un champ fera une version 2.</p>
 *
 * <p>Les instants sont en UTC, au format ISO-8601 ({@code 2026-12-07T10:00:00Z}).</p>
 */
public record License(
    String subject,
    UUID organizationId,
    String organizationName,
    OrganizationRole role,
    OrganizationPlan plan,
    int seats,
    Instant issuedAt,
    Instant expiresAt,
    Instant endsAt,
    String device,
    Instant renewsAt,
    boolean paymentFailed,
    String interval
) {

    public static final int VERSION = 1;
    static final String PAYMENT_FAILED = "failed";

    /** Une licence sans abonnement : un essai, une offre donnée à la main. */
    public License(String subject, UUID organizationId, String organizationName, OrganizationRole role,
                   OrganizationPlan plan, int seats, Instant issuedAt, Instant expiresAt, Instant endsAt, String device) {
        this(subject, organizationId, organizationName, role, plan, seats, issuedAt, expiresAt, endsAt, device, null, false);
    }

    /** Une licence d'abonnement dont la période n'est pas dite. */
    public License(String subject, UUID organizationId, String organizationName, OrganizationRole role,
                   OrganizationPlan plan, int seats, Instant issuedAt, Instant expiresAt, Instant endsAt, String device,
                   Instant renewsAt, boolean paymentFailed) {
        this(subject, organizationId, organizationName, role, plan, seats, issuedAt, expiresAt, endsAt, device, renewsAt,
            paymentFailed, null);
    }

    /** Les périodes qu'un abonnement d'équipe peut avoir. */
    private static final Set<String> INTERVALS = Set.of("MONTH", "YEAR");

    /** Le corps signé de la licence. */
    public ObjectNode toJson() {
        ObjectNode json = JsonNodeFactory.instance.objectNode();
        json.put("v", VERSION);
        if (subject != null) {
            json.put("sub", subject);
        }
        ObjectNode org = json.putObject("org");
        if (organizationId != null) {
            org.put("id", organizationId.toString());
        }
        org.put("name", organizationName);
        org.put("role", role.name());
        json.put("plan", plan.name());
        json.put("seats", seats);
        json.put("iat", issuedAt.toString());
        json.put("exp", expiresAt.toString());
        if (endsAt != null) {
            json.put("ends", endsAt.toString());
        }
        if (renewsAt != null) {
            json.put("renews", renewsAt.toString());
        }
        if (paymentFailed) {
            json.put("payment", PAYMENT_FAILED);
        }
        if (interval != null) {
            json.put("interval", interval);
        }
        json.put("device", device);
        return json;
    }

    /**
     * La licence d'un corps signé, si l'app la comprend : une autre version, un champ qu'elle lit manquant ou mal formé, et
     * elle ne vaut rien. Le compte et l'identifiant de l'organisation, qu'elle ne lit pas, peuvent manquer.
     */
    public static Optional<License> from(JsonNode json) {
        if (json == null || !json.isObject() || json.path("v").asInt(-1) != VERSION) {
            return Optional.empty();
        }
        try {
            JsonNode org = json.path("org");
            License license = new License(
                optionalText(json, "sub"),
                optionalUuid(org, "id"),
                text(org, "name"),
                OrganizationRole.valueOf(text(org, "role")),
                OrganizationPlan.valueOf(text(json, "plan")),
                json.path("seats").asInt(0),
                Instant.parse(text(json, "iat")),
                Instant.parse(text(json, "exp")),
                json.hasNonNull("ends") ? Instant.parse(text(json, "ends")) : null,
                text(json, "device"),
                optionalInstant(json, "renews"),
                PAYMENT_FAILED.equals(optionalText(json, "payment")),
                interval(optionalText(json, "interval")));
            return license.seats() > 0 && license.issuedAt().isBefore(license.expiresAt())
                ? Optional.of(license) : Optional.empty();
        } catch (IllegalArgumentException | DateTimeParseException e) {
            return Optional.empty();
        }
    }

    /** La période d'un abonnement, que l'app peut ignorer : une autre valeur ne se lit pas. */
    private static String interval(String value) {
        return value != null && INTERVALS.contains(value) ? value : null;
    }

    private static String optionalText(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.isTextual() && !value.asText().isBlank() ? value.asText() : null;
    }

    /** Un instant que l'app peut ignorer : mal formé, il ne fait pas tomber la licence, il n'est pas lu. */
    private static Instant optionalInstant(JsonNode node, String field) {
        String value = optionalText(node, field);
        try {
            return value == null ? null : Instant.parse(value);
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    private static UUID optionalUuid(JsonNode node, String field) {
        String value = optionalText(node, field);
        try {
            return value == null ? null : UUID.fromString(value);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (!value.isTextual() || value.asText().isBlank()) {
            throw new IllegalArgumentException("The license has no " + field);
        }
        return value.asText();
    }
}
