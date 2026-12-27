package com.taskforce.tf_api.core.service;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.taskforce.tf_api.shared.security.HumanChallengeService;
import com.taskforce.tf_api.shared.security.OAuthTwoFactorChallenge;
import com.taskforce.tf_api.util.AbstractIntegrationTest;
import com.taskforce.tf_api.util.TestDataBuilder;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Codes reçus par e-mail, à travers les vraies transactions d'{@link AuthService} et contre un vrai Postgres : cinq
 * essais par code et cinq codes par heure, même quand l'appel échoue et même quand les demandes partent ensemble. La même
 * réserve d'adresse tient la création d'un compte, qui ne se fait qu'une fois.
 * Aucune transaction de test n'entoure l'appel ({@code NOT_SUPPORTED}) : il valide ou annule la sienne, comme sous une
 * requête.
 */
@DisplayName("Codes reçus par e-mail : cinq essais par code, cinq codes par heure (intégration Postgres)")
@Import({AuthService.class, OtpService.class})
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class EmailCodeLimitsIntegrationTest extends AbstractIntegrationTest {

    /** Ce qu'un code permet : confirmer une inscription, ou choisir un nouveau mot de passe. */
    enum Use { SIGN_UP, RESET }

    /** Les deux façons d'entrer dans un compte que TaskForce ne connaît pas encore. */
    enum Entry { PASSWORD, PROVIDER }

    private static final String EMAIL = "ada@code-limits.dev";
    private static final String PASSWORD = "Password123!";
    private static final String ACCEPTED = "accepted";
    private static final String REFUSED = "This code is wrong or no longer works. Check it, or ask for a new one.";
    /** Un vrai code commence à 100000. */
    private static final String WRONG = "000000";

    @Autowired private AuthService authService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactionManager;

    @MockitoBean private KeycloakService keycloakService;
    @MockitoBean private KeycloakAuthService keycloakAuthService;
    @MockitoBean private EmailService emailService;
    @MockitoBean private WorkspaceService workspaceService;
    @MockitoBean private AuditService auditService;
    @MockitoBean private HumanChallengeService humanChallengeService;
    @MockitoBean private TwoFactorService twoFactorService;
    @MockitoBean private OAuthTwoFactorChallenge oauthTwoFactorChallenge;
    @MockitoBean private DesktopSessionService desktopSessionService;

    private final ExecutorService other = Executors.newSingleThreadExecutor();

    @BeforeEach
    void accounts() {
        when(emailService.isEnabled()).thenReturn(true);
        when(keycloakService.createUser(anyString(), anyString(), anyString(), anyString())).thenReturn("kc-ada");
        when(keycloakAuthService.authenticate(anyString(), anyString()))
            .thenReturn(KeycloakTokenResponse.builder().accessToken("kc-access").expiresIn(300).build());
        when(keycloakService.getUserByEmail(anyString())).thenAnswer(call -> {
            var account = TestDataBuilder.buildKeycloakUser(call.getArgument(0), "Ada", "Lovelace", true);
            account.setId("kc-ada");
            return account;
        });
    }

    @AfterEach
    void clean() {
        emailVerification(true);
        other.shutdownNow();
        jdbc.update("DELETE FROM otp_verification WHERE lower(email) = ?", EMAIL);
        jdbc.update("DELETE FROM users WHERE lower(email) = ?", EMAIL);
    }

    @ParameterizedTest(name = "{0}")
    @EnumSource(Use.class)
    @DisplayName("au bout de cinq codes faux, le bon ne vaut plus rien")
    void five_wrong_codes_spend_the_right_one(Use use) {
        String code = send(use, EMAIL);
        for (int i = 0; i < 5; i++) {
            assertThat(submit(use, WRONG)).isEqualTo(REFUSED);
        }

        assertThat(submit(use, code)).isEqualTo(REFUSED);
    }

    @ParameterizedTest(name = "{0}")
    @EnumSource(Use.class)
    @DisplayName("après quatre codes faux, le bon passe encore")
    void four_wrong_codes_leave_one_try(Use use) {
        String code = send(use, EMAIL);
        for (int i = 0; i < 4; i++) {
            assertThat(submit(use, WRONG)).isEqualTo(REFUSED);
        }

        assertThat(submit(use, code)).isEqualTo(ACCEPTED);
    }

    @Test
    @DisplayName("un compte qui n'a pas pu être créé rend son code")
    void a_failed_account_gives_the_code_back() {
        String code = send(Use.SIGN_UP, EMAIL);
        when(workspaceService.createWorkspace(any(), anyString())).thenThrow(new IllegalStateException("no workspace")).thenReturn(null);

        assertThat(submit(Use.SIGN_UP, code)).isEqualTo("no workspace");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE email = ?", Integer.class, EMAIL)).isZero();

        assertThat(submit(Use.SIGN_UP, code)).isEqualTo(ACCEPTED);
    }

    @Test
    @DisplayName("un code d'inscription ne se renvoie qu'à une adresse qui en a reçu un")
    void a_code_is_sent_again_only_after_a_sign_up() {
        when(keycloakService.emailExists(anyString())).thenReturn(false);
        assertThat(answer(() -> authService.resendOtp(EMAIL))).startsWith("No sign-up is in progress");

        send(Use.SIGN_UP, EMAIL);

        assertThat(answer(() -> authService.resendOtp("Ada@code-limits.dev"))).isEqualTo(ACCEPTED);
    }

    @Test
    @DisplayName("des essais envoyés ensemble ne donnent pas un essai de plus")
    void tries_sent_together_are_all_counted() {
        String code = send(Use.RESET, EMAIL);
        for (int i = 0; i < 4; i++) {
            submit(Use.RESET, WRONG);
        }

        // Le cinquième essai n'est pas fini : le bon code envoyé au même moment ne passe pas avant son résultat.
        assertThat(duringTheTransactionOf(() -> submit(Use.RESET, WRONG), () -> submit(Use.RESET, code)))
            .isNotEqualTo(ACCEPTED);
        assertThat(submit(Use.RESET, code)).isEqualTo(REFUSED);
    }

    @ParameterizedTest(name = "{0}")
    @EnumSource(Use.class)
    @DisplayName("un nouveau code remplace l'ancien")
    void a_new_code_replaces_the_one_before(Use use) {
        String first = send(use, EMAIL);
        String second = send(use, EMAIL);

        assertThat(submit(use, first)).isEqualTo(REFUSED);
        assertThat(submit(use, second)).isEqualTo(ACCEPTED);
    }

    @Test
    @DisplayName("une boîte écrite avec d'autres majuscules partage la même limite")
    void capitals_do_not_open_another_count() {
        for (String written : new String[] {EMAIL, "Ada@code-limits.dev", "ADA@code-limits.dev", "aDa@CODE-limits.dev"}) {
            send(Use.RESET, written);
        }
        String fifth = send(Use.RESET, "adA@code-limits.dev");

        assertThat(ask("ADA@CODE-LIMITS.DEV")).startsWith("Too many codes");
        // Le code se tape avec l'adresse écrite autrement : c'est la même boîte.
        assertThat(submit(Use.RESET, fifth)).isEqualTo(ACCEPTED);
    }

    @Test
    @DisplayName("des codes demandés ensemble ne donnent pas un code de plus")
    void codes_asked_together_are_all_counted() {
        for (int i = 0; i < 4; i++) {
            send(Use.RESET, EMAIL);
        }

        assertThat(duringTheTransactionOf(() -> ask(EMAIL), () -> ask(EMAIL))).isNotEqualTo(ACCEPTED);
        assertThat(ask(EMAIL)).startsWith("Too many codes");
    }

    @Test
    @DisplayName("après cinq codes en une heure, le refus dit quand demander le suivant")
    void the_refusal_says_when_to_ask_again() {
        for (int i = 0; i < 5; i++) {
            send(Use.RESET, EMAIL);
        }
        // Un toutes les neuf minutes : le plus ancien a trois quarts d'heure.
        jdbc.update("UPDATE otp_verification o SET created_at = created_at - make_interval(mins => r.rank::int * 9) FROM "
            + "(SELECT id, row_number() OVER (ORDER BY created_at DESC) AS rank FROM otp_verification WHERE email = ?) r "
            + "WHERE o.id = r.id", EMAIL);

        assertThat(ask(EMAIL)).isEqualTo("Too many codes were asked for this address. Try again in 15 minutes.");

        jdbc.update("UPDATE otp_verification SET created_at = created_at - interval '15 minutes' WHERE email = ?", EMAIL);
        assertThat(ask(EMAIL)).isEqualTo(ACCEPTED);
    }

    @ParameterizedTest(name = "inscription avec un code : {0}, entrée : {1}")
    @CsvSource({"true, PASSWORD", "true, PROVIDER", "false, PASSWORD", "false, PROVIDER"})
    @DisplayName("une connexion pendant la création du compte ne la double pas, et le compte reste entier")
    void an_entry_during_the_creation_leaves_the_account_whole(boolean withCode, Entry entry) {
        emailVerification(withCode);
        String code = withCode ? send(Use.SIGN_UP, EMAIL) : null;
        // Keycloak a créé le compte, TaskForce pas encore : la personne entre à ce moment-là.
        List<String> meanwhile = new ArrayList<>();
        when(keycloakService.createUser(anyString(), anyString(), anyString(), anyString())).thenAnswer(creation -> {
            meanwhile.add(other.submit(() -> enter(entry)).get(10, TimeUnit.SECONDS));
            return "kc-ada";
        });

        assertThat(withCode ? submit(Use.SIGN_UP, code)
            : answer(() -> authService.register(TestDataBuilder.buildRegisterRequest(EMAIL)))).isEqualTo(ACCEPTED);

        // Par mot de passe, la connexion attend son tour. Un fournisseur ne crée jamais de compte : il ne trouve pas encore
        // celui-ci, le dit, et n'écrit rien.
        assertThat(meanwhile).containsExactly(entry == Entry.PASSWORD
            ? "Another request for this address is in progress. Please try again in a moment."
            : AuthService.noAccount(EMAIL));
        verify(keycloakService, never()).deleteUser(anyString());
        assertThat(enter(entry)).isEqualTo(ACCEPTED);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE email = ?", Integer.class, EMAIL)).isEqualTo(1);
    }

    // =========================================================================

    private void emailVerification(boolean on) {
        ReflectionTestUtils.setField(AopTestUtils.<AuthService>getUltimateTargetObject(authService), "signupEmailVerification", on);
    }

    private String enter(Entry entry) {
        return answer(() -> {
            if (entry == Entry.PASSWORD) {
                authService.login(TestDataBuilder.buildLoginRequest(EMAIL, PASSWORD));
            } else {
                authService.completeOAuthLogin(
                    Map.of("email", EMAIL, "email_verified", true, "given_name", "Ada", "family_name", "Lovelace",
                        "sub", "kc-ada"),
                    Map.of("access_token", "kc-access", "expires_in", 300));
            }
        });
    }

    /** Demande un code et rend celui qui est parti. */
    private String send(Use use, String email) {
        when(keycloakService.emailExists(anyString())).thenReturn(use == Use.RESET);
        if (use == Use.RESET) {
            assertThat(ask(email)).isEqualTo(ACCEPTED);
        } else {
            authService.register(TestDataBuilder.buildRegisterRequest(email));
        }
        return jdbc.queryForObject(
            "SELECT otp_code FROM otp_verification WHERE lower(email) = ? ORDER BY created_at DESC LIMIT 1", String.class, EMAIL);
    }

    private String ask(String email) {
        return answer(() -> authService.forgotPassword(email));
    }

    private String submit(Use use, String code) {
        return answer(() -> {
            if (use == Use.RESET) {
                authService.resetPassword(EMAIL, code, PASSWORD);
            } else {
                authService.verifyOtpAndCompleteRegistration(TestDataBuilder.buildVerifyOtpRequest(EMAIL, code));
            }
        });
    }

    /** Ce que la personne lit : le message du refus, ou {@link #ACCEPTED}. */
    private static String answer(Runnable call) {
        try {
            call.run();
            return ACCEPTED;
        } catch (RuntimeException refused) {
            return refused.getMessage();
        }
    }

    /** Ce que répond {@code second}, sans attendre, pendant que la transaction de {@code first} est encore ouverte. */
    private String duringTheTransactionOf(Runnable first, Callable<String> second) {
        return new TransactionTemplate(transactionManager).execute(status -> {
            first.run();
            try {
                return other.submit(second).get(10, TimeUnit.SECONDS);
            } catch (Exception failed) {
                throw new IllegalStateException(failed);
            }
        });
    }
}
