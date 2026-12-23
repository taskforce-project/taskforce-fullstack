package com.taskforce.tf_api.modules.licensing.service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Optional;
import java.util.Set;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.modules.licensing.domain.LicenseState;
import com.taskforce.tf_api.modules.licensing.dto.LicenseStatusResponse;

import lombok.extern.slf4j.Slf4j;

/**
 * La licence du poste, dans l'app desktop : la coque la range dans le dossier du profil ({@code TF_DESKTOP_LICENSE_FILE})
 * à chaque relecture du compte, et passe l'empreinte de la session du poste ({@code TF_DESKTOP_SESSION_HASH}). Ce service
 * l'ouvre avec les clés publiques que l'app porte ({@code TF_DESKTOP_LICENSE_KEYS}), sans réseau, et dit à l'interface
 * ce qu'elle vaut (le CEO, 06/12/2026 : gratuit pour une personne seule, payant pour une équipe).
 *
 * <p>La licence vaut 30 jours sans être renouvelée, puis {@link #GRACE} de grâce avec un bandeau, jamais au-delà de la
 * fin de l'offre ; l'offre qui a une fin (un essai, une attribution à la main) est annoncée {@link #NOTICE} avant. La
 * licence non relue après sa grâce ne dit pas que l'offre est finie : elle l'est seulement à sa date de fin. Une horloge qui
 * recule de plus de {@link #CLOCK_SLACK} sous la dernière heure vue demande de la remettre à l'heure : la dernière heure
 * vue se note à côté de la licence, et repart de l'heure du service à chaque licence neuve, qu'une horloge en retard
 * précède encore.</p>
 *
 * <p>Quand le service cesse de rendre la licence qu'il rendait, la coque garde celle d'avant à côté, comme trace
 * ({@link #ENDED_FILE}) : l'app dit alors que l'offre est finie, à sa date, ou que la personne n'est plus dans une offre
 * d'équipe sur ce poste, au lieu de passer à l'usage seul sans un mot. La trace s'ouvre comme la licence, avec les mêmes
 * clés et pour la même session.</p>
 *
 * <p>Ce que la licence ouvre, c'est le service qui le fait (relayer un accord, publier une page) ; elle n'en est que le
 * reflet hors ligne. Sans licence, rien ne manque à l'usage seul.</p>
 */
@Slf4j
@Service
@Profile("desktop")
public class DesktopLicenseService {

    static final Duration GRACE = Duration.ofDays(14);
    static final Duration NOTICE = Duration.ofDays(14);
    static final Duration CLOCK_SLACK = Duration.ofDays(1);
    static final String SEEN_FILE = "license-seen.json";
    /** La licence que le service ne rend plus, gardée par la coque (desktop/src/license.ts). */
    static final String ENDED_FILE = "license-ended.json";
    /**
     * Quand l'offre de la trace a fini, d'après le service (son {@code ended}), que la coque écrit à côté : la trace d'un
     * abonnement qui se renouvelait n'a pas de fin à elle. Non signé : il ne change que ce que l'app dit, jamais ce
     * qu'elle ouvre.
     */
    static final String ENDED_AT_FILE = "license-ended-at.txt";
    /** Une licence tient en moins d'un kilo-octet : un fichier plus gros que cela n'en est pas une, et ne se lit pas. */
    static final long MAX_FILE_SIZE = 64 * 1024;
    private static final Set<PosixFilePermission> OWNER_ONLY = PosixFilePermissions.fromString("rw-------");

    private static final ObjectMapper JSON = new ObjectMapper();

    private final Path file;
    private final String sessionHash;
    private final List<PublicKey> trusted;
    private final Clock clock;

    @Autowired
    public DesktopLicenseService(
        @Value("${desktop.license.file:}") String file,
        @Value("${desktop.license.session-hash:}") String sessionHash,
        @Value("${desktop.license.public-keys:}") String publicKeys
    ) {
        this(file, sessionHash, publicKeys, Clock.systemUTC());
    }

    DesktopLicenseService(String file, String sessionHash, String publicKeys, Clock clock) {
        this.file = file == null || file.isBlank() ? null : Path.of(file.strip());
        this.sessionHash = sessionHash == null ? "" : sessionHash.strip();
        this.trusted = keys(publicKeys);
        this.clock = clock;
    }

