package com.taskforce.tf_api.core.service;

import com.taskforce.tf_api.core.dto.request.LoginRequest;
import com.taskforce.tf_api.core.dto.request.RegisterRequest;
import com.taskforce.tf_api.core.dto.request.VerifyOtpRequest;
import com.taskforce.tf_api.core.dto.response.AuthResponse;
import com.taskforce.tf_api.core.dto.response.RegisterResponse;
import com.taskforce.tf_api.core.dto.response.VerifyOtpResponse;
import com.taskforce.tf_api.core.enums.OtpType;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.security.HumanChallengeService;
import com.taskforce.tf_api.shared.security.OAuthTwoFactorChallenge;
import com.taskforce.tf_api.util.TestDataBuilder;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.keycloak.representations.idm.UserRepresentation;
import org.mockito.ArgumentCaptor;
import org.mockito.Captor;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.Map;
import java.util.HashMap;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.PlainJWT;
import java.util.Optional;
import java.util.function.Consumer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * Tests unitaires pour AuthService
 * Coverage attendu : 85-90%
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("AuthService Tests")
class AuthServiceTest {

    @Mock
    private KeycloakService keycloakService;

    @Mock
    private KeycloakAuthService keycloakAuthService;

    @Mock
    private OtpService otpService;

    @Mock
    private EmailService emailService;

    @Mock
    private UserRepository userRepository;

    // Dépendances ajoutées à AuthService (auto-join workspace + invitations) que le test
    // ne mockait pas → @InjectMocks les laissait null → NPE dans login/verifyOtp. Cf. BT-P5.
    //
    // ⚠️ Le même oubli s'est reproduit le 24/07/2026 avec HumanChallengeService : 7 tests de
    // `register` sont tombés, dont 3 en NullPointerException. La leçon est mécanique — **ajouter une
    // dépendance au constructeur d'AuthService casse silencieusement ce fichier**, parce que
    // `@InjectMocks` n'injecte que ce qui est déclaré ici. Toute nouvelle dépendance doit donc
    // arriver accompagnée de son `@Mock`, dans le même changement.
    @Mock
    private WorkspaceService workspaceService;

    @Mock
    private AuditService auditService;

    @Mock
    private HumanChallengeService humanChallengeService;

    // 2FA (TOTP géré par l'app) : dépendance ajoutée au constructeur d'AuthService → DOIT être mockée
    // ici (sinon `@InjectMocks` la laisse null → NPE dans `login`). Cf. l'avertissement ci-dessus.
    @Mock
    private TwoFactorService twoFactorService;

    // Défi 2FA des connexions externes (OSS-1.1) : dépendance du constructeur, donc déclarée ici (cf.
    // l'avertissement ci-dessus). Instance RÉELLE espionnée : les tests scellent et ouvrent de vrais défis.
    @Spy
    private OAuthTwoFactorChallenge oauthTwoFactorChallenge = new OAuthTwoFactorChallenge("test-secret");

    @Mock
    private DesktopSessionService desktopSessionService;

    @InjectMocks
    private AuthService authService;

    @Captor
    private ArgumentCaptor<User> userCaptor;

    private static final String TEST_EMAIL = "test@example.com";
    private static final String TEST_KEYCLOAK_ID = "keycloak-123";
    private static final String TEST_OTP_CODE = "123456";

    /** Keycloak a déjà un compte à cette adresse. */
    private UserRepresentation keycloakHas(String email, boolean verified) {
        UserRepresentation account = TestDataBuilder.buildKeycloakUser(email, "Old", "Name", verified);
        account.setId(TEST_KEYCLOAK_ID);
        when(keycloakService.emailExists(email)).thenReturn(true);
        when(keycloakService.getUserByEmail(email)).thenReturn(account);
        return account;
    }

    /** Des comptes jamais confirmés qu'une inscription ne remplace pas : un administrateur en a décidé. */
    enum Kept {
        DISABLED(account -> account.setEnabled(false)),
        DIRECTORY(account -> account.setFederationLink("ldap"));

        final Consumer<UserRepresentation> mark;

        Kept(Consumer<UserRepresentation> mark) {
            this.mark = mark;
        }
    }

    private void verifyNoCodeSent() {
        verify(otpService, never()).generateAndSendOtp(any(), any(), any(), any(), any());
    }

    @Nested
    @DisplayName("Register Tests")
    class RegisterTests {

        private RegisterRequest registerRequest;

        @BeforeEach
        void setUp() {
            registerRequest = TestDataBuilder.buildRegisterRequest(TEST_EMAIL);
        }

        @Test
        @DisplayName("sans vérification d'e-mail (instance sans SMTP) : compte prêt tout de suite, aucun code envoyé")
        void register_withoutEmailVerification_completesTheAccountAtOnce() {
            org.springframework.test.util.ReflectionTestUtils.setField(authService, "signupEmailVerification", false);
            when(keycloakService.createUser(TEST_EMAIL, registerRequest.getPassword(), "Test", "User")).thenReturn(TEST_KEYCLOAK_ID);
            when(userRepository.save(any(User.class))).thenAnswer(i -> i.getArgument(0));

            RegisterResponse response = authService.register(registerRequest);

            assertThat(response.isOtpSent()).isFalse();
            assertThat(response.getMessage()).contains("You can now sign in");
            verify(userRepository).save(userCaptor.capture());
            assertThat(userCaptor.getValue().getEmail()).isEqualTo(TEST_EMAIL);
            assertThat(userCaptor.getValue().getKeycloakId()).isEqualTo(TEST_KEYCLOAK_ID);
            verify(workspaceService).createWorkspace(userCaptor.getValue(), "Test");
            // L'adresse est réservée le temps de créer le compte, et aucun code ne part.
            verify(otpService).lockAddress(TEST_EMAIL);
            verifyNoMoreInteractions(otpService);
            // Pas de SMTP : pas d'e-mail de bienvenue tenté.
            verify(emailService, never()).sendWelcomeEmail(anyString(), anyString());
        }

        @Test
        @DisplayName("sans vérification d'e-mail : un compte Keycloak resté non vérifié prend le mot de passe saisi, sans ses liens")
        void register_withoutEmailVerification_takesOverAnUnverifiedAccount() {
            org.springframework.test.util.ReflectionTestUtils.setField(authService, "signupEmailVerification", false);
            keycloakHas(TEST_EMAIL, false);
            when(userRepository.save(any(User.class))).thenAnswer(i -> i.getArgument(0));

            RegisterResponse response = authService.register(registerRequest);

            assertThat(response.isOtpSent()).isFalse();
            verify(keycloakService).removeIdentityLinks(TEST_KEYCLOAK_ID);
            verify(keycloakService).updatePassword(TEST_KEYCLOAK_ID, registerRequest.getPassword());
            verify(keycloakService).updateUserNames(TEST_KEYCLOAK_ID, registerRequest.getFirstName(), registerRequest.getLastName());
            verify(keycloakService).verifyEmail(TEST_KEYCLOAK_ID);
            verify(keycloakService, never()).createUser(anyString(), anyString(), anyString(), anyString());
            verify(keycloakService, never()).deleteUser(anyString());
        }

