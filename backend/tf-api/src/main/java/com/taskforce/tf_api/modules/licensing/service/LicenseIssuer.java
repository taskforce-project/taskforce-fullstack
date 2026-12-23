package com.taskforce.tf_api.modules.licensing.service;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.HexFormat;
import java.util.Optional;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.DesktopSessionService;
import com.taskforce.tf_api.modules.licensing.domain.Organization;
import com.taskforce.tf_api.modules.licensing.domain.OrganizationMember;
import com.taskforce.tf_api.modules.licensing.dto.DesktopLicenseResponse;
import com.taskforce.tf_api.modules.licensing.repository.OrganizationMemberRepository;

/**
 * Les licences du service en ligne : à chaque relecture du compte par l'app desktop, la licence de l'organisation du
 * compte, signée pour le poste de la session. Elle vaut {@link #VALIDITY} sans être renouvelée, jamais au-delà de la fin
 * de l'offre ; l'app la renouvelle à chaque lancement en ligne. Aucune licence n'est gardée : elle se refait à chaque
 * demande d'après l'organisation.
 */
@Service
@Profile("!desktop")
public class LicenseIssuer {

    static final Duration VALIDITY = Duration.ofDays(30);

    private final DesktopSessionService sessions;
    private final UserRepository users;
    private final OrganizationMemberRepository members;
    private final LicenseSigningKey signingKey;
    private final Clock clock;

    @Autowired
    public LicenseIssuer(DesktopSessionService sessions, UserRepository users, OrganizationMemberRepository members,
                         LicenseSigningKey signingKey) {
        this(sessions, users, members, signingKey, Clock.systemUTC());
    }

    LicenseIssuer(DesktopSessionService sessions, UserRepository users, OrganizationMemberRepository members,
                  LicenseSigningKey signingKey, Clock clock) {
        this.sessions = sessions;
        this.users = users;
        this.members = members;
        this.signingKey = signingKey;
        this.clock = clock;
    }

    /** Le service a-t-il sa clé ? Sans elle, il ne dit rien des licences : ni l'une, ni qu'il n'y en a pas. */
    public boolean canSign() {
        return signingKey.keys().isPresent();
    }

    /**
     * La licence du compte d'une session de l'app desktop. Vide si la session n'est plus valable (l'app demande alors
     * de se reconnecter) ; une réponse sans licence si le compte n'est dans aucune organisation active. Le service doit
     * avoir sa clé ({@link #canSign}) : une réponse sans licence ferait effacer à l'app celle qu'elle a.
     */
    @Transactional(readOnly = true)
    public Optional<DesktopLicenseResponse> forSession(String sessionToken) {
        if (!canSign()) {
            throw new IllegalStateException("The service has no license key");
        }
        return sessions.userOf(sessionToken)
            .flatMap(users::findById)
            .map(user -> issue(user, sessionToken).map(DesktopLicenseResponse::of)
                .orElseGet(() -> new DesktopLicenseResponse(null, ended(user))));
    }

    /** La fin de l'offre finie de l'équipe de la personne, si elle y est encore : l'app la dit finie à cette date. */
    private String ended(User user) {
        return members.findWithOrganizationByUserId(user.getId())
            .map(member -> member.getOrganization().getPaidUntil().toInstant(ZoneOffset.UTC).toString())
            .orElse(null);
    }

    /** La licence signée d'une personne pour le poste de cette session, si son organisation est active. */
    Optional<ObjectNode> issue(User user, String sessionToken) {
        KeyPair keys = signingKey.keys().orElseThrow(() -> new IllegalStateException("The service has no license key"));
        Instant now = clock.instant().truncatedTo(ChronoUnit.SECONDS);
        return members.findWithOrganizationByUserId(user.getId())
            .filter(member -> member.getOrganization().activeAt(LocalDateTime.ofInstant(now, ZoneOffset.UTC)))
            .map(member -> LicenseEnvelope.sign(license(user, member, sessionToken, now).toJson(),
                keys.getPrivate(), keys.getPublic()));
    }

    /**
     * Ce que dit la licence : l'offre a une fin (l'essai, l'attribution à la main, l'abonnement résilié ou impayé), la
     * licence ne la dépasse pas et l'app prévient avant. L'abonnement qui se renouvelle n'a pas de fin : sa licence dit son
     * renouvellement, et l'app ne prévient de rien. Elle vaut alors {@link #VALIDITY}, même au-delà de la période payée :
     * l'app la renouvelle chaque jour, et le service n'en rend plus une fois la période et sa marge passées sans paiement.
     */
    static License license(User user, OrganizationMember member, String sessionToken, Instant now) {
        Organization organization = member.getOrganization();
        Instant renewBy = now.plus(VALIDITY);
        Instant ends = organization.renews() ? null : organization.getPaidUntil().toInstant(ZoneOffset.UTC);
        Instant renews = organization.renews() ? organization.getRenewsAt().toInstant(ZoneOffset.UTC) : null;
        return new License(user.getKeycloakId(), organization.getUuid(), organization.getName(),
            member.getRole(), organization.getPlan(), organization.getSeats(), now,
            ends == null || renewBy.isBefore(ends) ? renewBy : ends, ends, device(sessionToken), renews,
            organization.paymentFailed(),
            organization.hasRunningSubscription() ? organization.getSubscriptionInterval() : null);
    }

    /** L'empreinte de la session du poste, en hexadécimal : la coque la calcule de même ({@code desktop/src/license.ts}). */
    static String device(String sessionToken) {
        try {
            return HexFormat.of().formatHex(
                MessageDigest.getInstance("SHA-256").digest(sessionToken.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
