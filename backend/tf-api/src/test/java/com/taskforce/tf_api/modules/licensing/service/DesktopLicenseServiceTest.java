package com.taskforce.tf_api.modules.licensing.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.UUID;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.taskforce.tf_api.modules.licensing.domain.LicenseState;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationPlan;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationRole;
import com.taskforce.tf_api.modules.licensing.dto.LicenseStatusResponse;

@DisplayName("DesktopLicenseService : la licence du poste, vérifiée sans réseau")
class DesktopLicenseServiceTest {

    private static final String DEVICE = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

    @TempDir private Path dir;

    private KeyPair service;
    private Path file;

    @BeforeEach
    void setUp() throws Exception {
        service = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        file = dir.resolve("license.json");
    }

    private static Instant at(String instant) {
        return Instant.parse(instant);
    }

    private static License license(Instant iat, Instant exp, Instant ends, String device) {
        return new License("kc-ada", UUID.fromString("0f8fad5b-d9cb-469f-a165-70867728950e"),
            "Analytical Engines", OrganizationRole.MEMBER, OrganizationPlan.TEAM, 5, iat, exp, ends, device);
    }

    private void write(License license, KeyPair signer) throws Exception {
        Files.writeString(file, LicenseEnvelope.sign(license.toJson(), signer.getPrivate(), signer.getPublic()).toString());
    }

    /** La trace que la coque garde quand le service ne rend plus la licence qu'il rendait. */
    private void writeEnded(License license, KeyPair signer) throws Exception {
        Files.writeString(dir.resolve(DesktopLicenseService.ENDED_FILE),
            LicenseEnvelope.sign(license.toJson(), signer.getPrivate(), signer.getPublic()).toString());
    }

    private String appKeys() {
        return Base64.getEncoder().encodeToString(service.getPublic().getEncoded());
    }

    private LicenseStatusResponse statusAt(String now) {
        return new DesktopLicenseService(file.toString(), DEVICE, appKeys(), Clock.fixed(at(now), ZoneOffset.UTC)).status();
    }

    @Test
    @DisplayName("sans licence, l'usage seul : rien d'autre n'est rempli")
    void without_a_license_it_is_free() {
        assertThat(statusAt("2027-03-01T10:00:00Z")).isEqualTo(LicenseStatusResponse.free());
        assertThat(new DesktopLicenseService("", DEVICE, appKeys(), Clock.systemUTC()).status().state()).isEqualTo(LicenseState.FREE);
    }