        @Test
        @DisplayName("envoie un code et ne crée rien, ni ici ni dans Keycloak")
        void register_sendsACode_andCreatesNothing() {
            RegisterResponse response = authService.register(registerRequest);

            assertThat(response.isOtpSent()).isTrue();
            assertThat(response.getEmail()).isEqualTo(TEST_EMAIL);
            assertThat(response.getMessage()).contains("verification code");
            verify(otpService).generateAndSendOtp(
                TEST_EMAIL, registerRequest.getFirstName(), OtpType.EMAIL_VERIFICATION, null, null);
            verify(keycloakService, never()).createUser(anyString(), anyString(), anyString(), anyString());
            verify(userRepository, never()).save(any(User.class));
        }

        @Test
        @DisplayName("une inscription jamais confirmée ne retient pas l'adresse, et ne change pas avant le code")
        void register_again_sendsACode_andLeavesTheOldSignUpAlone() {
            keycloakHas(TEST_EMAIL, false);

            assertThat(authService.register(registerRequest).isOtpSent()).isTrue();

            verify(otpService).generateAndSendOtp(
                TEST_EMAIL, registerRequest.getFirstName(), OtpType.EMAIL_VERIFICATION, null, null);
            verify(keycloakService, never()).deleteUser(anyString());
            verify(keycloakService, never()).updatePassword(anyString(), anyString());
        }

        @ParameterizedTest(name = "{0}")
        @EnumSource(Kept.class)
        @DisplayName("un compte désactivé, ou relié à un annuaire, garde son adresse même jamais confirmée")
        void register_leavesAKeptAccountAlone(Kept kind) {
            kind.mark.accept(keycloakHas(TEST_EMAIL, false));

            assertThatThrownBy(() -> authService.register(registerRequest))
                .hasMessage("This email is already in use. Please sign in.");

            verifyNoCodeSent();
        }

        @ParameterizedTest(name = "{0}")
        @EnumSource(Kept.class)
        @DisplayName("sans vérification d'e-mail non plus, un compte désactivé ou relié à un annuaire n'est pas repris")
        void register_withoutEmailVerification_leavesAKeptAccountAlone(Kept kind) {
            org.springframework.test.util.ReflectionTestUtils.setField(authService, "signupEmailVerification", false);
            kind.mark.accept(keycloakHas(TEST_EMAIL, false));

            assertThatThrownBy(() -> authService.register(registerRequest))
                .hasMessage("This email is already in use. Please sign in.");

            verify(keycloakService, never()).updatePassword(anyString(), anyString());
            verify(keycloakService, never()).updateUserNames(anyString(), anyString(), anyString());
            verify(keycloakService, never()).verifyEmail(anyString());
            verify(keycloakService, never()).createUser(anyString(), anyString(), anyString(), anyString());
            verify(userRepository, never()).save(any(User.class));
        }

        @Test
        @DisplayName("devrait lancer exception si email déjà vérifié dans Keycloak, et dire comment entrer sans mot de passe")
        void register_shouldThrowException_whenEmailAlreadyVerified() {
            keycloakHas(TEST_EMAIL, true);

            assertThatThrownBy(() -> authService.register(registerRequest))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("already verified")
                .hasMessageContaining("Forgot password?");

            verifyNoCodeSent();
        }

        @Test
        @DisplayName("un compte déjà utilisé dans TaskForce garde son adresse, même notée non vérifiée dans Keycloak")
        void register_shouldThrowException_whenTheAccountIsInUse() {
            keycloakHas(TEST_EMAIL, false);
            when(userRepository.existsByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(true);

            assertThatThrownBy(() -> authService.register(registerRequest))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("Please sign in");

            verifyNoCodeSent();
        }

        @Test
        @DisplayName("devrait lancer exception si email existe déjà en DB, quelles que soient ses majuscules")
        void register_shouldThrowException_whenEmailExistsInDb() {
            when(userRepository.existsByEmail(TEST_EMAIL)).thenReturn(true);

            assertThatThrownBy(() -> authService.register(TestDataBuilder.buildRegisterRequest("Test@Example.com")))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("already in use");

            verifyNoCodeSent();
        }

        @Test
        @DisplayName("refuse l'inscription quand la vérification humaine échoue, AVANT tout travail")
        void register_shouldRefuse_whenHumanChallengeFails() {
            // La vérification passe en premier, à dessein : elle protège précisément la création
            // Keycloak et l'envoi de courriels. La contrôler après aurait laissé passer le coût
            // qu'elle est censée éviter.
            when(humanChallengeService.verify(any()))
                .thenReturn("The form was submitted too quickly. Please try again.");

            assertThatThrownBy(() -> authService.register(registerRequest))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("too quickly");

            verify(userRepository, never()).existsByEmail(anyString());
            verify(keycloakService, never()).createUser(anyString(), anyString(), anyString(), anyString());
            verify(otpService, never())
                .generateAndSendOtp(anyString(), anyString(), any(), any(), anyString());
        }

        @Test
        @DisplayName("devrait propager le refus de Keycloak, sans rien enregistrer")
        void register_shouldPropagateException_whenKeycloakRefuses() {
            org.springframework.test.util.ReflectionTestUtils.setField(authService, "signupEmailVerification", false);
            when(keycloakService.createUser(anyString(), anyString(), anyString(), anyString()))
                .thenThrow(new RuntimeException("Keycloak server error"));

            assertThatThrownBy(() -> authService.register(registerRequest))
                .isInstanceOf(RuntimeException.class)
                .hasMessage("Keycloak server error");

            verify(userRepository, never()).save(any(User.class));
        }
    }

    @Nested
    @DisplayName("VerifyOtp Tests")
    class VerifyOtpTests {

        private VerifyOtpRequest verifyRequest;

        @BeforeEach
        void setUp() {
            verifyRequest = TestDataBuilder.buildVerifyOtpRequest(TEST_EMAIL, TEST_OTP_CODE);
        }

        private void accountsCanBeCreated() {
            when(keycloakService.createUser(anyString(), anyString(), anyString(), anyString())).thenReturn("keycloak-new");
            when(userRepository.save(any(User.class))).thenAnswer(i -> i.getArgument(0));
        }

        @Test
        @DisplayName("crée le compte avec ce qui vient d'être saisi, puis renvoie vers la connexion")
        void verifyOtp_shouldCreateUser_whenOtpValid() {
            accountsCanBeCreated();
            when(emailService.isEnabled()).thenReturn(true);

            VerifyOtpResponse response = authService.verifyOtpAndCompleteRegistration(verifyRequest);

            assertThat(response.getVerified()).isTrue();
            // Migration OIDC : plus d'auto-login post-inscription → redirection vers /login.
            assertThat(response.getAuthData()).isNull();

            InOrder inOrder = inOrder(otpService, keycloakService, userRepository);
            inOrder.verify(otpService).verifyOtp(TEST_EMAIL, TEST_OTP_CODE, OtpType.EMAIL_VERIFICATION);
            inOrder.verify(keycloakService).createUser(TEST_EMAIL, verifyRequest.getPassword(), "Test", "User");
            inOrder.verify(userRepository).save(userCaptor.capture());

            User savedUser = userCaptor.getValue();
            assertThat(savedUser.getEmail()).isEqualTo(TEST_EMAIL);
            assertThat(savedUser.getKeycloakId()).isEqualTo("keycloak-new");
            assertThat(savedUser.getDisplayName()).isEqualTo("Test User");
            assertThat(savedUser.getIsActive()).isTrue();
            verify(workspaceService).createWorkspace(savedUser, "Test");
            verify(emailService).sendWelcomeEmail(TEST_EMAIL, "Test");
            verify(keycloakService, never()).deleteUser(anyString());
        }