    /** Ce que vaut la licence du poste, à cet instant. */
    public LicenseStatusResponse status() {
        Optional<License> license = read(file).filter(this::ofThisSession);
        if (license.isEmpty()) {
            return read(endedFile()).filter(this::ofThisSession)
                .map(ended -> response(ended(ended, endedAt(), clock.instant())))
                .orElseGet(LicenseStatusResponse::free);
        }
        Instant now = clock.instant();
        Instant lastSeen = lastSeen(license.get());
        View view = evaluate(license.get(), now, lastSeen);
        if (view.state() != LicenseState.CLOCK) {
            remember(license.get(), lastSeen.isAfter(now) ? lastSeen : now);
        }
        return response(view);
    }

    /** La licence a été signée pour la session de ce poste : copiée d'un autre, elle ne vaut pas. */
    private boolean ofThisSession(License license) {
        return !sessionHash.isEmpty() && license.device().equalsIgnoreCase(sessionHash);
    }

    /**
     * La trace d'une offre que le service ne rend plus : finie à sa date de fin, ou, sans fin à elle, à celle que le
     * service a dite ({@code endedAt}) ; sinon la personne n'y est plus.
     */
    static View ended(License license, Instant endedAt, Instant now) {
        License traced = license.endsAt() == null && endedAt != null ? withEnd(license, endedAt) : license;
        boolean over = traced.endsAt() != null && !now.isBefore(traced.endsAt());
        return new View(over ? LicenseState.EXPIRED : LicenseState.LEFT, traced, null);
    }

    private static License withEnd(License license, Instant ends) {
        return new License(license.subject(), license.organizationId(), license.organizationName(), license.role(),
            license.plan(), license.seats(), license.issuedAt(), license.expiresAt(), ends, license.device(), null, false,
            null);
    }

    /** La fin que le service a dite pour la trace, si la coque l'a écrite et qu'elle se lit. */
    private Instant endedAt() {
        Path ended = file == null ? null : file.resolveSibling(ENDED_AT_FILE);
        try {
            if (ended == null || !Files.isRegularFile(ended) || Files.size(ended) > 64) {
                return null;
            }
            return Instant.parse(Files.readString(ended, StandardCharsets.UTF_8).strip());
        } catch (IOException | DateTimeParseException e) {
            return null;
        }
    }

    /** L'état d'une licence de ce poste, et la fin de la grâce quand elle court. */
    record View(LicenseState state, License license, Instant graceUntil) {
    }

    /**
     * L'état d'une licence de ce poste à {@code now}, la dernière heure vue étant {@code lastSeen} :
     * l'horloge reculée d'abord ; puis la licence qui vaut, annoncée {@link #NOTICE} avant la fin de l'offre ; puis la grâce,
     * si la licence n'a pas été renouvelée alors que l'offre continue, jusqu'à la fin de l'offre au plus tard. L'offre est
     * finie à sa date de fin, et seulement alors ; la licence ni renouvelée ni dans sa grâce, l'offre courant encore, dit
     * que l'app a été hors ligne trop longtemps.
     */
    static View evaluate(License license, Instant now, Instant lastSeen) {
        if (now.isBefore(lastSeen.minus(CLOCK_SLACK))) {
            return new View(LicenseState.CLOCK, license, null);
        }
        Instant ends = license.endsAt();
        if (ends != null && !now.isBefore(ends)) {
            return new View(LicenseState.EXPIRED, license, null);
        }
        if (now.isBefore(license.expiresAt())) {
            boolean ending = ends != null && !now.isBefore(ends.minus(NOTICE));
            return new View(ending ? LicenseState.ENDING : LicenseState.ACTIVE, license, null);
        }
        Instant graceUntil = license.expiresAt().plus(GRACE);
        if (ends != null && ends.isBefore(graceUntil)) {
            graceUntil = ends;
        }
        if (now.isBefore(graceUntil)) {
            return new View(LicenseState.GRACE, license, graceUntil);
        }
        return new View(LicenseState.LAPSED, license, null);
    }

