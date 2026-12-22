package com.taskforce.tf_api.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;

import com.taskforce.tf_api.core.dto.response.TwoFactorSetupResponse;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.UserTwoFactor;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.UserTwoFactorRepository;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;
import com.taskforce.tf_api.shared.security.TotpService;

@ExtendWith(MockitoExtension.class)
class TwoFactorServiceTest {

    @Mock private UserRepository userRepository;
    @Mock private UserTwoFactorRepository repository;
    @Mock private TotpService totp;
    @Mock private Clock clock;
    @InjectMocks private TwoFactorService service;

    private static final String EMAIL = "pierre@example.com";
    private static final Long UID = 7L;
    private User user;

    @BeforeEach
    void setUp() {
        user = User.builder().email(EMAIL).build();
        ReflectionTestUtils.setField(user, "id", UID);
    }

    @Test
    void setup_generatesSecret_createsPendingRow_returnsUri() {
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.of(user));
        when(repository.findByUserId(UID)).thenReturn(Optional.empty());
        when(totp.generateSecret()).thenReturn("SECRETBASE32");
        when(totp.buildUri("SECRETBASE32", EMAIL, "TaskForce")).thenReturn("otpauth://totp/TaskForce:pierre");

        TwoFactorSetupResponse res = service.setup(EMAIL);

