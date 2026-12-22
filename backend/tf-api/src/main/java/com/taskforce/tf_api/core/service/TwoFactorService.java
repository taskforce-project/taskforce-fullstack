package com.taskforce.tf_api.core.service;

import java.time.Clock;
import java.time.LocalDateTime;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.dto.response.TwoFactorSetupResponse;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.UserTwoFactor;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.UserTwoFactorRepository;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;
import com.taskforce.tf_api.shared.security.TotpService;

import lombok.extern.slf4j.Slf4j;

/**
 * 2FA (TOTP) <b>géré par l'application</b> — le secret vit dans notre DB, jamais dans Keycloak, et
 * l'utilisateur ne voit jamais de page hébergée par Keycloak.
 *
 * <p>Parcours : {@link #setup} génère un secret (inactif) + le QR → l'utilisateur scanne →
 * {@link #confirm} valide un 1er code et active. Au login, {@link #verifyOrThrow} exige un code
 * si {@link #isEnabled} — imposé côté backend, seul chemin d'authentification (client confidentiel).</p>
 */
@Service
@Slf4j
public class TwoFactorService {

    private static final String ISSUER = "TaskForce";

    private final UserRepository userRepository;
    private final UserTwoFactorRepository repository;
    private final TotpService totp;
    private final Clock clock;

    @Autowired
    public TwoFactorService(UserRepository userRepository, UserTwoFactorRepository repository, TotpService totp) {
        this(userRepository, repository, totp, Clock.systemUTC());
    }

    TwoFactorService(UserRepository userRepository, UserTwoFactorRepository repository, TotpService totp, Clock clock) {
        this.userRepository = userRepository;
        this.repository = repository;
        this.totp = totp;
        this.clock = clock;
    }

    /**
     * Démarre l'activation : (ré)génère un secret EN ATTENTE et renvoie le QR/URI à scanner. Refusé quand le 2FA est
     * déjà actif : remplacer le secret le désactivait sans code, et contournait la règle de {@link #disable} (R42).
     */
    @Transactional
    public TwoFactorSetupResponse setup(String email) {
        User user = requireUser(email);
        UserTwoFactor row = repository.findByUserId(user.getId()).orElseGet(UserTwoFactor::new);
        if (row.isEnabled()) {
            throw new BusinessException("Two-factor authentication is already on. Turn it off first, with a code from your app.");
        }
        String secret = totp.generateSecret();
        row.setUserId(user.getId());
        row.setSecret(secret);
        row.setEnabled(false);
        row.setConfirmedAt(null);
        if (row.getCreatedAt() == null) {
            row.setCreatedAt(LocalDateTime.now());
        }
        repository.save(row);
        return TwoFactorSetupResponse.builder()
            .secret(secret)
            .otpauthUri(totp.buildUri(secret, email, ISSUER))
            .build();
    }

    /** Confirme l'activation : le 1er code valide passe le 2FA en actif. */
    @Transactional
    public void confirm(String email, String code) {
        User user = requireUser(email);
        UserTwoFactor row = repository.findByUserId(user.getId())
            .orElseThrow(() -> new BusinessException("No two-factor setup is in progress: start the setup again"));
        if (!totp.verify(row.getSecret(), code)) {
            throw new BusinessException("Invalid code: check your phone's clock and try again");
        }
        row.setEnabled(true);
        row.setConfirmedAt(LocalDateTime.now());
        repository.save(row);
        log.info("2FA activé pour userId={}", user.getId());
    }

    /** Le 2FA est-il actif pour cet email ? */
    @Transactional(readOnly = true)
    public boolean isEnabled(String email) {
        return userRepository.findByEmail(email)
            .map(u -> repository.existsByUserIdAndEnabledTrue(u.getId()))
            .orElse(false);
    }

    /** Le 2FA est-il actif pour cet utilisateur (par id) ? */
    @Transactional(readOnly = true)
    public boolean isEnabled(Long userId) {
        return repository.existsByUserIdAndEnabledTrue(userId);
    }

    /**
     * Anti-brute-force sur la vérification TOTP, la même limite qu'un code reçu par e-mail : au-delà de
     * {@link #MAX_TOTP_TRIES} codes erronés dans {@link #TOTP_WINDOW_MS}, on bloque l'utilisateur le temps de la fenêtre.
     * En mémoire : la prod tourne sur une seule instance backend (à porter sur Redis si on scale horizontalement).
     */
    private static final int MAX_TOTP_TRIES = 5;
    private static final long TOTP_WINDOW_MS = 15 * 60 * 1000L;
    private final java.util.Map<Long, long[]> totpTries = new java.util.concurrent.ConcurrentHashMap<>();

    /** Au login : exige un code valide contre le secret actif. Lève {@link BusinessException} sinon. */
    @Transactional(readOnly = true)
    public void verifyOrThrow(Long userId, String code) {
        // Compté avant la comparaison : des codes envoyés ensemble ne passent pas la limite.
        long now = clock.millis();
        long[] tries = totpTries.compute(userId, (k, v) ->
            (v == null || (now - v[1]) >= TOTP_WINDOW_MS) ? new long[]{1, now} : new long[]{v[0] + 1, v[1]});
        if (tries[0] > MAX_TOTP_TRIES) {
            throw new BusinessException("Too many wrong codes. Wait 15 minutes and try again");
        }
        UserTwoFactor row = repository.findByUserId(userId)
            .filter(UserTwoFactor::isEnabled)
            .orElseThrow(() -> new BusinessException("Two-factor authentication is not set up"));
        if (!totp.verify(row.getSecret(), code)) {
            throw new BusinessException("Invalid authentication code");
        }
        totpTries.remove(userId); // succès → on oublie les échecs
    }

    /**
     * Désactive le 2FA (supprime le secret), sur un code valide : une session ouverte ne suffit plus, sinon le second
     * facteur tombait avec le premier (recette du 29/10/2026, R42). Les mauvais codes sont bornés comme au login.
     */
    @Transactional
    public void disable(String email, String code) {
        User user = requireUser(email);
        verifyOrThrow(user.getId(), code);
        repository.deleteByUserId(user.getId());
        log.info("2FA désactivé pour userId={}", user.getId());
    }

    private User requireUser(String email) {
        return userRepository.findByEmail(email)
            .orElseThrow(() -> new ResourceNotFoundException("User not found"));
    }
}
