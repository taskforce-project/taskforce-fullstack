package com.taskforce.tf_api.core.service;

import java.security.SecureRandom;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.enums.OtpStatus;
import com.taskforce.tf_api.core.enums.OtpType;
import com.taskforce.tf_api.core.model.OtpVerification;
import com.taskforce.tf_api.core.repository.OtpVerificationRepository;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.util.LogSafe;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Service de gestion des codes OTP
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class OtpService {

    private final OtpVerificationRepository otpRepository;
    private final EmailService emailService;

    /** En dev (SMTP non configuré : creds Mailtrap vides), un échec d'envoi d'OTP est loggué
     *  au lieu de faire échouer l'inscription — le code reste récupérable dans les logs.
     *  Défaut false : en prod l'échec d'envoi reste bloquant (AUTH-05). */
    @Value("${otp.dev-fallback-log:false}")
    private boolean devFallbackLog;

    private static final int OTP_LENGTH = 6;
    private static final int OTP_EXPIRY_MINUTES = 15;
    private static final int MAX_CODES_PER_HOUR = 5;
    private static final int MAX_CODES_PER_DAY = 10;

    /**
     * Le code n'est pas le bon, ou ne vaut plus rien : la même phrase dans tous les cas, qui dit aussi d'en demander un
     * autre, sinon la personne retaperait sans fin un code épuisé. Cette exception n'annule pas la transaction qui la reçoit
     * ({@code noRollbackFor}) : l'essai raté reste compté.
     */
    public static class InvalidCode extends BusinessException {
        public InvalidCode() {
            super("This code is wrong or no longer works. Check it, or ask for a new one.");
        }
    }

    /**
     * Génère et envoie un code OTP
     */
    @Transactional
    public OtpVerification generateAndSendOtp(
        String email,
        String firstName,
        OtpType otpType,
        Long userId,
        String keycloakId
    ) {
        String address = lockAddress(email);
        log.info("Génération d'un OTP pour : {}", LogSafe.of(address));

        // Cinq codes par heure et dix par jour au plus (protection spam) : le suivant part quand le plus ancien de la
        // fenêtre pleine en sort, et quand les deux sont pleines, à la plus tardive des deux heures.
        LocalDateTime now = LocalDateTime.now();
        List<LocalDateTime> sent = otpRepository.findSendingTimes(address, now.minusDays(1));
        LocalDateTime next = now;
        if (sent.size() >= MAX_CODES_PER_HOUR && sent.get(MAX_CODES_PER_HOUR - 1).isAfter(now.minusHours(1))) {
            next = sent.get(MAX_CODES_PER_HOUR - 1).plusHours(1);
        }
        if (sent.size() >= MAX_CODES_PER_DAY && sent.get(MAX_CODES_PER_DAY - 1).plusDays(1).isAfter(next)) {
            next = sent.get(MAX_CODES_PER_DAY - 1).plusDays(1);
        }
        if (next.isAfter(now)) {
            throw new BusinessException("Too many codes were asked for this address. Try again in "
                + waitingTime(Duration.between(now, next)) + ".");
        }

        // Expirer tous les OTP en attente pour cet email
        otpRepository.expireAllPendingOtpsByEmail(address);

        // Générer un nouveau code OTP
        String otpCode = generateOtpCode();

        // Créer l'enregistrement OTP
        OtpVerification otp = OtpVerification.builder()
            .userId(userId)
            .keycloakId(keycloakId)
            .otpCode(otpCode)
            .otpType(otpType)
            .otpStatus(OtpStatus.PENDING)
            .email(address)
            .attempts(0)
            .maxAttempts(5)
            .expiresAt(LocalDateTime.now().plusMinutes(OTP_EXPIRY_MINUTES))
            .build();

        otp = otpRepository.save(otp);
        log.info("OTP créé avec succès pour : {}", LogSafe.of(address));

        // Envoyer l'email selon le type d'OTP.
        // En dev (devFallbackLog), si le SMTP n'est pas configuré, l'envoi lève une exception :
        // on logge alors le code et on laisse l'inscription aboutir (transaction non rollbackée),
        // pour que le flux reste testable sans SMTP. En prod l'échec reste bloquant (AUTH-05).
        try {
            if (otpType == OtpType.PASSWORD_RESET) {
                emailService.sendResetPasswordEmail(address, otpCode, firstName);
            } else {
                emailService.sendOtpEmail(address, otpCode, firstName);
            }
        } catch (RuntimeException e) {
            if (!devFallbackLog) {
                throw e;
            }
            log.warn("[OTP dev-fallback] Envoi e-mail impossible (SMTP non configuré ?). "
                + "Code OTP pour {} = {} (valable {} min). Cause : {}",
                LogSafe.of(address), otpCode, OTP_EXPIRY_MINUTES, LogSafe.of(e.getMessage()));
        }

        return otp;
    }

    /**
     * Vérifie le code reçu par e-mail, et lève {@link InvalidCode} s'il n'est pas le bon. Chaque essai compte : au
     * cinquième code faux, le bon ne vaut plus rien et il faut en demander un autre.
     */
    @Transactional(noRollbackFor = InvalidCode.class)
    public void verifyOtp(String email, String otpCode, OtpType otpType) {
        String address = lockAddress(email);
        OtpVerification otp = otpRepository
            .findFirstByEmailAndOtpTypeAndOtpStatusOrderByCreatedAtDesc(address, otpType, OtpStatus.PENDING)
            .filter(OtpVerification::canBeValidated)
            .orElseThrow(() -> {
                log.warn("Aucun code {} valable pour : {}", otpType, LogSafe.of(address));
                return new InvalidCode();
            });

        otp.incrementAttempts();
        boolean accepted = otp.getOtpCode().equals(otpCode);
        if (accepted) {
            otp.markAsVerified();
        }
        otpRepository.save(otp);

        if (!accepted) {
            log.warn("Code {} incorrect pour : {} (essai {}/{})",
                otpType, LogSafe.of(address), otp.getAttempts(), otp.getMaxAttempts());
            throw new InvalidCode();
        }
        log.info("Code {} vérifié pour : {}", otpType, LogSafe.of(address));
    }

    /** Vrai si un code de ce type est parti vers cette adresse cette semaine ({@link #cleanupExpiredOtps()}). */
    @Transactional(readOnly = true)
    public boolean hasSent(String email, OtpType otpType) {
        return otpRepository.existsByEmailAndOtpType(email.toLowerCase(Locale.ROOT), otpType);
    }

    /**
     * Invalide tous les OTP en attente pour un email
     */
    @Transactional
    public void invalidateAllPendingOtps(String email) {
        String address = lockAddress(email);
        log.info("Invalidation de tous les OTP en attente pour : {}", LogSafe.of(address));
        otpRepository.expireAllPendingOtpsByEmail(address);
    }

    /**
     * Réserve l'adresse jusqu'à la fin de la transaction, et la rend sans majuscules, comme Keycloak la lit : une boîte
     * n'a qu'un compte, donc qu'une seule limite. Une seule demande à la fois par adresse, pour ses codes comme pour
     * créer son compte : envoyées ensemble, elles liraient toutes le même compte d'essais, ou créeraient deux fois le
     * même compte. Les autres sont refusées au lieu d'attendre, pour ne pas retenir les connexions à la base pendant un
     * envoi d'e-mail.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public String lockAddress(String email) {
        String address = email.toLowerCase(Locale.ROOT);
        if (!otpRepository.tryLockAddress(address)) {
            throw new BusinessException("Another request for this address is in progress. Please try again in a moment.");
        }
        return address;
    }

    /**
     * Génère un code OTP aléatoire à 6 chiffres
     */
    /** L'attente dite à la personne, arrondie au-dessus : en minutes jusqu'à une heure, en heures au-delà. */
    private static String waitingTime(Duration wait) {
        long minutes = wait.toMinutes() + 1;
        if (minutes <= 60) {
            return minutes + (minutes == 1 ? " minute" : " minutes");
        }
        return (wait.toSeconds() + 3599) / 3600 + " hours";
    }

    private String generateOtpCode() {
        SecureRandom random = new SecureRandom();
        int otp = 100000 + random.nextInt(900000); // Génère un nombre entre 100000 et 999999
        return String.valueOf(otp);
    }

    /**
     * Nettoie les OTP expirés (à appeler périodiquement via un scheduler)
     */
    @Transactional
    public int cleanupExpiredOtps() {
        log.info("Nettoyage des OTP expirés...");
        LocalDateTime cutoffDate = LocalDateTime.now().minusDays(7);
        int deleted = otpRepository.deleteExpiredOtps(cutoffDate);
        log.info("{} OTP expirés supprimés", deleted);
        return deleted;
    }
}