        assertThat(res.getSecret()).isEqualTo("SECRETBASE32");
        assertThat(res.getOtpauthUri()).isEqualTo("otpauth://totp/TaskForce:pierre");
        ArgumentCaptor<UserTwoFactor> saved = ArgumentCaptor.forClass(UserTwoFactor.class);
        verify(repository).save(saved.capture());
        assertThat(saved.getValue().getUserId()).isEqualTo(UID);
        assertThat(saved.getValue().getSecret()).isEqualTo("SECRETBASE32");
        assertThat(saved.getValue().isEnabled()).isFalse(); // pas encore actif
    }

    @Test
    void setup_whenAlreadyOn_isRefused_andKeepsTheSecondFactor() {
        // Remplacer le secret désactivait le 2FA sans code : la règle de disable (R42) se contournait par setup.
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.of(user));
        when(repository.findByUserId(UID))
            .thenReturn(Optional.of(UserTwoFactor.builder().userId(UID).secret("S").enabled(true).build()));

        assertThatThrownBy(() -> service.setup(EMAIL))
            .isInstanceOf(BusinessException.class)
            .hasMessageContaining("already on");
        verify(repository, never()).save(any());
    }

    @Test
    void setup_unknownUser_throws() {
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.setup(EMAIL)).isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    void confirm_validCode_enables() {
        UserTwoFactor row = UserTwoFactor.builder().userId(UID).secret("S").enabled(false).build();
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.of(user));
        when(repository.findByUserId(UID)).thenReturn(Optional.of(row));
        when(totp.verify("S", "123456")).thenReturn(true);

        service.confirm(EMAIL, "123456");

        assertThat(row.isEnabled()).isTrue();
        assertThat(row.getConfirmedAt()).isNotNull();
        verify(repository).save(row);
    }

    @Test
    void confirm_invalidCode_throws_andDoesNotEnable() {
        UserTwoFactor row = UserTwoFactor.builder().userId(UID).secret("S").enabled(false).build();
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.of(user));
        when(repository.findByUserId(UID)).thenReturn(Optional.of(row));
        when(totp.verify("S", "000000")).thenReturn(false);

        assertThatThrownBy(() -> service.confirm(EMAIL, "000000")).isInstanceOf(BusinessException.class);
        assertThat(row.isEnabled()).isFalse();
        verify(repository, never()).save(any());
    }

    @Test
    void confirm_noPendingSetup_throws() {
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.of(user));
        when(repository.findByUserId(UID)).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.confirm(EMAIL, "123456")).isInstanceOf(BusinessException.class);
    }

    @Test
    void isEnabled_byEmail_delegatesToRepo() {
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.of(user));
        when(repository.existsByUserIdAndEnabledTrue(UID)).thenReturn(true);
        assertThat(service.isEnabled(EMAIL)).isTrue();
    }

    @Test
    void isEnabled_unknownUser_isFalse() {
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.empty());
        assertThat(service.isEnabled(EMAIL)).isFalse();
    }

    @Test
    void verifyOrThrow_validCode_passes() {
        UserTwoFactor row = UserTwoFactor.builder().userId(UID).secret("S").enabled(true).build();
        when(repository.findByUserId(UID)).thenReturn(Optional.of(row));
        when(totp.verify("S", "123456")).thenReturn(true);
        service.verifyOrThrow(UID, "123456"); // ne lève pas
    }

    @Test
    void verifyOrThrow_invalidCode_throws() {
        UserTwoFactor row = UserTwoFactor.builder().userId(UID).secret("S").enabled(true).build();
        when(repository.findByUserId(UID)).thenReturn(Optional.of(row));
        when(totp.verify("S", "000000")).thenReturn(false);
        assertThatThrownBy(() -> service.verifyOrThrow(UID, "000000")).isInstanceOf(BusinessException.class);
    }

    @Test
    void verifyOrThrow_notEnabled_throws() {
        when(repository.findByUserId(UID)).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.verifyOrThrow(UID, "123456")).isInstanceOf(BusinessException.class);
    }

    @Test
    void verifyOrThrow_blocksAfterTooManyWrongCodes() {
        UserTwoFactor row = UserTwoFactor.builder().userId(UID).secret("S").enabled(true).build();
        when(repository.findByUserId(UID)).thenReturn(Optional.of(row));
        when(totp.verify("S", "000000")).thenReturn(false);

        // 5 tentatives ratées → chacune lève « invalide »
        for (int i = 0; i < 5; i++) {
            assertThatThrownBy(() -> service.verifyOrThrow(UID, "000000")).hasMessageContaining("Invalid");
        }
        // 6ᵉ : bloquée AVANT vérification (message différent)
        assertThatThrownBy(() -> service.verifyOrThrow(UID, "000000"))
            .isInstanceOf(BusinessException.class)
            .hasMessageContaining("Wait 15 minutes");
    }

    @Test
    void verifyOrThrow_opensAgainFifteenMinutesAfterTheFirstWrongCode() {
        when(repository.findByUserId(UID))
            .thenReturn(Optional.of(UserTwoFactor.builder().userId(UID).secret("S").enabled(true).build()));
        when(totp.verify("S", "000000")).thenReturn(false);
        when(totp.verify("S", "123456")).thenReturn(true);
        for (int minute = 0; minute < 5; minute++) {
            when(clock.millis()).thenReturn(Duration.ofMinutes(minute).toMillis());
            assertThatThrownBy(() -> service.verifyOrThrow(UID, "000000")).hasMessageContaining("Invalid");
        }

        when(clock.millis()).thenReturn(Duration.ofMinutes(15).toMillis() - 1);
        assertThatThrownBy(() -> service.verifyOrThrow(UID, "123456")).hasMessageContaining("Wait 15 minutes");

        when(clock.millis()).thenReturn(Duration.ofMinutes(15).toMillis());
        service.verifyOrThrow(UID, "123456"); // ne lève pas
    }

    @Test
    void verifyOrThrow_countsCodesSentTogether() throws Exception {
        when(repository.findByUserId(UID))
            .thenReturn(Optional.of(UserTwoFactor.builder().userId(UID).secret("S").enabled(true).build()));
        // Chaque comparaison dure assez pour que toutes les demandes soient parties avant le premier refus.
        when(totp.verify("S", "000000")).thenAnswer(call -> {
            Thread.sleep(200);
            return false;
        });

        int together = 20;
        CountDownLatch start = new CountDownLatch(1);
        try (ExecutorService pool = Executors.newFixedThreadPool(together)) {
            for (int i = 0; i < together; i++) {
                pool.submit(() -> {
                    start.await();
                    service.verifyOrThrow(UID, "000000");
                    return null;
                });
            }
            start.countDown();
        } // attend la fin de toutes les demandes

        verify(totp, times(5)).verify("S", "000000");
    }

    @Test
    void verifyOrThrow_forgetsTheWrongCodesAfterARightOne() {
        when(repository.findByUserId(UID))
            .thenReturn(Optional.of(UserTwoFactor.builder().userId(UID).secret("S").enabled(true).build()));
        when(totp.verify("S", "000000")).thenReturn(false);
        when(totp.verify("S", "123456")).thenReturn(true);

        for (int round = 0; round < 2; round++) {
            for (int i = 0; i < 4; i++) {
                assertThatThrownBy(() -> service.verifyOrThrow(UID, "000000")).hasMessageContaining("Invalid");
            }
            service.verifyOrThrow(UID, "123456"); // ne lève pas
        }
    }

    @Test
    void disable_withValidCode_deletesRow() {
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.of(user));
        when(repository.findByUserId(UID))
            .thenReturn(Optional.of(UserTwoFactor.builder().userId(UID).secret("S").enabled(true).build()));
        when(totp.verify("S", "123456")).thenReturn(true);

        service.disable(EMAIL, "123456");

        verify(repository).deleteByUserId(UID);
    }

    @Test
    void disable_withWrongCode_keepsTheSecondFactor() {
        // Une session ouverte ne suffit plus pour faire tomber le second facteur (recette du 29/10/2026, R42).
        when(userRepository.findByEmail(EMAIL)).thenReturn(Optional.of(user));
        when(repository.findByUserId(UID))
            .thenReturn(Optional.of(UserTwoFactor.builder().userId(UID).secret("S").enabled(true).build()));
        when(totp.verify("S", "000000")).thenReturn(false);

        assertThatThrownBy(() -> service.disable(EMAIL, "000000"))
            .isInstanceOf(BusinessException.class)
            .hasMessageContaining("Invalid authentication code");
        verify(repository, never()).deleteByUserId(any());
    }
}