        @Test
        @DisplayName("une inscription jamais confirmée laisse sa place à un compte neuf")
        void verifyOtp_shouldReplaceAnOldSignUp() {
            keycloakHas(TEST_EMAIL, false);
            accountsCanBeCreated();

            authService.verifyOtpAndCompleteRegistration(verifyRequest);

            InOrder inOrder = inOrder(keycloakService);
            inOrder.verify(keycloakService).deleteUser(TEST_KEYCLOAK_ID);
            inOrder.verify(keycloakService).createUser(TEST_EMAIL, verifyRequest.getPassword(), "Test", "User");
            verify(userRepository).save(userCaptor.capture());
            assertThat(userCaptor.getValue().getKeycloakId()).isEqualTo("keycloak-new");
        }

        @ParameterizedTest(name = "{0}")
        @EnumSource(Kept.class)
        @DisplayName("ne remplace jamais un compte désactivé, ou relié à un annuaire, même jamais confirmé")
        void verifyOtp_shouldLeaveAKeptAccountAlone(Kept kind) {
            kind.mark.accept(keycloakHas(TEST_EMAIL, false));

            assertThatThrownBy(() -> authService.verifyOtpAndCompleteRegistration(verifyRequest))
                .hasMessage("This email is already in use. Please sign in.");

            verify(keycloakService, never()).deleteUser(anyString());
            verify(keycloakService, never()).createUser(anyString(), anyString(), anyString(), anyString());
            verify(userRepository, never()).save(any(User.class));
        }

        @Test
        @DisplayName("ne touche pas à un compte confirmé entre-temps")
        void verifyOtp_shouldLeaveAConfirmedAccountAlone() {
            keycloakHas(TEST_EMAIL, true);

            assertThatThrownBy(() -> authService.verifyOtpAndCompleteRegistration(verifyRequest))
                .hasMessageContaining("Sign in, or use Forgot password?");

            verify(keycloakService, never()).deleteUser(anyString());
            verify(keycloakService, never()).createUser(anyString(), anyString(), anyString(), anyString());
        }

        @Test
        @DisplayName("garde l'adresse en minuscules, comme les jetons de Keycloak")
        void verifyOtp_shouldKeepTheAddressInLowerCase() {
            accountsCanBeCreated();

            authService.verifyOtpAndCompleteRegistration(TestDataBuilder.buildVerifyOtpRequest("Test@Example.com", TEST_OTP_CODE));

            verify(userRepository).save(userCaptor.capture());
            assertThat(userCaptor.getValue().getEmail()).isEqualTo(TEST_EMAIL);
        }

        @Test
        @DisplayName("un compte qui n'a pas pu s'ouvrir disparaît aussi de Keycloak : le même code resservira")
        void verifyOtp_shouldFreeTheAddress_whenTheAccountCannotOpen() {
            accountsCanBeCreated();
            doThrow(new RuntimeException("database down")).when(workspaceService).createWorkspace(any(User.class), anyString());

            assertThatThrownBy(() -> authService.verifyOtpAndCompleteRegistration(verifyRequest))
                .hasMessage("database down");

            verify(keycloakService).deleteUser("keycloak-new");
        }

        @Test
        @DisplayName("devrait lancer exception si OTP invalide")
        void verifyOtp_shouldThrowException_whenOtpInvalid() {
            // Given
            doThrow(new OtpService.InvalidCode())
                .when(otpService).verifyOtp(TEST_EMAIL, TEST_OTP_CODE, OtpType.EMAIL_VERIFICATION);

            // When/Then
            assertThatThrownBy(() -> authService.verifyOtpAndCompleteRegistration(verifyRequest))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("ask for a new one");

            verifyNoInteractions(keycloakService);
            verify(userRepository, never()).save(any(User.class));
        }
    }

    @Nested
    @DisplayName("Login Tests")
    class LoginTests {

        private LoginRequest loginRequest;
        private UserRepresentation keycloakUser;
        private User user;
        private KeycloakTokenResponse keycloakToken;

        @BeforeEach
        void setUp() {
            loginRequest = TestDataBuilder.buildLoginRequest(TEST_EMAIL, "Password123!");
            keycloakUser = TestDataBuilder.buildKeycloakUser(TEST_EMAIL, "Test", "User", true);
            keycloakUser.setId(TEST_KEYCLOAK_ID);
            user = TestDataBuilder.buildUser(TEST_EMAIL);
            user.setKeycloakId(TEST_KEYCLOAK_ID);
            
            keycloakToken = KeycloakTokenResponse.builder()
                .accessToken("keycloak_access_token")
                .refreshToken("keycloak_refresh_token")
                .tokenType("Bearer")
                .expiresIn(300)
                .refreshExpiresIn(1800)
                .build();
        }

        @Test
        @DisplayName("devrait authentifier avec succès et retourner tokens")
        void login_shouldAuthenticate_whenValidCredentials() {
            // Given
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));

            // When
            AuthResponse response = authService.login(loginRequest);

            // Then : la réponse porte directement les tokens émis par Keycloak
            assertThat(response).isNotNull();
            assertThat(response.getAccessToken()).isEqualTo("keycloak_access_token");
            assertThat(response.getRefreshToken()).isEqualTo("keycloak_refresh_token");

            verify(keycloakAuthService).authenticate(TEST_EMAIL, "Password123!");
            // Rien à créer : une connexion ordinaire ne prend pas le tour d'une autre demande.
            verifyNoInteractions(otpService);
        }

        @Test
        @DisplayName("bon mot de passe, adresse jamais confirmée : la réponse dit comment la confirmer")
        void login_shouldExplain_whenTheAddressWasNeverConfirmed() {
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenThrow(new KeycloakAuthService.AccountNotReady());
            keycloakUser.setEmailVerified(false);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);

            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("isn't confirmed yet")
                .hasMessageContaining("Sign up");

