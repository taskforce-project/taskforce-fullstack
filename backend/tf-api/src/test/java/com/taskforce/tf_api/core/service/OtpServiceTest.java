package com.taskforce.tf_api.core.service;

import com.taskforce.tf_api.core.enums.OtpStatus;
import com.taskforce.tf_api.core.enums.OtpType;
import com.taskforce.tf_api.core.model.OtpVerification;
import com.taskforce.tf_api.core.repository.OtpVerificationRepository;
import com.taskforce.tf_api.util.TestDataBuilder;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("OtpService Tests")
class OtpServiceTest {

    @Mock
    private OtpVerificationRepository otpRepository;

    @Mock
    private EmailService emailService;

    @InjectMocks
    private OtpService otpService;

    /** L'adresse est libre, sauf dans l'essai qui dit le contraire. */
    @BeforeEach
    void theAddressIsFree() {
        lenient().when(otpRepository.tryLockAddress(anyString())).thenReturn(true);
    }

    @Nested
    @DisplayName("Generate And Send OTP Tests")
    class GenerateAndSendOtpTests {

        @Test
        @DisplayName("devrait générer et envoyer OTP avec succès")
        void generateAndSendOtp_withValidData_shouldCreateAndSendOtp() {
            // Given
            String email = "test@example.com";
            String firstName = "Test";
            String keycloakId = "keycloak-123";

            when(otpRepository.save(any(OtpVerification.class))).thenAnswer(i -> i.getArgument(0));
            when(otpRepository.expireAllPendingOtpsByEmail(email)).thenReturn(0);
            doNothing().when(emailService).sendOtpEmail(anyString(), anyString(), anyString());

            // When
            OtpVerification result = otpService.generateAndSendOtp(
                    email, firstName, OtpType.EMAIL_VERIFICATION, null, keycloakId);

            // Then
            assertThat(result).isNotNull();
            assertThat(result.getEmail()).isEqualTo(email);
            assertThat(result.getOtpType()).isEqualTo(OtpType.EMAIL_VERIFICATION);
            assertThat(result.getOtpStatus()).isEqualTo(OtpStatus.PENDING);
            assertThat(result.getOtpCode()).hasSize(6);

            verify(otpRepository).expireAllPendingOtpsByEmail(email);
            verify(otpRepository).save(any(OtpVerification.class));
            verify(emailService).sendOtpEmail(eq(email), anyString(), eq(firstName));
        }

        @Test
        @DisplayName("devrait expirer les OTP précédents avant de créer un nouveau")
        void generateAndSendOtp_shouldExpirePreviousOtps() {
            // Given
            String email = "test@example.com";
            when(otpRepository.save(any(OtpVerification.class))).thenAnswer(i -> i.getArgument(0));

            // When
            otpService.generateAndSendOtp(email, "Test", OtpType.EMAIL_VERIFICATION, null, "keycloak-123");

            // Then
            verify(otpRepository).expireAllPendingOtpsByEmail(email);
        }

        @ParameterizedTest(name = "le plus ancien des cinq codes a {0} secondes : dans {1}")
        @CsvSource({"3, 60 minutes", "2250, 23 minutes", "3570, 1 minute"})
        @DisplayName("après cinq codes en une heure, dit quand demander le suivant")
        void generateAndSendOtp_afterFiveCodes_saysWhenToAskAgain(long secondsAgo, String wait) {
            // Given
            String email = "test@example.com";
            LocalDateTime now = LocalDateTime.now();
            when(otpRepository.findSendingTimes(eq(email), any(LocalDateTime.class)))
                    .thenReturn(List.of(now, now, now, now.minusSeconds(1), now.minusSeconds(secondsAgo)));

            // When/Then
            assertThatThrownBy(() -> otpService.generateAndSendOtp(
                    email, "Test", OtpType.EMAIL_VERIFICATION, null, "keycloak-123"))
                    .hasMessage("Too many codes were asked for this address. Try again in " + wait + ".");

            verify(otpRepository, never()).save(any());
            verify(emailService, never()).sendOtpEmail(any(), any(), any());
        }

        /** Les heures d'envoi que la base rend : il y a tant de secondes, de la plus récente à la plus ancienne. */
        private List<LocalDateTime> sentSecondsAgo(LocalDateTime now, long... secondsAgo) {
            return java.util.Arrays.stream(secondsAgo).sorted().mapToObj(now::minusSeconds).toList();
        }

