package com.taskforce.tf_api.modules.licensing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.when;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.DesktopSessionService;
import com.taskforce.tf_api.modules.licensing.domain.Organization;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationMember;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationPlan;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;
import com.taskforce.tf_api.modules.licensing.dto.DesktopLicenseResponse;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationMemberRepository;

@ExtendWith(MockitoExtension.class)
@DisplayName("LicenseIssuer : la licence de l'organisation du compte, signée pour le poste de la session")
class LicenseIssuerTest {

    private static final String TOKEN = "tfa_" + "a".repeat(43);
    private static final Instant NOW = Instant.parse("2026-12-07T10:00:00Z");
    private static final UUID ORG = UUID.fromString("0f8fad5b-d9cb-469f-a165-70867728950e");

    @Mock private DesktopSessionService sessions;
    @Mock private UserRepository users;
    @Mock private OrganizationMemberRepository members;

    private KeyPair service;
    private User ada;

    @BeforeEach
    void setUp() throws Exception {
        service = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        ada = User.builder().id(1L).keycloakId("kc-ada").email("ada@example.com").isActive(true).build();
    }

    private LicenseIssuer issuer(boolean withKey) {
        String key = withKey ? Base64.getEncoder().encodeToString(service.getPrivate().getEncoded()) : "";
        return new LicenseIssuer(sessions, users, members, new LicenseSigningKey(key, ""), Clock.fixed(NOW, ZoneOffset.UTC));
    }

    private void member(OrganizationPlan plan, LocalDateTime paidUntil) {
        member(Organization.builder().id(7L).uuid(ORG).name("Analytical Engines").plan(plan).seats(5).paidUntil(paidUntil)
            .build());
    }

    private void member(Organization organization) {
        when(members.findWithOrganizationByUserId(1L)).thenReturn(Optional.of(
            OrganizationMember.builder().id(3L).organization(organization).user(ada).role(OrganizationRole.OWNER).build()));
    }

    /** Une équipe qui paie par Stripe, telle que les webhooks l'ont écrite. */
    private static Organization paying(String status, LocalDateTime paidUntil, LocalDateTime renewsAt) {
        return Organization.builder().id(7L).uuid(ORG).name("Analytical Engines").plan(OrganizationPlan.TEAM).seats(5)
            .paidUntil(paidUntil).renewsAt(renewsAt).stripeSubscriptionId("sub_1").subscriptionStatus(status)
            .subscriptionInterval("MONTH").build();
    }

    private void signedIn() {
        when(sessions.userOf(TOKEN)).thenReturn(Optional.of(1L));
        when(users.findById(1L)).thenReturn(Optional.of(ada));
    }

    private ObjectNode opened(DesktopLicenseResponse response) {
        // La réponse telle que l'app la reçoit : l'enveloppe, champ pour champ.
        JsonNode envelope = new ObjectMapper().valueToTree(response.license());
        LicenseEnvelope.Opened opened = LicenseEnvelope.open(envelope, List.of(service.getPublic()));
        assertThat(opened.valid()).isTrue();
        return opened.payload();
    }

    private static String sha256(String value) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    @DisplayName("une session qui ne vaut plus ne reçoit rien : l'app demande de se reconnecter")
    void an_ended_session_gets_nothing() {
        when(sessions.userOf(TOKEN)).thenReturn(Optional.empty());

        assertThat(issuer(true).forSession(TOKEN)).isEmpty();
    }

    @Test
    @DisplayName("un compte sans organisation reçoit une réponse sans licence : l'usage seul, gratuit")
    void an_account_without_organization_gets_no_license() {
        signedIn();
        when(members.findWithOrganizationByUserId(1L)).thenReturn(Optional.empty());

        assertThat(issuer(true).forSession(TOKEN)).hasValueSatisfying(response -> {
            assertThat(response.license()).isNull();
            assertThat(response.ended()).isNull();
        });
    }

    @Test
    @DisplayName("une organisation active reçoit sa licence, signée par le service, pour le poste de cette session")
    void an_active_organization_gets_its_license() throws Exception {
        signedIn();
        member(OrganizationPlan.GRANTED, LocalDateTime.of(2027, 3, 31, 0, 0));

        ObjectNode license = opened(issuer(true).forSession(TOKEN).orElseThrow());

        assertThat(license.path("sub").asText()).isEqualTo("kc-ada");
        assertThat(license.has("email")).isFalse();
        assertThat(license.path("org").path("id").asText()).isEqualTo(ORG.toString());
        assertThat(license.path("org").path("name").asText()).isEqualTo("Analytical Engines");
        assertThat(license.path("org").path("role").asText()).isEqualTo("OWNER");
        assertThat(license.path("plan").asText()).isEqualTo("GRANTED");
        assertThat(license.path("seats").asInt()).isEqualTo(5);
        assertThat(license.path("iat").asText()).isEqualTo("2026-12-07T10:00:00Z");
        // 30 jours sans être renouvelée, la fin de l'offre étant plus loin.
        assertThat(license.path("exp").asText()).isEqualTo("2027-01-06T10:00:00Z");
        assertThat(license.path("ends").asText()).isEqualTo("2027-03-31T00:00:00Z");
        assertThat(license.path("device").asText()).isEqualTo(sha256(TOKEN));
    }