            verifyNoInteractions(auditService);
        }

        @Test
        @DisplayName("bon mot de passe, compte d'annuaire jamais confirmé : la réponse ne renvoie pas vers l'inscription, qui le refuse")
        void login_shouldNotSendADirectoryAccountToSignUp() {
            when(emailService.isEnabled()).thenReturn(true);
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenThrow(new KeycloakAuthService.AccountNotReady());
            keycloakUser.setEmailVerified(false);
            Kept.DIRECTORY.mark.accept(keycloakUser);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);

            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("Reset your password");
        }

        @Test
        @DisplayName("bon mot de passe, compte confirmé mais pas prêt : la réponse renvoie au mot de passe oublié")
        void login_shouldExplain_whenAConfirmedAccountIsNotReady() {
            when(emailService.isEnabled()).thenReturn(true);
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenThrow(new KeycloakAuthService.AccountNotReady());
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);

            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("Reset your password");
        }

        @Test
        @DisplayName("bon mot de passe, compte pas prêt, instance sans courrier : la réponse renvoie à un administrateur")
        void login_shouldSendToAnAdministrator_whenNoMailCanLeave() {
            when(emailService.isEnabled()).thenReturn(false);
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenThrow(new KeycloakAuthService.AccountNotReady());
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);

            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(BusinessException.class)
                .hasMessage("Your account needs one more step. Ask an administrator to reset your password.");
        }

        @ParameterizedTest(name = "{0}")
        @CsvSource(delimiter = '|', nullValues = "null", value = {
            "sans prénom | null | Lovelace | true",
            "sans nom | Ada | '  ' | true",
            "ni prénom ni nom | null | null | true",
            "adresse non confirmée, compte d'annuaire | Ada | Lovelace | false",
        })
        @DisplayName("instance sans courrier, compte qu'un nouveau mot de passe ne finit pas : un administrateur doit le finir")
        void login_shouldAskAnAdministratorToFinishTheAccount_whenNoMailCanLeave(
                String what, String firstName, String lastName, boolean verified) {
            when(emailService.isEnabled()).thenReturn(false);
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenThrow(new KeycloakAuthService.AccountNotReady());
            keycloakUser.setFirstName(firstName);
            keycloakUser.setLastName(lastName);
            keycloakUser.setEmailVerified(verified);
            if (!verified) {
                Kept.DIRECTORY.mark.accept(keycloakUser);
            }
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);

            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(BusinessException.class)
                .hasMessage("Your account needs one more step. Ask an administrator to finish setting up your account.");
        }

        @ParameterizedTest(name = "connu de TaskForce : {0}")
        @CsvSource({"false, Sign up", "true, Reset your password"})
        @DisplayName("un realm qui ne demande pas de vérifier l'adresse n'ouvre pas non plus un compte non confirmé")
        void login_shouldRefuse_whenEmailNotVerified(boolean known, String whatToDo) {
            lenient().when(emailService.isEnabled()).thenReturn(true);
            keycloakUser.setEmailVerified(false);
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.existsByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(known);

            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining(whatToDo);

            verify(userRepository, never()).findByKeycloakId(anyString());
        }

        @Test
        @DisplayName("devrait lancer exception si compte désactivé")
        void login_shouldThrowException_whenAccountDisabled() {
            // Given
            user.setIsActive(false);

            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));

            // When/Then
            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("disabled");
        }

        @Test
        @DisplayName("devrait créer utilisateur en DB si existe seulement dans Keycloak")
        void login_shouldCreateUserInDb_whenOnlyInKeycloak() {
            // Given
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.empty());
            when(userRepository.save(any(User.class))).thenAnswer(i -> {
                User savedUser = i.getArgument(0);
                savedUser.setId(1L);
                return savedUser;
            });

            // When
            AuthResponse response = authService.login(loginRequest);

            // Then
            assertThat(response).isNotNull();

            verify(userRepository).save(userCaptor.capture());
            User createdUser = userCaptor.getValue();
            assertThat(createdUser.getEmail()).isEqualTo(TEST_EMAIL);
            assertThat(createdUser.getIsActive()).isTrue();
            verify(workspaceService).ensureWorkspace(createdUser, "Test");
            // Le compte s'ouvre par son mot de passe, qui reste ; ses liens vers GitHub ou Google partent. Ce jeton ne
            // nomme pas sa session : toutes se ferment.
            verify(keycloakService).removeIdentityLinks(TEST_KEYCLOAK_ID);
            verify(keycloakService).logoutUser(TEST_KEYCLOAK_ID);
            verify(keycloakService, never()).closeOtherSessions(anyString(), anyString());
            verify(keycloakService, never()).updatePassword(anyString(), anyString());
            verify(keycloakService, never()).removeOtherCredentials(anyString());
        }

        @Test
        @DisplayName("avec un serveur de courrier, un compte de Keycloak inconnu de TaskForce ne s'ouvre pas par son mot de passe")
        void login_ofAnAccountUnknownToTaskForce_isFinishedByReset_whenMailCanLeave() {
            // Un mot de passe posé par quelqu'un d'autre avant que l'adresse ne soit confirmée : il n'ouvre rien.
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.empty());
            when(emailService.isEnabled()).thenReturn(true);

            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(BusinessException.class)
                .hasMessage("Your account needs one more step. Reset your password to finish setting it up.")
                .extracting("errorCode").isEqualTo(AuthService.NEXT_RESET);

            verify(userRepository, never()).save(any(User.class));
            verify(keycloakService, never()).removeIdentityLinks(anyString());
            verify(keycloakService, never()).logoutUser(anyString());
            verify(keycloakService, never()).closeOtherSessions(anyString(), anyString());
            verifyNoInteractions(workspaceService);
        }

        @Test
        @DisplayName("un compte de Keycloak inconnu de TaskForce ne garde que la session de cette connexion")
        void login_ofAnAccountUnknownToTaskForce_keepsOnlyThisSession() {
            String token = new PlainJWT(new JWTClaimsSet.Builder().claim("sid", "session-1").build()).serialize();
            keycloakToken.setAccessToken(token);
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.empty());
            when(userRepository.save(any(User.class))).thenAnswer(i -> i.getArgument(0));

            assertThat(authService.login(loginRequest).getAccessToken()).isEqualTo(token);

            verify(keycloakService).removeIdentityLinks(TEST_KEYCLOAK_ID);
            verify(keycloakService).closeOtherSessions(TEST_KEYCLOAK_ID, "session-1");
            verify(keycloakService, never()).logoutUser(anyString());
        }

        @Test
        @DisplayName("sans réponse de Keycloak pour les liens, la connexion ne s'ouvre pas")
        void login_ofAnAccountUnknownToTaskForce_waitsForKeycloak() {
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.empty());
            when(userRepository.save(any(User.class))).thenAnswer(i -> i.getArgument(0));
            doThrow(new RuntimeException("Keycloak is down")).when(keycloakService).removeIdentityLinks(TEST_KEYCLOAK_ID);

            assertThatThrownBy(() -> authService.login(loginRequest)).hasMessage("Keycloak is down");

            verifyNoInteractions(workspaceService);
        }

        @Test
        @DisplayName("un compte déjà connu de TaskForce garde ses liens et ses sessions")
        void login_keepsTheLinksOfAKnownAccount() {
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));

            authService.login(loginRequest);

            verify(keycloakService, never()).removeIdentityLinks(anyString());
            verify(keycloakService, never()).closeOtherSessions(anyString(), anyString());
            verify(keycloakService, never()).logoutUser(anyString());
        }

        @Test
        @DisplayName("une inscription qui vient de finir a créé le compte : la connexion l'ouvre sans en créer un autre")
        void login_findsTheAccountASignUpHasJustCreated() {
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.empty(), Optional.of(user));

            assertThat(authService.login(loginRequest).getAccessToken()).isEqualTo("keycloak_access_token");

            verify(otpService).lockAddress(TEST_EMAIL);
            verify(userRepository, never()).save(any(User.class));
        }

        @ParameterizedTest(name = "{0} devient {1}")
        @CsvSource({"Test@Example.com, test@example.com", "test@example.com, test@example.com", "old@example.com, old@example.com"})
        @DisplayName("une adresse gardée avec des majuscules prend l'écriture de Keycloak, une autre adresse ne change pas")
        void login_shouldWriteTheAddressLikeKeycloak(String kept, String after) {
            user.setEmail(kept);
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));

            assertThat(authService.login(loginRequest).getUser().getEmail()).isEqualTo(after);

            assertThat(user.getEmail()).isEqualTo(after);
        }

        @Test
        @DisplayName("devrait lancer exception si credentials invalides")
        void login_shouldThrowException_whenInvalidCredentials() {
            // Given
            doThrow(new RuntimeException("Invalid email or password"))
                .when(keycloakAuthService).authenticate(TEST_EMAIL, "WrongPassword");

            loginRequest = TestDataBuilder.buildLoginRequest(TEST_EMAIL, "WrongPassword");

            // When/Then
            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("Invalid email or password");

            verify(userRepository, never()).findByKeycloakId(anyString());
        }

        @Test
        @DisplayName("2FA activé + sans code → twoFactorRequired, aucun token")
        void login_shouldRequireTwoFactor_whenEnabledAndNoCode() {
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));
            when(twoFactorService.isEnabled(user.getId())).thenReturn(true);

            AuthResponse response = authService.login(loginRequest);

            assertThat(response.getTwoFactorRequired()).isTrue();
            assertThat(response.getAccessToken()).isNull();
            verify(twoFactorService, never()).verifyOrThrow(anyLong(), anyString());
        }

        @Test
        @DisplayName("2FA activé + code valide → tokens")
        void login_shouldReturnTokens_whenEnabledAndValidCode() {
            loginRequest.setTotp("123456");
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));
            when(twoFactorService.isEnabled(user.getId())).thenReturn(true);

            AuthResponse response = authService.login(loginRequest);

            assertThat(response.getAccessToken()).isEqualTo("keycloak_access_token");
            verify(twoFactorService).verifyOrThrow(user.getId(), "123456");
        }

        @Test
        @DisplayName("2FA activé + code invalide → exception")
        void login_shouldThrow_whenEnabledAndInvalidCode() {
            loginRequest.setTotp("000000");
            when(keycloakAuthService.authenticate(TEST_EMAIL, "Password123!")).thenReturn(keycloakToken);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));
            when(twoFactorService.isEnabled(user.getId())).thenReturn(true);
            doThrow(new BusinessException("Invalid authentication code"))
                .when(twoFactorService).verifyOrThrow(user.getId(), "000000");

            assertThatThrownBy(() -> authService.login(loginRequest))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("Invalid authentication code");
        }
    }

    @Nested
    @DisplayName("ResendOtp Tests")
    class ResendOtpTests {

        @Test
        @DisplayName("devrait renvoyer un nouveau code de vérification")
        void resendOtp_shouldSendNewOtp() {
            when(otpService.hasSent(TEST_EMAIL, OtpType.EMAIL_VERIFICATION)).thenReturn(true);

            RegisterResponse response = authService.resendOtp(TEST_EMAIL);

            assertThat(response.isOtpSent()).isTrue();
            assertThat(response.getMessage()).contains("new verification code");
            verify(otpService).generateAndSendOtp(TEST_EMAIL, null, OtpType.EMAIL_VERIFICATION, null, null);
        }

        @Test
        @DisplayName("une adresse qui n'a commencé aucune inscription ne reçoit rien")
        void resendOtp_shouldRefuse_withoutASignUp() {
            assertThatThrownBy(() -> authService.resendOtp(TEST_EMAIL))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("sign up again");

            verify(otpService, never()).generateAndSendOtp(any(), any(), any(), any(), any());
        }

        @Test
        @DisplayName("devrait lancer exception si email déjà vérifié")
        void resendOtp_shouldThrowException_whenEmailAlreadyVerified() {
            keycloakHas(TEST_EMAIL, true);

            assertThatThrownBy(() -> authService.resendOtp(TEST_EMAIL))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("already verified");

            verifyNoInteractions(otpService);
        }
    }

    @Nested
    @DisplayName("ForgotPassword Tests")
    class ForgotPasswordTests {

        private UserRepresentation keycloakUser;

        @BeforeEach
        void setUp() {
            keycloakUser = TestDataBuilder.buildKeycloakUser(TEST_EMAIL, "Test", "User", true);
            keycloakUser.setId(TEST_KEYCLOAK_ID);
        }

        @Test
        @DisplayName("devrait envoyer OTP de reset password si utilisateur existe")
        void forgotPassword_shouldSendOtp_whenUserExists() {
            // Given
            when(emailService.isEnabled()).thenReturn(true);
            when(keycloakService.emailExists(TEST_EMAIL)).thenReturn(true);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(otpService.generateAndSendOtp(anyString(), anyString(), any(), any(), anyString()))
                .thenReturn(TestDataBuilder.buildOtp());

            // When
            authService.forgotPassword(TEST_EMAIL);

            // Then
            verify(otpService).generateAndSendOtp(
                eq(TEST_EMAIL),
                eq("Test"),
                eq(OtpType.PASSWORD_RESET),
                isNull(),
                eq(TEST_KEYCLOAK_ID)
            );
        }

        @Test
        @DisplayName("devrait lancer exception si utilisateur non trouvé")
        void forgotPassword_shouldThrowException_whenUserNotFound() {
            // Given
            when(emailService.isEnabled()).thenReturn(true);
            when(keycloakService.emailExists(TEST_EMAIL)).thenReturn(false);

            // When/Then
            assertThatThrownBy(() -> authService.forgotPassword(TEST_EMAIL))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("No account");

            verify(otpService, never()).generateAndSendOtp(anyString(), anyString(), any(), any(), anyString());
        }

        @ParameterizedTest(name = "connu de TaskForce : {0}")
        @ValueSource(booleans = {true, false})
        @DisplayName("une adresse non confirmée n'a de compte que si TaskForce le connaît déjà")
        void forgotPassword_withAnUnconfirmedAddress(boolean known) {
            when(emailService.isEnabled()).thenReturn(true);
            keycloakHas(TEST_EMAIL, false);
            when(userRepository.existsByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(known);

            if (known) {
                authService.forgotPassword(TEST_EMAIL);
                verify(otpService).generateAndSendOtp(TEST_EMAIL, "Old", OtpType.PASSWORD_RESET, null, TEST_KEYCLOAK_ID);
            } else {
                assertThatThrownBy(() -> authService.forgotPassword(TEST_EMAIL)).hasMessageContaining("No account");
                verifyNoInteractions(otpService);
            }
        }

        @ParameterizedTest(name = "{0}")
        @EnumSource(Kept.class)
        @DisplayName("un compte désactivé, ou relié à un annuaire, reçoit son code : aucune inscription ne le remplacera")
        void forgotPassword_reachesAKeptAccount(Kept kind) {
            when(emailService.isEnabled()).thenReturn(true);
            kind.mark.accept(keycloakHas(TEST_EMAIL, false));

            authService.forgotPassword(TEST_EMAIL);

            verify(otpService).generateAndSendOtp(TEST_EMAIL, "Old", OtpType.PASSWORD_RESET, null, TEST_KEYCLOAK_ID);
        }

        @Test
        @DisplayName("sans SMTP : message clair, aucun code généré ni compte cherché")
        void forgotPassword_withoutSmtp_saysItIsNotAvailable() {
            when(emailService.isEnabled()).thenReturn(false);

            assertThatThrownBy(() -> authService.forgotPassword(TEST_EMAIL))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("ask an administrator");

            verifyNoInteractions(keycloakService, otpService);
        }
    }

    @Nested
    @DisplayName("ResetPassword Tests")
    class ResetPasswordTests {

        private UserRepresentation keycloakUser;

        @BeforeEach
        void setUp() {
            keycloakUser = TestDataBuilder.buildKeycloakUser(TEST_EMAIL, "Test", "User", true);
            keycloakUser.setId(TEST_KEYCLOAK_ID);
        }

        @Test
        @DisplayName("devrait réinitialiser le mot de passe si OTP valide")
        void resetPassword_shouldUpdatePassword_whenOtpValid() {
            // Given
            String newPassword = "NewPassword123!";

            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            doNothing().when(keycloakService).updatePassword(TEST_KEYCLOAK_ID, newPassword);
            doNothing().when(otpService).invalidateAllPendingOtps(TEST_EMAIL);
            User user = TestDataBuilder.buildUser(TEST_EMAIL);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));

            // When
            authService.resetPassword(TEST_EMAIL, TEST_OTP_CODE, newPassword);

            // Then
            verify(otpService).verifyOtp(TEST_EMAIL, TEST_OTP_CODE, OtpType.PASSWORD_RESET);
            verify(keycloakService).updatePassword(TEST_KEYCLOAK_ID, newPassword);
            // Le code prouve l'adresse, et les appareils connectés se reconnectent avec le nouveau mot de passe.
            verify(keycloakService).verifyEmail(TEST_KEYCLOAK_ID);
            verify(keycloakService).logoutUser(TEST_KEYCLOAK_ID);
            verify(desktopSessionService).revokeAll(user.getId());
            verify(otpService).invalidateAllPendingOtps(TEST_EMAIL);
            // Le compte a ses deux noms : rien à compléter.
            verify(keycloakService, never()).updateUserNames(anyString(), any(), any());
            // Une adresse déjà confirmée : les liens, les passkeys et les autres identifiants restent.
            verify(keycloakService, never()).removeIdentityLinks(anyString());
            verify(keycloakService, never()).removeOtherCredentials(anyString());
            verify(userRepository, never()).deletePasskeys(anyString());
        }

        @Test
        @DisplayName("une adresse qui n'était pas confirmée : le code la confirme, et le compte ne garde que le nouveau mot de passe")
        void resetPassword_ofAnUnconfirmedAccount_keepsOnlyTheNewPassword() {
            keycloakUser.setEmailVerified(false);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            User user = TestDataBuilder.buildUser(TEST_EMAIL);
            user.setPasskeyHandle("handle-1");
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));

            authService.resetPassword(TEST_EMAIL, TEST_OTP_CODE, "NewPassword123!");

            var order = inOrder(keycloakService);
            order.verify(keycloakService).updatePassword(TEST_KEYCLOAK_ID, "NewPassword123!");
            order.verify(keycloakService).removeIdentityLinks(TEST_KEYCLOAK_ID);
            order.verify(keycloakService).removeOtherCredentials(TEST_KEYCLOAK_ID);
            order.verify(keycloakService).verifyEmail(TEST_KEYCLOAK_ID);
            order.verify(keycloakService).logoutUser(TEST_KEYCLOAK_ID);
            verify(userRepository).deletePasskeys("handle-1");
            verify(desktopSessionService).revokeAll(user.getId());
        }

        @Test
        @DisplayName("une adresse qui n'était pas confirmée, sans passkey ni compte TaskForce : nettoyée, puis reprise dans TaskForce")
        void resetPassword_ofAnUnconfirmedAccountWithoutPasskey() {
            keycloakUser.setEmailVerified(null);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.empty());

            authService.resetPassword(TEST_EMAIL, TEST_OTP_CODE, "NewPassword123!");

            verify(keycloakService).removeIdentityLinks(TEST_KEYCLOAK_ID);
            verify(keycloakService).removeOtherCredentials(TEST_KEYCLOAK_ID);
            verify(keycloakService).logoutUser(TEST_KEYCLOAK_ID);
            verify(userRepository, never()).deletePasskeys(anyString());
            verify(userRepository).save(userCaptor.capture());
            assertThat(userCaptor.getValue().getKeycloakId()).isEqualTo(TEST_KEYCLOAK_ID);
            verifyNoInteractions(desktopSessionService);
        }

        @Test
        @DisplayName("une adresse confirmée que TaskForce ne connaît pas : le code la prouve, et le compte, fini, ne garde que le nouveau mot de passe")
        void resetPassword_ofAConfirmedAccountUnknownToTaskForce_finishesIt() {
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.empty());

            authService.resetPassword(TEST_EMAIL, TEST_OTP_CODE, "NewPassword123!");

            var order = inOrder(keycloakService, userRepository);
            order.verify(keycloakService).updatePassword(TEST_KEYCLOAK_ID, "NewPassword123!");
            order.verify(keycloakService).removeIdentityLinks(TEST_KEYCLOAK_ID);
            order.verify(keycloakService).removeOtherCredentials(TEST_KEYCLOAK_ID);
            order.verify(keycloakService).logoutUser(TEST_KEYCLOAK_ID);
            order.verify(userRepository).save(userCaptor.capture());
            assertThat(userCaptor.getValue().getEmail()).isEqualTo(TEST_EMAIL);
            assertThat(userCaptor.getValue().getIsActive()).isTrue();
        }

        @ParameterizedTest(name = "« {0} » « {1} », {2} : « {3} » « {4} »")
        @CsvSource({
            "'', User, ada.lovelace@example.com, ada.lovelace,",
            ", User, ada.lovelace@example.com, ada.lovelace,",
            "Test, '  ', ada.lovelace@example.com, , -",
            ", , a/b{c}=d@example.com, abcd, -",
            ", , (){}@example.com, -, -",
        })
        @DisplayName("un prénom ou un nom manquant est complété avant le mot de passe : la connexion qui envoie ici dit vrai")
        void resetPassword_completesMissingNames(String first, String last, String email, String newFirst, String newLast) {
            keycloakUser.setFirstName(first);
            keycloakUser.setLastName(last);
            keycloakUser.setEmail(email);
            when(keycloakService.getUserByEmail(email)).thenReturn(keycloakUser);

            authService.resetPassword(email, TEST_OTP_CODE, "NewPassword123!");

            InOrder inOrder = inOrder(keycloakService);
            inOrder.verify(keycloakService).updateUserNames(TEST_KEYCLOAK_ID, newFirst, newLast);
            inOrder.verify(keycloakService).updatePassword(TEST_KEYCLOAK_ID, "NewPassword123!");
        }

        @Test
        @DisplayName("si Keycloak refuse de compléter les noms, le mot de passe ne change pas")
        void resetPassword_whenTheNamesAreRefused_keepsThePassword() {
            keycloakUser.setLastName(null);
            when(keycloakService.getUserByEmail(TEST_EMAIL)).thenReturn(keycloakUser);
            doThrow(new RuntimeException("refused")).when(keycloakService).updateUserNames(anyString(), any(), any());

            assertThatThrownBy(() -> authService.resetPassword(TEST_EMAIL, TEST_OTP_CODE, "NewPassword123!"))
                .hasMessage("refused");

            verify(keycloakService, never()).updatePassword(anyString(), anyString());
            verify(otpService, never()).invalidateAllPendingOtps(anyString());
        }

        @Test
        @DisplayName("devrait lancer exception si OTP invalide")
        void resetPassword_shouldThrowException_whenOtpInvalid() {
            // Given
            doThrow(new OtpService.InvalidCode())
                .when(otpService).verifyOtp(TEST_EMAIL, "WRONGCODE", OtpType.PASSWORD_RESET);

            // When/Then
            assertThatThrownBy(() -> authService.resetPassword(TEST_EMAIL, "WRONGCODE", "NewPassword123!"))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("ask for a new one");

            verify(keycloakService, never()).updatePassword(anyString(), anyString());
        }
    }

    @Nested
    @DisplayName("Connexion externe et 2FA (OSS-1.1)")
    class OAuthTwoFactorTests {

        private final Map<String, Object> profil = Map.of(
            "email", TEST_EMAIL, "given_name", "Ada", "family_name", "Lovelace",
            "sub", TEST_KEYCLOAK_ID, "email_verified", true);
        private final Map<String, Object> jetons = Map.of(
            "access_token", "kc-access", "refresh_token", "kc-refresh",
            "expires_in", 300, "refresh_expires_in", 1800);

        private User existingUser(boolean twoFactor) {
            User user = TestDataBuilder.buildUser(TEST_EMAIL);
            when(userRepository.findByEmail(TEST_EMAIL)).thenReturn(Optional.of(user));
            when(twoFactorService.isEnabled(user.getId())).thenReturn(twoFactor);
            return user;
        }

        @Test
        @DisplayName("sans 2FA, délivre la session directement")
        void completeOAuthLogin_withoutTwoFactor_returnsSession() {
            User user = existingUser(false);

            AuthResponse response = authService.completeOAuthLogin(profil, jetons);

            assertThat(response.getAccessToken()).isEqualTo("kc-access");
            assertThat(response.getRefreshToken()).isEqualTo("kc-refresh");
            assertThat(response.getTwoFactorChallenge()).isNull();
            // Un compte en service garde son mot de passe.
            verifyNoInteractions(keycloakService);
            verify(auditService).record(null, user.getId(), AuditService.USER_LOGIN);
            verify(workspaceService).ensureWorkspace(user, "Ada");
        }

        @Test
        @DisplayName("un compte gardé avec des majuscules est retrouvé, pas créé une seconde fois")
        void completeOAuthLogin_findsAnAccountKeptWithCapitals() {
            User user = TestDataBuilder.buildUser("Test@Example.com");
            when(userRepository.findByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(Optional.of(user));

            AuthResponse response = authService.completeOAuthLogin(profil, jetons);

            assertThat(response.getUser().getEmail()).isEqualTo(TEST_EMAIL);
            assertThat(user.getEmail()).isEqualTo(TEST_EMAIL);
            verify(userRepository, never()).save(any(User.class));
        }

        @ParameterizedTest(name = "email_verified = {0}")
        @ValueSource(booleans = {true, false})
        @DisplayName("une identité que TaskForce ne connaît pas est refusée : ni compte créé, ni session")
        void completeOAuthLogin_unknownAccount_isRefused(boolean verified) {
            Map<String, Object> unknown = new HashMap<>(profil);
            unknown.put("email_verified", verified);

            assertThatThrownBy(() -> authService.completeOAuthLogin(unknown, jetons))
                .isInstanceOf(BusinessException.class)
                .hasMessage("No TaskForce account uses " + TEST_EMAIL + " yet. "
                    + "Create an account with this address, then sign in with GitHub or Google.")
                .extracting("errorCode").isEqualTo(AuthService.NEXT_REGISTER);

            verify(userRepository, never()).save(any(User.class));
            verifyNoInteractions(keycloakService, auditService, workspaceService, twoFactorService);
        }

        @ParameterizedTest(name = "email_verified = {0}")
        @NullSource
        @ValueSource(strings = {"false", "FALSE", "", "yes"})
        @DisplayName("un compte connu dont Keycloak ne dit pas l'adresse confirmée ne s'ouvre pas")
        void completeOAuthLogin_knownAccountWithoutAConfirmedAddress_isRefused(String claim) {
            when(userRepository.findByEmail(TEST_EMAIL)).thenReturn(Optional.of(TestDataBuilder.buildUser(TEST_EMAIL)));
            Map<String, Object> unconfirmed = new HashMap<>(profil);
            unconfirmed.remove("email_verified");
            if (claim != null) {
                unconfirmed.put("email_verified", claim);
            }
            UserRepresentation account = TestDataBuilder.buildKeycloakUser(TEST_EMAIL, "Ada", "Lovelace", false);
            account.setId(TEST_KEYCLOAK_ID);
            account.setEnabled(true);
            when(keycloakService.getUserById(TEST_KEYCLOAK_ID)).thenReturn(account);
            when(userRepository.existsByKeycloakId(TEST_KEYCLOAK_ID)).thenReturn(true);
            when(emailService.isEnabled()).thenReturn(true);

            assertThatThrownBy(() -> authService.completeOAuthLogin(unconfirmed, jetons))
                .isInstanceOf(BusinessException.class)
                .hasMessage("Your account needs one more step. Reset your password to finish setting it up.")
                .extracting("errorCode").isEqualTo(AuthService.NEXT_RESET);

            verifyNoInteractions(auditService, workspaceService);
        }

        @Test
        @DisplayName("une adresse confirmée écrite en texte passe")
        void completeOAuthLogin_acceptsTheClaimAsText() {
            Map<String, Object> confirmed = new HashMap<>(profil);
            confirmed.put("email_verified", "true");
            existingUser(false);

            assertThat(authService.completeOAuthLogin(confirmed, jetons).getAccessToken()).isEqualTo("kc-access");
        }

        @Test
        @DisplayName("avec 2FA, ne délivre aucun jeton, seulement un défi")
        void completeOAuthLogin_withTwoFactor_returnsChallengeOnly() {
            existingUser(true);

            AuthResponse response = authService.completeOAuthLogin(profil, jetons);

            assertThat(response.getTwoFactorRequired()).isTrue();
            assertThat(response.getTwoFactorChallenge()).isNotBlank();
            assertThat(response.getAccessToken()).isNull();
            assertThat(response.getRefreshToken()).isNull();
            verifyNoInteractions(auditService);
        }

        @Test
        @DisplayName("délivre la session une fois le code vérifié")
        void completeOAuthTwoFactor_withValidCode_returnsSession() {
            User user = existingUser(true);
            String challenge = authService.completeOAuthLogin(profil, jetons).getTwoFactorChallenge();
            when(userRepository.findById(user.getId())).thenReturn(Optional.of(user));

            AuthResponse response = authService.completeOAuthTwoFactor(challenge, "123456");

            verify(twoFactorService).verifyOrThrow(user.getId(), "123456");
            assertThat(response.getAccessToken()).isEqualTo("kc-access");
            assertThat(response.getRefreshToken()).isEqualTo("kc-refresh");
            assertThat(response.getUser().getEmail()).isEqualTo(TEST_EMAIL);
            verify(auditService).record(null, user.getId(), AuditService.USER_LOGIN);
            verify(workspaceService).ensureWorkspace(user, "Ada");
        }

        @Test
        @DisplayName("refuse un code invalide sans délivrer de session")
        void completeOAuthTwoFactor_withInvalidCode_throws() {
            User user = existingUser(true);
            String challenge = authService.completeOAuthLogin(profil, jetons).getTwoFactorChallenge();
            when(userRepository.findById(user.getId())).thenReturn(Optional.of(user));
            doThrow(new BusinessException("invalid code")).when(twoFactorService).verifyOrThrow(user.getId(), "000000");

            assertThatThrownBy(() -> authService.completeOAuthTwoFactor(challenge, "000000"))
                .isInstanceOf(BusinessException.class);
            verifyNoInteractions(auditService);
        }

        @ParameterizedTest(name = "refuse un code vide : « {0} »")
        @NullAndEmptySource
        @ValueSource(strings = {"   "})
        void completeOAuthTwoFactor_withoutCode_throws(String code) {
            User user = existingUser(true);
            String challenge = authService.completeOAuthLogin(profil, jetons).getTwoFactorChallenge();
            when(userRepository.findById(user.getId())).thenReturn(Optional.of(user));

            assertThatThrownBy(() -> authService.completeOAuthTwoFactor(challenge, code))
                .isInstanceOf(BusinessException.class);
            verify(twoFactorService, never()).verifyOrThrow(anyLong(), anyString());
        }

        @Test
        @DisplayName("refuse un défi forgé sans toucher au 2FA")
        void completeOAuthTwoFactor_withForgedChallenge_throws() {
            assertThatThrownBy(() -> authService.completeOAuthTwoFactor("forged", "123456"))
                .isInstanceOf(BusinessException.class);
            verifyNoInteractions(twoFactorService, auditService);
        }

        @Test
        @DisplayName("refuse un compte désactivé depuis l'émission du défi")
        void completeOAuthTwoFactor_withDisabledAccount_throws() {
            User user = existingUser(true);
            String challenge = authService.completeOAuthLogin(profil, jetons).getTwoFactorChallenge();
            user.setIsActive(false);
            when(userRepository.findById(user.getId())).thenReturn(Optional.of(user));

            assertThatThrownBy(() -> authService.completeOAuthTwoFactor(challenge, "123456"))
                .isInstanceOf(BusinessException.class);
            verify(twoFactorService, never()).verifyOrThrow(anyLong(), anyString());
        }
    }

    @Nested
    @DisplayName("completePasskeyLogin : session ouverte par une passkey")
    class PasskeyLoginTests {

        @Test
        @DisplayName("Keycloak ouvre la session par l'échange de jetons du backend, sans code en plus")
        void opens_the_session_without_a_code() {
            User user = User.builder().id(7L).email(TEST_EMAIL).keycloakId(TEST_KEYCLOAK_ID).isActive(true).build();
            when(userRepository.findById(7L)).thenReturn(java.util.Optional.of(user));
            when(keycloakAuthService.impersonate(TEST_KEYCLOAK_ID)).thenReturn(KeycloakTokenResponse.builder()
                .accessToken("at").refreshToken("rt").tokenType("Bearer").expiresIn(300).refreshExpiresIn(1800).build());
            org.keycloak.representations.idm.UserRepresentation kc = new org.keycloak.representations.idm.UserRepresentation();
            kc.setFirstName("Ada");
            kc.setLastName("Lovelace");
            when(keycloakService.getUserById(TEST_KEYCLOAK_ID)).thenReturn(kc);

            AuthResponse response = authService.completePasskeyLogin(7L);

            assertThat(response.getAccessToken()).isEqualTo("at");
            assertThat(response.getRefreshToken()).isEqualTo("rt");
            assertThat(response.getUser().getFirstName()).isEqualTo("Ada");
            verify(auditService).record(null, 7L, AuditService.USER_LOGIN);
            verify(workspaceService).ensureWorkspace(user, "Ada");
            verify(twoFactorService, never()).verifyOrThrow(anyLong(), anyString());
        }

        @Test
        @DisplayName("sans nom lisible chez Keycloak, la session s'ouvre quand même")
        void opens_without_a_name() {
            User user = User.builder().id(7L).email(TEST_EMAIL).keycloakId(TEST_KEYCLOAK_ID).isActive(true).build();
            when(userRepository.findById(7L)).thenReturn(java.util.Optional.of(user));
            when(keycloakAuthService.impersonate(TEST_KEYCLOAK_ID)).thenReturn(KeycloakTokenResponse.builder()
                .accessToken("at").refreshToken("rt").expiresIn(300).refreshExpiresIn(1800).build());
            when(keycloakService.getUserById(TEST_KEYCLOAK_ID)).thenThrow(new RuntimeException("down"));

            assertThat(authService.completePasskeyLogin(7L).getUser().getFirstName()).isNull();
        }

        @Test
        @DisplayName("Keycloak qui refuse l'échange donne un message clair, pas une erreur du serveur")
        void keycloak_refuses_the_exchange() {
            User user = User.builder().id(7L).email(TEST_EMAIL).keycloakId(TEST_KEYCLOAK_ID).isActive(true).build();
            when(userRepository.findById(7L)).thenReturn(java.util.Optional.of(user));
            when(keycloakAuthService.impersonate(TEST_KEYCLOAK_ID))
                .thenThrow(new RuntimeException("The account service did not open a session"));

            assertThatThrownBy(() -> authService.completePasskeyLogin(7L)).isInstanceOf(BusinessException.class)
                .hasMessageContaining("Use your password");
            verify(auditService, never()).record(any(), anyLong(), anyString());
        }

        @Test
        @DisplayName("un compte désactivé ou inconnu n'ouvre rien")
        void refuses_inactive_or_unknown_accounts() {
            when(userRepository.findById(7L)).thenReturn(java.util.Optional.of(
                User.builder().id(7L).email(TEST_EMAIL).keycloakId(TEST_KEYCLOAK_ID).isActive(false).build()));
            when(userRepository.findById(8L)).thenReturn(java.util.Optional.empty());

            assertThatThrownBy(() -> authService.completePasskeyLogin(7L)).isInstanceOf(BusinessException.class);
            assertThatThrownBy(() -> authService.completePasskeyLogin(8L)).isInstanceOf(BusinessException.class);
            verify(keycloakAuthService, never()).impersonate(anyString());
        }
    }
}