        @ParameterizedTest(name = "le plus ancien des dix codes a {0} secondes : dans {1}")
        @CsvSource({"73800, 4 hours", "84630, 30 minutes"})
        @DisplayName("après dix codes en un jour, dit quand demander le suivant, même si l'heure n'est pas pleine")
        void generateAndSendOtp_afterTenCodesInADay_saysWhenToAskAgain(long oldest, String wait) {
            String email = "test@example.com";
            LocalDateTime now = LocalDateTime.now();
            when(otpRepository.findSendingTimes(eq(email), any(LocalDateTime.class)))
                    .thenReturn(sentSecondsAgo(now, 7200, 10800, 14400, 18000, 21600, 25200, 28800, 32400, 36000, oldest));

            assertThatThrownBy(() -> otpService.generateAndSendOtp(
                    email, "Test", OtpType.EMAIL_VERIFICATION, null, "keycloak-123"))
                    .hasMessage("Too many codes were asked for this address. Try again in " + wait + ".");

            verify(otpRepository, never()).save(any());
            verify(emailService, never()).sendOtpEmail(any(), any(), any());
        }

        @Test
        @DisplayName("l'heure et le jour pleins : l'attente dite est la plus longue des deux")
        void generateAndSendOtp_hourAndDayFull_saysTheLongerWait() {
            String email = "test@example.com";
            LocalDateTime now = LocalDateTime.now();
            when(otpRepository.findSendingTimes(eq(email), any(LocalDateTime.class)))
                    .thenReturn(sentSecondsAgo(now, 60, 120, 180, 240, 300, 360, 420, 480, 540, 600));

            assertThatThrownBy(() -> otpService.generateAndSendOtp(
                    email, "Test", OtpType.PASSWORD_RESET, null, "keycloak-123"))
                    .hasMessage("Too many codes were asked for this address. Try again in 24 hours.");

            verify(emailService, never()).sendResetPasswordEmail(any(), any(), any());
        }

        @Test
        @DisplayName("neuf codes dans la journée, dont moins de cinq dans l'heure : le dixième part")
        void generateAndSendOtp_nineCodesInADay_sendsTheTenth() {
            String email = "test@example.com";
            LocalDateTime now = LocalDateTime.now();
            when(otpRepository.findSendingTimes(eq(email), any(LocalDateTime.class)))
                    .thenReturn(sentSecondsAgo(now, 600, 1200, 1800, 2400, 7200, 10800, 14400, 18000, 85800));
            when(otpRepository.save(any(OtpVerification.class))).thenAnswer(i -> i.getArgument(0));

            otpService.generateAndSendOtp(email, "Test", OtpType.EMAIL_VERIFICATION, null, "keycloak-123");

            verify(emailService).sendOtpEmail(eq(email), anyString(), eq("Test"));
        }

        @Test
        @DisplayName("les codes comptés sont ceux des dernières vingt-quatre heures")
        void generateAndSendOtp_countsTheLastDay() {
            String email = "test@example.com";
            when(otpRepository.save(any(OtpVerification.class))).thenAnswer(i -> i.getArgument(0));
            LocalDateTime before = LocalDateTime.now();

            otpService.generateAndSendOtp(email, "Test", OtpType.EMAIL_VERIFICATION, null, "keycloak-123");

            org.mockito.ArgumentCaptor<LocalDateTime> since = org.mockito.ArgumentCaptor.forClass(LocalDateTime.class);
            verify(otpRepository).findSendingTimes(eq(email), since.capture());
            assertThat(since.getValue()).isBetween(before.minusDays(1), LocalDateTime.now().minusDays(1));
        }

        @Test
        @DisplayName("devrait définir expiration à 15 minutes")
        void generateAndSendOtp_shouldSetExpirationTo15Minutes() {
            // Given
            String email = "test@example.com";
            when(otpRepository.save(any(OtpVerification.class))).thenAnswer(i -> i.getArgument(0));

            // When
            OtpVerification result = otpService.generateAndSendOtp(
                    email, "Test", OtpType.EMAIL_VERIFICATION, null, "keycloak-123");

            // Then
            assertThat(result.getExpiresAt()).isAfter(LocalDateTime.now().plusMinutes(14));
            assertThat(result.getExpiresAt()).isBefore(LocalDateTime.now().plusMinutes(16));
        }
    }

    @Nested
    @DisplayName("Verify OTP Tests")
    class VerifyOtpTests {

        private static final String EMAIL = "test@example.com";
        private static final String CODE = "123456";