    @Test
    @DisplayName("la licence ne dépasse jamais la fin de l'offre")
    void a_license_never_outlives_its_offer() {
        signedIn();
        member(OrganizationPlan.TRIAL, LocalDateTime.of(2026, 12, 17, 0, 0));

        ObjectNode license = opened(issuer(true).forSession(TOKEN).orElseThrow());

        assertThat(license.path("exp").asText()).isEqualTo("2026-12-17T00:00:00Z");
        assertThat(license.path("ends").asText()).isEqualTo("2026-12-17T00:00:00Z");
    }

    @Test
    @DisplayName("un abonnement qui se renouvelle : pas de fin, son renouvellement, et 30 jours même au-delà de la période")
    void a_renewing_subscription_has_no_end() {
        signedIn();
        member(paying("active", LocalDateTime.of(2026, 12, 21, 0, 0), LocalDateTime.of(2026, 12, 14, 0, 0)));

        ObjectNode license = opened(issuer(true).forSession(TOKEN).orElseThrow());

        assertThat(license.path("plan").asText()).isEqualTo("TEAM");
        // Sans « ends », l'app ne prévient de rien : pas d'avis de fin chaque mois avant le renouvellement.
        assertThat(license.has("ends")).isFalse();
        assertThat(license.path("renews").asText()).isEqualTo("2026-12-14T00:00:00Z");
        assertThat(license.path("exp").asText()).isEqualTo("2027-01-06T10:00:00Z");
        assertThat(license.has("payment")).isFalse();
        assertThat(license.path("interval").asText()).isEqualTo("MONTH");
    }

    @Test
    @DisplayName("un abonnement résilié : sa fin, comme une offre donnée, et plus de renouvellement")
    void a_cancelled_subscription_has_its_end() {
        signedIn();
        member(paying("active", LocalDateTime.of(2026, 12, 14, 0, 0), null));

        ObjectNode license = opened(issuer(true).forSession(TOKEN).orElseThrow());

        assertThat(license.path("ends").asText()).isEqualTo("2026-12-14T00:00:00Z");
        assertThat(license.path("exp").asText()).isEqualTo("2026-12-14T00:00:00Z");
        assertThat(license.has("renews")).isFalse();
        assertThat(license.has("payment")).isFalse();
        // Résilié, il court jusqu'à sa fin : la propriétaire le gère encore dans le portail.
        assertThat(license.path("interval").asText()).isEqualTo("MONTH");
    }

    @Test
    @DisplayName("sans abonnement qui court (fini, ou effacé avec la propriétaire), la licence ne dit pas de période")
    void without_a_running_subscription_no_interval() {
        signedIn();
        member(paying("canceled", LocalDateTime.of(2026, 12, 14, 0, 0), null));

        assertThat(opened(issuer(true).forSession(TOKEN).orElseThrow()).has("interval")).isFalse();
    }

    @Test
    @DisplayName("un paiement échoué : la fin de la grâce du paiement, et la licence le dit")
    void a_failed_payment_says_so() {
        signedIn();
        member(paying("past_due", LocalDateTime.of(2026, 12, 15, 0, 0), null));

        ObjectNode license = opened(issuer(true).forSession(TOKEN).orElseThrow());

        assertThat(license.path("ends").asText()).isEqualTo("2026-12-15T00:00:00Z");
        assertThat(license.path("payment").asText()).isEqualTo("failed");
        assertThat(license.has("renews")).isFalse();
    }

    @Test
    @DisplayName("une organisation dont l'offre est finie ne reçoit plus de licence")
    void an_ended_organization_gets_no_license() {
        signedIn();
        member(OrganizationPlan.TRIAL, LocalDateTime.of(2026, 12, 7, 9, 59));

        assertThat(issuer(true).forSession(TOKEN)).hasValueSatisfying(response -> {
            assertThat(response.license()).isNull();
            // L'équipe y est encore, son offre finie : l'app dira qu'elle a fini, et quand.
            assertThat(response.ended()).isEqualTo("2026-12-07T09:59:00Z");
        });
    }

    @Test
    @DisplayName("sans la clé du service, il ne dit rien : ni une licence, ni qu'il n'y en a pas, que l'app effacerait")
    void no_key_says_nothing() {
        LicenseIssuer withoutKey = issuer(false);

        assertThat(withoutKey.canSign()).isFalse();
        assertThat(issuer(true).canSign()).isTrue();
        assertThatThrownBy(() -> withoutKey.forSession(TOKEN)).isInstanceOf(IllegalStateException.class);
    }
}
