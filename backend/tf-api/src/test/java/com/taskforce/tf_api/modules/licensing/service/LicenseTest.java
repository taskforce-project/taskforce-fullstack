package com.taskforce.tf_api.modules.licensing.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.UUID;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationPlan;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;

@DisplayName("License : ce qu'une licence dit, version 1")
class LicenseTest {

    static License license(Instant iat, Instant exp, Instant ends) {
        return new License("kc-ada", UUID.fromString("0f8fad5b-d9cb-469f-a165-70867728950e"), "Analytical",
            OrganizationRole.OWNER, OrganizationPlan.GRANTED, 5, iat, exp, ends, "ab12");
    }

    @Test
    @DisplayName("se relit telle qu'elle a été écrite, instants en UTC")
    void reads_back_what_was_written() {
        License written = license(Instant.parse("2026-12-07T10:00:00Z"), Instant.parse("2027-01-06T10:00:00Z"),
            Instant.parse("2027-03-31T00:00:00Z"));

        ObjectNode json = written.toJson();

        assertThat(json.path("v").asInt()).isEqualTo(1);
        assertThat(json.path("org").path("role").asText()).isEqualTo("OWNER");
        assertThat(json.path("iat").asText()).isEqualTo("2026-12-07T10:00:00Z");
        assertThat(License.from(json)).contains(written);
    }

    @Test
    @DisplayName("une offre sans fin ne porte pas de champ « ends »")
    void an_offer_without_end_has_no_ends() {
        License written = license(Instant.parse("2026-12-07T10:00:00Z"), Instant.parse("2027-01-06T10:00:00Z"), null);

        assertThat(written.toJson().has("ends")).isFalse();
        assertThat(License.from(written.toJson())).contains(written);
    }

    @Test
    @DisplayName("un abonnement qui se renouvelle porte « renews », un paiement échoué « payment », et se relisent")
    void renews_and_payment_read_back() {
        Instant iat = Instant.parse("2026-12-07T10:00:00Z");
        License renewing = new License("kc-ada", null, "Analytical", OrganizationRole.ADMIN, OrganizationPlan.TEAM, 5, iat,
            Instant.parse("2027-01-06T10:00:00Z"), null, "ab12", Instant.parse("2026-12-14T00:00:00Z"), false);
        License unpaid = new License("kc-ada", null, "Analytical", OrganizationRole.ADMIN, OrganizationPlan.TEAM, 5, iat,
            Instant.parse("2026-12-15T00:00:00Z"), Instant.parse("2026-12-15T00:00:00Z"), "ab12", null, true);

        assertThat(renewing.toJson().path("renews").asText()).isEqualTo("2026-12-14T00:00:00Z");
        assertThat(renewing.toJson().has("payment")).isFalse();
        assertThat(License.from(renewing.toJson())).contains(renewing);
        assertThat(unpaid.toJson().path("payment").asText()).isEqualTo("failed");
        assertThat(unpaid.toJson().has("renews")).isFalse();
        assertThat(License.from(unpaid.toJson())).contains(unpaid);
    }

    @Test
    @DisplayName("la période de l'abonnement qui court se relit ; une autre valeur ne se lit pas, et ne fait pas tomber la "
        + "licence")
    void the_interval_reads_back() {
        Instant iat = Instant.parse("2026-12-07T10:00:00Z");
        License yearly = new License("kc-ada", null, "Analytical", OrganizationRole.OWNER, OrganizationPlan.TEAM, 5, iat,
            Instant.parse("2027-01-06T10:00:00Z"), null, "ab12", Instant.parse("2027-12-07T00:00:00Z"), false, "YEAR");

        assertThat(yearly.toJson().path("interval").asText()).isEqualTo("YEAR");
        assertThat(License.from(yearly.toJson())).contains(yearly);
        assertThat(License.from(yearly.toJson().put("interval", "WEEK"))).hasValueSatisfying(license ->
            assertThat(license.interval()).isNull());
        License none = license(iat, Instant.parse("2027-01-06T10:00:00Z"), null);
        assertThat(none.toJson().has("interval")).isFalse();
        assertThat(License.from(none.toJson())).hasValueSatisfying(license -> assertThat(license.interval()).isNull());
    }

    @Test
    @DisplayName("une licence d'avant ces champs se lit sans eux ; mal formés, ils ne font pas tomber la licence")
    void renews_and_payment_are_optional() {
        License before = license(Instant.parse("2026-12-07T10:00:00Z"), Instant.parse("2027-01-06T10:00:00Z"), null);

        assertThat(License.from(before.toJson())).hasValueSatisfying(license -> {
            assertThat(license.renewsAt()).isNull();
            assertThat(license.paymentFailed()).isFalse();
        });
        assertThat(License.from(before.toJson().put("renews", "next month").put("payment", "pending")))
            .contains(before);
    }

    @Test
    @DisplayName("ne porte pas l'adresse de la personne : le compte se dit par son identifiant")
    void carries_no_address() {
        ObjectNode json = license(Instant.parse("2026-12-07T10:00:00Z"), Instant.parse("2027-01-06T10:00:00Z"), null).toJson();

        assertThat(json.has("email")).isFalse();
        assertThat(json.toString()).doesNotContain("@");
    }

    @Test
    @DisplayName("se lit avec des champs qu'elle ne connaît pas, ou sans ce que l'app ne lit pas : le compte, l'id de l'organisation")
    void reads_what_it_needs_and_ignores_the_rest() {
        License written = license(Instant.parse("2026-12-07T10:00:00Z"), Instant.parse("2027-01-06T10:00:00Z"), null);
        ObjectNode later = written.toJson().put("email", "ada@example.com");
        later.putObject("limits").put("projects", 12);
        ((ObjectNode) later.path("org")).put("logo", "https://example.com/logo.png");

        assertThat(License.from(later)).contains(written);

        ObjectNode bare = written.toJson();
        bare.remove("sub");
        ((ObjectNode) bare.path("org")).remove("id");
        assertThat(License.from(bare)).hasValueSatisfying(license -> {
            assertThat(license.subject()).isNull();
            assertThat(license.organizationId()).isNull();
            assertThat(license.organizationName()).isEqualTo("Analytical");
        });
        assertThat(License.from(written.toJson().put("sub", 7))).hasValueSatisfying(license -> assertThat(license.subject()).isNull());
    }

    @Test
    @DisplayName("une autre version, un champ manquant ou mal formé, et elle ne vaut rien")
    void anything_else_is_not_a_license() {
        ObjectNode good = license(Instant.parse("2026-12-07T10:00:00Z"), Instant.parse("2027-01-06T10:00:00Z"), null).toJson();

        assertThat(License.from(null)).isEmpty();
        assertThat(License.from(good.deepCopy().put("v", 2))).isEmpty();
        assertThat(License.from(good.deepCopy().put("plan", "PLATINUM"))).isEmpty();
        assertThat(License.from(good.deepCopy().put("exp", "tomorrow"))).isEmpty();
        assertThat(License.from(good.deepCopy().put("seats", 0))).isEmpty();
        assertThat(License.from(good.deepCopy().put("device", ""))).isEmpty();
        ObjectNode noOrg = good.deepCopy();
        noOrg.remove("org");
        assertThat(License.from(noOrg)).isEmpty();
        ObjectNode noRole = good.deepCopy();
        ((ObjectNode) noRole.path("org")).remove("role");
        assertThat(License.from(noRole)).isEmpty();
        // Une licence qui finirait avant d'avoir été signée.
        assertThat(License.from(good.deepCopy().put("exp", "2026-12-07T09:00:00Z"))).isEmpty();
    }
}