        private OtpVerification pending(OtpType type) {
            OtpVerification otp = TestDataBuilder.buildOtp(EMAIL, CODE, type);
            when(otpRepository.findFirstByEmailAndOtpTypeAndOtpStatusOrderByCreatedAtDesc(EMAIL, type, OtpStatus.PENDING))
                    .thenReturn(Optional.of(otp));
            return otp;
        }

        @ParameterizedTest
        @EnumSource(OtpType.class)
        @DisplayName("accepte le bon code, pour l'usage demandé")
        void verifyOtp_withTheRightCode_isAccepted(OtpType type) {
            OtpVerification otp = pending(type);

            otpService.verifyOtp(EMAIL, CODE, type);

            verify(otpRepository).save(otp);
            assertThat(otp.getOtpStatus()).isEqualTo(OtpStatus.VERIFIED);
        }

        @ParameterizedTest(name = "code « {0} »")
        @ValueSource(strings = {"111111", "abcdef", "12345", "123-45", "0000000"})
        @DisplayName("refuse un autre code, et compte l'essai")
        void verifyOtp_withAnotherCode_isRefusedAndCounted(String wrong) {
            OtpVerification otp = pending(OtpType.PASSWORD_RESET);

            assertInvalid(wrong, OtpType.PASSWORD_RESET);

            verify(otpRepository).save(otp);
            assertThat(otp.getAttempts()).isEqualTo(1);
            assertThat(otp.getOtpStatus()).isEqualTo(OtpStatus.PENDING);
        }

        @Test
        @DisplayName("le cinquième code faux retire le code")
        void verifyOtp_atTheFifthWrongCode_spendsTheCode() {
            OtpVerification otp = pending(OtpType.PASSWORD_RESET);
            otp.setAttempts(4);

            assertInvalid("111111", OtpType.PASSWORD_RESET);

            assertThat(otp.getOtpStatus()).isEqualTo(OtpStatus.EXPIRED);
        }

        @Test
        @DisplayName("refuse le bon code une fois la limite atteinte, ou le quart d'heure passé")
        void verifyOtp_withASpentCode_isRefused() {
            OtpVerification otp = pending(OtpType.PASSWORD_RESET);
            otp.setAttempts(5);
            assertInvalid(CODE, OtpType.PASSWORD_RESET);

            otp.setAttempts(0);
            otp.setExpiresAt(LocalDateTime.now().minusSeconds(1));
            assertInvalid(CODE, OtpType.PASSWORD_RESET);

            verify(otpRepository, never()).save(any());
        }

        @Test
        @DisplayName("refuse un code envoyé pour autre chose, ou jamais envoyé")
        void verifyOtp_withoutACodeForThisUse_isRefused() {
            when(otpRepository.findFirstByEmailAndOtpTypeAndOtpStatusOrderByCreatedAtDesc(
                    EMAIL, OtpType.EMAIL_VERIFICATION, OtpStatus.PENDING)).thenReturn(Optional.empty());

            assertInvalid(CODE, OtpType.EMAIL_VERIFICATION);
        }

        private void assertInvalid(String code, OtpType type) {
            assertThatThrownBy(() -> otpService.verifyOtp(EMAIL, code, type))
                    .isInstanceOf(OtpService.InvalidCode.class)
                    .hasMessage("This code is wrong or no longer works. Check it, or ask for a new one.");
        }
    }

    @Nested
    @DisplayName("Une seule demande à la fois par adresse")
    class OneRequestAtATimeTests {

        @Test
        @DisplayName("une demande arrivée pendant une autre est refusée, sans rien lire ni envoyer")
        void requestsSentTogether_areRefused() {
            when(otpRepository.tryLockAddress("test@example.com")).thenReturn(false);

            assertThatThrownBy(() -> otpService.verifyOtp("test@example.com", "123456", OtpType.PASSWORD_RESET))
                    .hasMessageContaining("in progress");
            assertThatThrownBy(() -> otpService.generateAndSendOtp(
                    "test@example.com", "Test", OtpType.PASSWORD_RESET, null, "kc"))
                    .hasMessageContaining("in progress");

            verify(otpRepository, times(2)).tryLockAddress("test@example.com");
            verifyNoMoreInteractions(otpRepository, emailService);
        }