    @Test
    @DisplayName("une licence active dit son offre, son organisation, le rôle et les sièges")
    void an_active_license() throws Exception {
        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE), service);

        LicenseStatusResponse status = statusAt("2027-03-02T10:00:00Z");

        assertThat(status.state()).isEqualTo(LicenseState.ACTIVE);
        assertThat(status.plan()).isEqualTo("TEAM");
        assertThat(status.organization()).isEqualTo("Analytical Engines");
        assertThat(status.role()).isEqualTo("MEMBER");
        assertThat(status.seats()).isEqualTo(5);
        assertThat(status.expiresAt()).isEqualTo(LocalDateTime.of(2027, 3, 31, 10, 0));
        assertThat(status.endsAt()).isNull();
        assertThat(status.graceUntil()).isNull();
        assertThat(status.renewsAt()).isNull();
        assertThat(status.paymentFailed()).isFalse();
    }

    @Test
    @DisplayName("un abonnement qui se renouvelle dit son renouvellement, et n'annonce jamais de fin")
    void a_renewing_subscription_is_never_announced() throws Exception {
        write(new License("kc-ada", null, "Analytical Engines", OrganizationRole.OWNER, OrganizationPlan.TEAM, 5,
            at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE, at("2027-03-05T00:00:00Z"), false,
            "MONTH"), service);

        // La veille du renouvellement, et le mois écoulé : actif, sans avis.
        LicenseStatusResponse status = statusAt("2027-03-04T10:00:00Z");
        assertThat(status.state()).isEqualTo(LicenseState.ACTIVE);
        assertThat(status.renewsAt()).isEqualTo(LocalDateTime.of(2027, 3, 5, 0, 0));
        assertThat(status.interval()).isEqualTo("MONTH");
        assertThat(status.endsAt()).isNull();
        assertThat(statusAt("2027-03-30T10:00:00Z").state()).isEqualTo(LicenseState.ACTIVE);
    }

    @Test
    @DisplayName("un paiement échoué s'annonce tout de suite : la fin est dans moins de quatorze jours, et la cause se dit")
    void a_failed_payment_is_announced_at_once() throws Exception {
        write(new License("kc-ada", null, "Analytical Engines", OrganizationRole.OWNER, OrganizationPlan.TEAM, 5,
            at("2027-03-02T10:00:00Z"), at("2027-03-15T00:00:00Z"), at("2027-03-15T00:00:00Z"), DEVICE, null, true), service);

        LicenseStatusResponse status = statusAt("2027-03-02T11:00:00Z");

        assertThat(status.state()).isEqualTo(LicenseState.ENDING);
        assertThat(status.paymentFailed()).isTrue();
        assertThat(status.endsAt()).isEqualTo(LocalDateTime.of(2027, 3, 15, 0, 0));
    }

    @Test
    @DisplayName("copiée sur un autre poste, la licence ne vaut pas : elle porte l'empreinte d'une autre session")
    void a_license_of_another_device_is_free() throws Exception {
        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, "0".repeat(64)), service);

        assertThat(statusAt("2027-03-02T10:00:00Z").state()).isEqualTo(LicenseState.FREE);
        // Sans session (déconnecté), aucune licence ne vaut.
        assertThat(new DesktopLicenseService(file.toString(), "", appKeys(), Clock.fixed(at("2027-03-02T10:00:00Z"), ZoneOffset.UTC))
            .status().state()).isEqualTo(LicenseState.FREE);
    }

    @Test
    @DisplayName("une licence signée par une clé que l'app ne connaît pas, ou une app sans clé, n'ouvrent rien")
    void only_the_keys_of_the_app_open_a_license() throws Exception {
        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE),
            KeyPairGenerator.getInstance("Ed25519").generateKeyPair());
        assertThat(statusAt("2027-03-02T10:00:00Z").state()).isEqualTo(LicenseState.FREE);

        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE), service);
        assertThat(new DesktopLicenseService(file.toString(), DEVICE, "", Clock.fixed(at("2027-03-02T10:00:00Z"), ZoneOffset.UTC))
            .status().state()).isEqualTo(LicenseState.FREE);
    }

    @Test
    @DisplayName("hors ligne depuis le 01/03 : l'équipe jusqu'au 31/03, la grâce jusqu'au 14/04, puis hors ligne trop longtemps")
    void offline_the_license_then_its_grace() throws Exception {
        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE), service);

        assertThat(statusAt("2027-03-31T09:00:00Z").state()).isEqualTo(LicenseState.ACTIVE);
        LicenseStatusResponse grace = statusAt("2027-04-10T10:00:00Z");
        assertThat(grace.state()).isEqualTo(LicenseState.GRACE);
        assertThat(grace.graceUntil()).isEqualTo(LocalDateTime.of(2027, 4, 14, 10, 0));
        assertThat(statusAt("2027-04-14T10:00:00Z").state()).isEqualTo(LicenseState.LAPSED);
    }

    @Test
    @DisplayName("une offre qui court jusqu'au 30/06, licence relue le 01/03 : hors ligne trop longtemps après la grâce, "
        + "et finie le 30/06 seulement")
    void a_plan_not_ended_is_not_told_ended() throws Exception {
        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), at("2027-06-30T00:00:00Z"), DEVICE), service);

        assertThat(statusAt("2027-04-10T10:00:00Z").state()).isEqualTo(LicenseState.GRACE);
        LicenseStatusResponse lapsed = statusAt("2027-04-20T10:00:00Z");
        assertThat(lapsed.state()).isEqualTo(LicenseState.LAPSED);
        assertThat(lapsed.endsAt()).isEqualTo(LocalDateTime.of(2027, 6, 30, 0, 0));
        assertThat(statusAt("2027-06-29T23:00:00Z").state()).isEqualTo(LicenseState.LAPSED);
        assertThat(statusAt("2027-06-30T00:00:00Z").state()).isEqualTo(LicenseState.EXPIRED);
    }

    @Test
    @DisplayName("une offre qui finit le 31/03 s'annonce le 17/03, et finit sans grâce")
    void an_offer_that_ends_is_announced_and_has_no_grace() throws Exception {
        write(license(at("2027-03-10T10:00:00Z"), at("2027-03-31T00:00:00Z"), at("2027-03-31T00:00:00Z"), DEVICE), service);

        assertThat(statusAt("2027-03-16T23:00:00Z").state()).isEqualTo(LicenseState.ACTIVE);
        LicenseStatusResponse ending = statusAt("2027-03-17T00:00:00Z");
        assertThat(ending.state()).isEqualTo(LicenseState.ENDING);
        assertThat(ending.endsAt()).isEqualTo(LocalDateTime.of(2027, 3, 31, 0, 0));
        assertThat(statusAt("2027-04-02T10:00:00Z").state()).isEqualTo(LicenseState.EXPIRED);
    }

    @Test
    @DisplayName("une offre qui finit le 10/04, licence relue le 01/03 : la grâce s'arrête le 10/04, avec l'offre")
    void the_grace_stops_with_the_offer() throws Exception {
        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), at("2027-04-10T00:00:00Z"), DEVICE), service);

        LicenseStatusResponse grace = statusAt("2027-04-05T10:00:00Z");
        assertThat(grace.state()).isEqualTo(LicenseState.GRACE);
        assertThat(grace.graceUntil()).isEqualTo(LocalDateTime.of(2027, 4, 10, 0, 0));
        assertThat(statusAt("2027-04-10T00:00:00Z").state()).isEqualTo(LicenseState.EXPIRED);
        assertThat(statusAt("2027-04-12T10:00:00Z").state()).isEqualTo(LicenseState.EXPIRED);
    }

    @Test
    @DisplayName("une horloge en retard de plus d'un jour sur la dernière heure vue le dit, jusqu'à la remise à l'heure "
        + "ou une licence neuve")
    void a_clock_set_back_asks_to_go_online() throws Exception {
        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE), service);

        assertThat(statusAt("2027-03-20T10:00:00Z").state()).isEqualTo(LicenseState.ACTIVE);
        assertThat(statusAt("2027-03-19T11:00:00Z").state()).isEqualTo(LicenseState.ACTIVE);
        assertThat(statusAt("2027-03-10T10:00:00Z").state()).isEqualTo(LicenseState.CLOCK);
        // Remise à l'heure, elle ne dit plus rien : l'interface relit l'état au retour de la fenêtre.
        assertThat(statusAt("2027-03-20T10:00:00Z").state()).isEqualTo(LicenseState.ACTIVE);
        // Sous l'heure où le service l'a signée, aussi.
        Files.deleteIfExists(dir.resolve(DesktopLicenseService.SEEN_FILE));
        assertThat(statusAt("2027-02-27T10:00:00Z").state()).isEqualTo(LicenseState.CLOCK);
    }

    @Test
    @DisplayName("une licence neuve repart de l'heure du service : une horloge qui a trop avancé un jour ne bloque pas la suite")
    void a_new_license_starts_from_the_service_time() throws Exception {
        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE), service);
        assertThat(statusAt("2030-01-01T10:00:00Z").state()).isEqualTo(LicenseState.LAPSED);

        write(license(at("2027-03-05T10:00:00Z"), at("2027-04-04T10:00:00Z"), null, DEVICE), service);
        assertThat(statusAt("2027-03-05T11:00:00Z").state()).isEqualTo(LicenseState.ACTIVE);
    }

    @Test
    @DisplayName("la dernière heure vue se note dans un fichier que seule la personne lit")
    void the_last_time_seen_is_for_its_owner_only() throws Exception {
        write(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE), service);

        statusAt("2027-03-02T10:00:00Z");

        Path seen = dir.resolve(DesktopLicenseService.SEEN_FILE);
        assertThat(seen).exists();
        Assumptions.assumeTrue(Files.getFileStore(dir).supportsFileAttributeView(PosixFileAttributeView.class),
            "a file system without POSIX permissions (Windows)");
        assertThat(PosixFilePermissions.toString(Files.getPosixFilePermissions(seen))).isEqualTo("rw-------");
    }

    @Test
    @DisplayName("une offre que le service ne rend plus : finie à sa date de fin, sinon la personne n'y est plus, sans autre raison")
    void a_plan_the_service_no_longer_returns_is_told() throws Exception {
        writeEnded(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), at("2027-06-30T00:00:00Z"), DEVICE), service);

        LicenseStatusResponse left = statusAt("2027-03-02T10:00:00Z");
        assertThat(left.state()).isEqualTo(LicenseState.LEFT);
        assertThat(left.organization()).isEqualTo("Analytical Engines");
        assertThat(left.endsAt()).isEqualTo(LocalDateTime.of(2027, 6, 30, 0, 0));
        LicenseStatusResponse ended = statusAt("2027-06-30T00:00:00Z");
        assertThat(ended.state()).isEqualTo(LicenseState.EXPIRED);
        assertThat(ended.plan()).isEqualTo("TEAM");

        // Une offre sans fin, que le service ne rend plus : la personne n'y est plus.
        writeEnded(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE), service);
        assertThat(statusAt("2028-01-01T10:00:00Z").state()).isEqualTo(LicenseState.LEFT);

        // Un abonnement qui se renouvelait, arrêté net : sa trace n'a pas de fin, le service a dit laquelle.
        Files.writeString(dir.resolve(DesktopLicenseService.ENDED_AT_FILE), "2027-03-20T00:00:00Z\n");
        LicenseStatusResponse stopped = statusAt("2027-03-21T10:00:00Z");
        assertThat(stopped.state()).isEqualTo(LicenseState.EXPIRED);
        assertThat(stopped.endsAt()).isEqualTo(LocalDateTime.of(2027, 3, 20, 0, 0));
        assertThat(stopped.renewsAt()).isNull();
        // Une date à venir, ou illisible : rien ne dit l'offre finie.
        Files.writeString(dir.resolve(DesktopLicenseService.ENDED_AT_FILE), "2099-01-01T00:00:00Z");
        assertThat(statusAt("2027-03-21T10:00:00Z").state()).isEqualTo(LicenseState.LEFT);
        Files.writeString(dir.resolve(DesktopLicenseService.ENDED_AT_FILE), "yesterday");
        assertThat(statusAt("2027-03-21T10:00:00Z").state()).isEqualTo(LicenseState.LEFT);
        // La trace qui a sa fin la garde.
        writeEnded(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), at("2027-03-10T00:00:00Z"), DEVICE),
            service);
        Files.writeString(dir.resolve(DesktopLicenseService.ENDED_AT_FILE), "2027-03-20T00:00:00Z");
        assertThat(statusAt("2027-03-21T10:00:00Z").endsAt()).isEqualTo(LocalDateTime.of(2027, 3, 10, 0, 0));

        // Une licence rangée passe avant la trace.
        write(license(at("2027-04-01T10:00:00Z"), at("2027-05-01T10:00:00Z"), null, DEVICE), service);
        assertThat(statusAt("2027-04-02T10:00:00Z").state()).isEqualTo(LicenseState.ACTIVE);
    }

    @Test
    @DisplayName("la trace s'ouvre comme la licence : signée d'une autre clé, ou pour un autre poste, elle ne dit rien")
    void the_trace_opens_as_the_license_does() throws Exception {
        KeyPair other = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        writeEnded(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE), other);
        assertThat(statusAt("2027-04-02T10:00:00Z")).isEqualTo(LicenseStatusResponse.free());

        writeEnded(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, "ffff"), service);
        assertThat(statusAt("2027-04-02T10:00:00Z")).isEqualTo(LicenseStatusResponse.free());
    }

    @Test
    @DisplayName("un fichier trop gros pour être une licence ne se lit pas, même signé : l'usage seul")
    void a_file_too_large_is_not_read() throws Exception {
        String envelope = LicenseEnvelope.sign(license(at("2027-03-01T10:00:00Z"), at("2027-03-31T10:00:00Z"), null, DEVICE)
            .toJson(), service.getPrivate(), service.getPublic()).toString();
        Files.writeString(file, envelope + " ".repeat((int) DesktopLicenseService.MAX_FILE_SIZE));

        assertThat(statusAt("2027-03-02T10:00:00Z").state()).isEqualTo(LicenseState.FREE);

        Files.writeString(file, envelope + " ".repeat(1000));
        assertThat(statusAt("2027-03-02T10:00:00Z").state()).isEqualTo(LicenseState.ACTIVE);
    }

    @Test
    @DisplayName("une clé publique illisible est écartée, les autres servent")
    void an_unreadable_public_key_is_left_out() {
        assertThat(DesktopLicenseService.keys("not-base64!!, " + appKeys())).hasSize(1);
        assertThat(DesktopLicenseService.keys(null)).isEmpty();
        assertThat(DesktopLicenseService.keys(" ")).isEmpty();
    }
}