    private static LicenseStatusResponse response(View view) {
        License license = view.license();
        return new LicenseStatusResponse(view.state(), license.plan().name(), license.organizationName(),
            license.role().name(), license.seats(), utc(license.expiresAt()), utc(license.endsAt()), utc(view.graceUntil()),
            utc(license.renewsAt()), license.paymentFailed(), license.interval());
    }

    private static LocalDateTime utc(Instant instant) {
        return instant == null ? null : LocalDateTime.ofInstant(instant, ZoneOffset.UTC);
    }

    /** La licence d'un fichier, si elle s'ouvre avec une clé que l'app connaît et que l'app la comprend. */
    private Optional<License> read(Path file) {
        if (file == null || trusted.isEmpty() || !Files.isRegularFile(file)) {
            return Optional.empty();
        }
        try {
            if (Files.size(file) > MAX_FILE_SIZE) {
                log.warn("The license file is too large to be a license: it is ignored");
                return Optional.empty();
            }
            JsonNode envelope = JSON.readTree(Files.readString(file, StandardCharsets.UTF_8));
            LicenseEnvelope.Opened opened = LicenseEnvelope.open(envelope, trusted);
            if (!opened.valid()) {
                log.warn("The license file does not open with the keys of this app: it is ignored");
                return Optional.empty();
            }
            return License.from(opened.payload());
        } catch (IOException e) {
            log.warn("The license file cannot be read: {}", e.getMessage());
            return Optional.empty();
        }
    }

    /**
     * La dernière heure vue : celle notée avec cette licence, jamais avant l'heure où le service l'a signée. Une licence
     * neuve repart de l'heure du service : une horloge qui avançait trop un jour ne bloque pas les suivants.
     */
    private Instant lastSeen(License license) {
        Path seen = seenFile();
        try {
            if (seen != null && Files.isRegularFile(seen)) {
                JsonNode node = JSON.readTree(Files.readString(seen, StandardCharsets.UTF_8));
                if (license.issuedAt().toString().equals(node.path("iat").asText())) {
                    Instant at = Instant.parse(node.path("seen").asText());
                    return at.isAfter(license.issuedAt()) ? at : license.issuedAt();
                }
            }
        } catch (IOException | DateTimeParseException e) {
            log.warn("The last time seen of the license cannot be read: {}", e.getMessage());
        }
        return license.issuedAt();
    }

    /** Note la dernière heure vue, dans un fichier que seule la personne lit (hors Windows, qui n'a pas ces droits). */
    private void remember(License license, Instant seenAt) {
        Path seen = seenFile();
        if (seen == null) {
            return;
        }
        ObjectNode node = JsonNodeFactory.instance.objectNode();
        node.put("iat", license.issuedAt().toString());
        node.put("seen", seenAt.toString());
        try {
            if (Files.getFileStore(seen.getParent()).supportsFileAttributeView(PosixFileAttributeView.class)) {
                if (!Files.exists(seen)) {
                    Files.createFile(seen, PosixFilePermissions.asFileAttribute(OWNER_ONLY));
                }
                Files.setPosixFilePermissions(seen, OWNER_ONLY);
            }
            Files.writeString(seen, node.toString(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            log.warn("The last time seen of the license cannot be written: {}", e.getMessage());
        }
    }

    private Path seenFile() {
        return file == null ? null : file.resolveSibling(SEEN_FILE);
    }

    private Path endedFile() {
        return file == null ? null : file.resolveSibling(ENDED_FILE);
    }

    /**
     * Les clés publiques que l'app croit : SubjectPublicKeyInfo en DER, en base64, séparées par des virgules ou des blancs
     * (la courante et la suivante). Une clé illisible est écartée, et le journal le dit : l'app démarre quand même.
     */
    static List<PublicKey> keys(String publicKeys) {
        List<PublicKey> keys = new ArrayList<>();
        if (publicKeys == null) {
            return keys;
        }
        for (String text : publicKeys.split("[,\\s]+")) {
            if (text.isBlank()) {
                continue;
            }
            try {
                keys.add(KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(text))));
            } catch (IllegalArgumentException | GeneralSecurityException e) {
                log.error("A license public key of this app cannot be read: it is ignored ({})", e.getMessage());
            }
        }
        return List.copyOf(keys);
    }
}