        @Test
        @DisplayName("une adresse écrite avec des majuscules est la même adresse")
        void capitals_areTheSameAddress() {
            when(otpRepository.save(any(OtpVerification.class))).thenAnswer(i -> i.getArgument(0));

            OtpVerification otp = otpService.generateAndSendOtp(
                    "Test@Example.COM", "Test", OtpType.PASSWORD_RESET, null, "kc");

            assertThat(otp.getEmail()).isEqualTo("test@example.com");
            verify(otpRepository).tryLockAddress("test@example.com");
            verify(otpRepository).findSendingTimes(eq("test@example.com"), any(LocalDateTime.class));
            verify(emailService).sendResetPasswordEmail(eq("test@example.com"), anyString(), eq("Test"));
        }
    }

    @Test
    @DisplayName("sait si un code est déjà parti vers une adresse, quelles que soient ses majuscules")
    void hasSent_ignoresCapitals() {
        when(otpRepository.existsByEmailAndOtpType("test@example.com", OtpType.EMAIL_VERIFICATION)).thenReturn(true);

        assertThat(otpService.hasSent("Test@Example.com", OtpType.EMAIL_VERIFICATION)).isTrue();
        assertThat(otpService.hasSent("Test@Example.com", OtpType.PASSWORD_RESET)).isFalse();
    }

    @Nested
    @DisplayName("Cleanup Expired OTPs Tests")
    class CleanupExpiredOtpsTests {

        @Test
        @DisplayName("devrait nettoyer les OTP expirés")
        void cleanupExpiredOtps_shouldDeleteExpiredOtps() {
            // Given
            when(otpRepository.deleteExpiredOtps(any(LocalDateTime.class))).thenReturn(10);

            // When
            int result = otpService.cleanupExpiredOtps();

            // Then
            assertThat(result).isEqualTo(10);
            verify(otpRepository).deleteExpiredOtps(any(LocalDateTime.class));
        }

        @Test
        @DisplayName("devrait retourner 0 si aucun OTP à nettoyer")
        void cleanupExpiredOtps_withNoExpiredOtps_shouldReturnZero() {
            // Given
            when(otpRepository.deleteExpiredOtps(any(LocalDateTime.class))).thenReturn(0);

            // When
            int result = otpService.cleanupExpiredOtps();

            // Then
            assertThat(result).isEqualTo(0);
        }
    }

    // =========================================================================
    // Tests additionnels — branches non couvertes
    // =========================================================================

    @Nested
    @DisplayName("Generate And Send OTP — branches additionnelles")
    class GenerateAndSendOtpAdditionalTests {

        @Test
        @DisplayName("devrait envoyer l'email de réinitialisation pour un OTP PASSWORD_RESET")
        void generateAndSendOtp_withPasswordReset_shouldSendResetEmail() {
            // Given
            String email = "reset@example.com";
            String firstName = "Reset";
            when(otpRepository.save(any(OtpVerification.class))).thenAnswer(i -> i.getArgument(0));

            // When
            OtpVerification result = otpService.generateAndSendOtp(
                    email, firstName, OtpType.PASSWORD_RESET, 42L, "kc-reset");

            // Then
            assertThat(result.getOtpType()).isEqualTo(OtpType.PASSWORD_RESET);
            assertThat(result.getUserId()).isEqualTo(42L);
            verify(emailService).sendResetPasswordEmail(eq(email), anyString(), eq(firstName));
            verify(emailService, never()).sendOtpEmail(any(), any(), any());
        }

        @Test
        @DisplayName("devrait générer un code OTP à 6 chiffres numériques")
        void generateAndSendOtp_shouldGenerateSixDigitNumericCode() {
            // Given
            String email = "digits@example.com";
            when(otpRepository.save(any(OtpVerification.class))).thenAnswer(i -> i.getArgument(0));

            // When
            OtpVerification result = otpService.generateAndSendOtp(
                    email, "Test", OtpType.EMAIL_VERIFICATION, null, "kc");

            // Then
            assertThat(result.getOtpCode()).matches("\\d{6}");
        }
    }

    @Nested
    @DisplayName("Invalidate All Pending OTPs Tests")
    class InvalidateAllPendingOtpsTests {

        @Test
        @DisplayName("devrait déléguer l'invalidation au repository")
        void invalidateAllPendingOtps_shouldCallRepository() {
            // Given
            String email = "inval@example.com";
            when(otpRepository.expireAllPendingOtpsByEmail(email)).thenReturn(2);

            // When
            otpService.invalidateAllPendingOtps(email);

            // Then
            verify(otpRepository).expireAllPendingOtpsByEmail(email);
        }
    }
}
