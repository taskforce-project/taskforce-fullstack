package com.taskforce.tf_api.core.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import com.taskforce.tf_api.core.dto.response.AuthResponse;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.AuthService;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.security.ClientAddress;
import com.taskforce.tf_api.shared.security.HumanChallengeService;
import com.taskforce.tf_api.shared.security.RefreshTokenCookie;
import com.taskforce.tf_api.shared.security.SecurityConfig;
import com.taskforce.tf_api.shared.security.TurnstileService;

import jakarta.ws.rs.ProcessingException;

import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Tests de tranche web (connexion, priorité critique) — {@link AuthController} via {@code @WebMvcTest}.
 * Endpoints publics ({@code /api/auth/**}) : login/register/verify-otp/refresh-token + validation {@code @Valid}.
 * {@code AuthService} mocké ; on vérifie le contrat HTTP (enveloppe {@code ApiResponse}, 200/2xx/400).
 */
@WebMvcTest(AuthController.class)
@Import({SecurityConfig.class, RefreshTokenCookie.class, ClientAddress.class})
@ActiveProfiles("test")
@DisplayName("AuthController (@WebMvcTest)")
class AuthControllerWebMvcTest {

    @Autowired private MockMvc mockMvc;

    @MockitoBean private AuthService authService;
    // Dépendances du contrôleur depuis l'ajout des vérifications anti-robot. Déclarées ici dans le
    // MÊME changement que l'ajout au constructeur : sans cela la tranche web ne se construit plus et
    // les 24 tests partent en erreur, ce qui est exactement arrivé le 24/07/2026.
    @MockitoBean private HumanChallengeService humanChallengeService;
    @MockitoBean private TurnstileService turnstileService;
    @MockitoBean private UserRepository userRepository;             // WorkspaceAccessInterceptor
    @MockitoBean private WorkspaceRepository workspaceRepository;
    @MockitoBean private WorkspaceMemberRepository workspaceMemberRepository;

    private AuthResponse tokens() {
        return AuthResponse.builder().accessToken("a").refreshToken("r").tokenType("Bearer").build();
    }

    /** Fin d'une inscription : le code reçu, avec le mot de passe et le nom du compte à créer. */
    private static final String VERIFY_OTP =
        "{\"email\":\"a@b.dev\",\"otpCode\":\"%s\",\"password\":\"%s\",\"firstName\":\"John\",\"lastName\":\"Doe\"}";

    @Test
    @DisplayName("POST /api/auth/login valide → 200 + tokens")
    void login_200() throws Exception {
        when(authService.login(any())).thenReturn(tokens());

        mockMvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"password\":\"secret\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.success").value(true))
            .andExpect(jsonPath("$.data.accessToken").value("a"));
    }

    @Test
    @DisplayName("POST /api/auth/login corps invalide (@Valid) → 400")
    void login_invalid_400() throws Exception {
        mockMvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                .content("{}"))
            .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("POST /api/auth/register valide → 2xx")
    void register_2xx() throws Exception {
        when(authService.register(any())).thenReturn(null);

        mockMvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"password\":\"password1\",\"firstName\":\"John\",\"lastName\":\"Doe\"}"))
            .andExpect(status().is2xxSuccessful());
    }

    @Test
    @DisplayName("POST /api/auth/register : le contrôle anti-robot reçoit l'adresse de la connexion")
    void register_checks_the_client_address() throws Exception {
        mockMvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                .remoteAddress("203.0.113.5").header("X-Forwarded-For", "198.51.100.1")
                .content("{\"email\":\"a@b.dev\",\"password\":\"password1\",\"firstName\":\"John\",\"lastName\":\"Doe\"}"))
            .andExpect(status().is2xxSuccessful());

        verify(turnstileService).verify(any(), eq("203.0.113.5"));
    }

    @Test
    @DisplayName("POST /api/auth/register d'un client qui envoie encore planType → 2xx (champ ignoré)")
    void register_legacy_plan_field_2xx() throws Exception {
        // Un onglet ouvert avant la mise à jour envoie encore le forfait retiré (ADR-016) : l'inscription
        // aboutit quand même, le champ est simplement ignoré.
        when(authService.register(any())).thenReturn(null);

        mockMvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"password\":\"password1\",\"firstName\":\"John\",\"lastName\":\"Doe\",\"planType\":\"FREE\"}"))
            .andExpect(status().is2xxSuccessful());
    }

    @Test
    @DisplayName("GET /api/auth/challenge → 200, jeton et indicateur d'activation")
    void challenge_200() throws Exception {
        when(humanChallengeService.issue()).thenReturn("nonce.1753350000000.signature");
        when(humanChallengeService.isEnabled()).thenReturn(true);

        mockMvc.perform(get("/api/auth/challenge"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.token").value("nonce.1753350000000.signature"))
            .andExpect(jsonPath("$.data.required").value(true));
    }

    @Test
    @DisplayName("GET /api/auth/challenge est PUBLIC — pas de jeton requis pour l'obtenir")
    void challenge_is_public() throws Exception {
        // Le défi est demandé au chargement du formulaire d'inscription, par définition sans session.
        // S'il exigeait une authentification, personne ne pourrait plus s'inscrire.
        when(humanChallengeService.issue()).thenReturn("");
        when(humanChallengeService.isEnabled()).thenReturn(false);

        mockMvc.perform(get("/api/auth/challenge"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.required").value(false));
    }

    @Test
    @DisplayName("POST /api/auth/register mot de passe trop court (@Size) → 400")
    void register_short_password_400() throws Exception {
        mockMvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"password\":\"short\",\"firstName\":\"John\",\"lastName\":\"Doe\"}"))
            .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("POST /api/auth/verify-otp valide → 2xx")
    void verify_otp_2xx() throws Exception {
        when(authService.verifyOtpAndCompleteRegistration(any())).thenReturn(null);

        mockMvc.perform(post("/api/auth/verify-otp").contentType(MediaType.APPLICATION_JSON)
                .content(VERIFY_OTP.formatted("123456", "password1")))
            .andExpect(status().is2xxSuccessful());
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"password", "firstName", "lastName"})
    @DisplayName("POST /api/auth/verify-otp sans ce qu'il faut pour créer le compte → 400, sans toucher au code")
    void verify_otp_incomplete_400(String missing) throws Exception {
        String body = VERIFY_OTP.formatted("123456", "password1").replaceFirst("\"" + missing + "\"", "\"other\"");

        mockMvc.perform(post("/api/auth/verify-otp").contentType(MediaType.APPLICATION_JSON).content(body))
            .andExpect(status().isBadRequest());

        verifyNoInteractions(authService);
    }

    @Test
    @DisplayName("POST /api/auth/verify-otp avec un mot de passe trop court → 400, sans toucher au code")
    void verify_otp_short_password_400() throws Exception {
        mockMvc.perform(post("/api/auth/verify-otp").contentType(MediaType.APPLICATION_JSON)
                .content(VERIFY_OTP.formatted("123456", "short")))
            .andExpect(status().isBadRequest());

        verifyNoInteractions(authService);
    }

    @Test
    @DisplayName("POST /api/auth/refresh-token valide → 200 + nouveaux tokens")
    void refresh_token_200() throws Exception {
        when(authService.refreshToken(anyString())).thenReturn(tokens());

        mockMvc.perform(post("/api/auth/refresh-token").contentType(MediaType.APPLICATION_JSON)
                .content("{\"refreshToken\":\"rt\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.accessToken").value("a"))
            // Le refresh token part désormais en cookie HttpOnly, plus dans le corps JSON.
            .andExpect(header().string("Set-Cookie", containsString("tf_refresh=")));
    }

    @Test
    @DisplayName("POST /api/auth/resend-otp valide → 2xx")
    void resend_otp_2xx() throws Exception {
        when(authService.resendOtp(anyString())).thenReturn(null);

        mockMvc.perform(post("/api/auth/resend-otp").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\"}"))
            .andExpect(status().is2xxSuccessful());
    }

    @Test
    @DisplayName("POST /api/auth/forgot-password → 2xx")
    void forgot_password_2xx() throws Exception {
        mockMvc.perform(post("/api/auth/forgot-password").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\"}"))
            .andExpect(status().is2xxSuccessful());
    }

    @Test
    @DisplayName("POST /api/auth/reset-password valide → 2xx")
    void reset_password_2xx() throws Exception {
        mockMvc.perform(post("/api/auth/reset-password").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"otpCode\":\"123456\",\"newPassword\":\"password1\"}"))
            .andExpect(status().is2xxSuccessful());
    }

    @Test
    @DisplayName("POST /api/auth/logout (header Bearer) → 2xx")
    void logout_2xx() throws Exception {
        mockMvc.perform(post("/api/auth/logout").header("Authorization", "Bearer tok"))
            .andExpect(status().is2xxSuccessful());
    }

    // ------------------------------------------------------------------
    // Branches d'erreur (service qui lève) + validations 400 manquantes
    // ------------------------------------------------------------------

    @Test
    @DisplayName("POST /api/auth/login identifiants invalides (service lève) → 401")
    void login_bad_credentials_401() throws Exception {
        when(authService.login(any())).thenThrow(new RuntimeException("Identifiants invalides"));

        mockMvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"password\":\"secret\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.success").value(false));
    }

    @Test
    @DisplayName("POST /api/auth/login d'un compte à finir : le refus dit la suite reset")
    void login_refusal_saysWhatHelpsNext() throws Exception {
        when(authService.login(any())).thenThrow(new BusinessException(AuthService.NEXT_RESET, "Finish it."));

        mockMvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"password\":\"secret\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.message").value("Finish it."))
            .andExpect(jsonPath("$.data.next").value("reset"))
            .andExpect(jsonPath("$.data.accessToken").doesNotExist());
    }

    @Test
    @DisplayName("POST /api/auth/login refusé sans suite : rien dans data")
    void login_refusal_withoutNextStep() throws Exception {
        when(authService.login(any())).thenThrow(new BusinessException("BUSINESS_ERROR", "Not yet."));

        mockMvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"password\":\"secret\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.message").value("Not yet."))
            .andExpect(jsonPath("$.data").doesNotExist());
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"register", "verify-otp", "resend-otp", "login", "forgot-password", "reset-password"})
    @DisplayName("quand Keycloak ne répond pas, la personne lit que le service est indisponible, pas le détail de l'appel")
    void identity_service_down_is_said_plainly(String route) throws Exception {
        var down = new ProcessingException("RESTEASY004655: Unable to invoke request: java.net.SocketTimeoutException");
        when(authService.register(any())).thenThrow(down);
        when(authService.verifyOtpAndCompleteRegistration(any())).thenThrow(down);
        when(authService.resendOtp(anyString())).thenThrow(down);
        when(authService.login(any())).thenThrow(down);
        doThrow(down).when(authService).forgotPassword(anyString());
        doThrow(down).when(authService).resetPassword(anyString(), anyString(), anyString());

        mockMvc.perform(post("/api/auth/" + route).contentType(MediaType.APPLICATION_JSON)
                .content(VERIFY_OTP.formatted("123456", "password1").replace("}", ",\"newPassword\":\"password1\"}")))
            .andExpect(status().is4xxClientError())
            .andExpect(jsonPath("$.message").value("The identity service is unavailable. Please try again later."));
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"register", "verify-otp", "resend-otp", "login", "forgot-password", "reset-password"})
    @DisplayName("quand la base refuse une écriture, la personne lit le texte général, pas la requête")
    void database_failure_is_not_shown(String route) throws Exception {
        var refused = new DataIntegrityViolationException("could not execute statement [ERROR: duplicate key value "
            + "violates unique constraint \"users_keycloak_id_key\"]; SQL [insert into users (email) values (?)]");
        when(authService.register(any())).thenThrow(refused);
        when(authService.verifyOtpAndCompleteRegistration(any())).thenThrow(refused);
        when(authService.resendOtp(anyString())).thenThrow(refused);
        when(authService.login(any())).thenThrow(refused);
        doThrow(refused).when(authService).forgotPassword(anyString());
        doThrow(refused).when(authService).resetPassword(anyString(), anyString(), anyString());

        mockMvc.perform(post("/api/auth/" + route).contentType(MediaType.APPLICATION_JSON)
                .content(VERIFY_OTP.formatted("123456", "password1").replace("}", ",\"newPassword\":\"password1\"}")))
            .andExpect(status().is4xxClientError())
            .andExpect(jsonPath("$.message").value("An unexpected error occurred. Please try again later."));
    }

    @Test
    @DisplayName("une session qui ne se renouvelle pas faute de Keycloak le dit, sans l'adresse de Keycloak")
    void refresh_token_identity_service_down_401() throws Exception {
        when(authService.refreshToken(anyString())).thenThrow(new ProcessingException(
            "RESTEASY004655: Unable to invoke request: org.apache.http.NoHttpResponseException: keycloak:8080 failed to respond"));

        mockMvc.perform(post("/api/auth/refresh-token").contentType(MediaType.APPLICATION_JSON)
                .content("{\"refreshToken\":\"rt\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.message").value("The identity service is unavailable. Please try again later."));
    }

    @Test
    @DisplayName("une déconnexion qui échoue dans la base le dit avec le texte général")
    void logout_database_failure_400() throws Exception {
        doThrow(new DataIntegrityViolationException("could not execute statement [ERROR: ...]; SQL [delete from refresh_tokens]"))
            .when(authService).logout(anyString());

        mockMvc.perform(post("/api/auth/logout").header("Authorization", "Bearer tok"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.message").value("An unexpected error occurred. Please try again later."));
    }

    @Test
    @DisplayName("POST /api/auth/register email invalide (@Email) → 400")
    void register_invalid_email_400() throws Exception {
        mockMvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"not-an-email\",\"password\":\"password1\",\"firstName\":\"John\",\"lastName\":\"Doe\"}"))
            .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("POST /api/auth/register service lève → 400 + success=false")
    void register_service_error_400() throws Exception {
        when(authService.register(any())).thenThrow(new RuntimeException("Email déjà utilisé"));

        mockMvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"password\":\"password1\",\"firstName\":\"John\",\"lastName\":\"Doe\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.success").value(false));
    }

    @Test
    @DisplayName("POST /api/auth/verify-otp code non numérique (@Pattern) → 400")
    void verify_otp_invalid_400() throws Exception {
        mockMvc.perform(post("/api/auth/verify-otp").contentType(MediaType.APPLICATION_JSON)
                .content(VERIFY_OTP.formatted("ABCDEF", "password1")))
            .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("POST /api/auth/verify-otp service lève → 400")
    void verify_otp_service_error_400() throws Exception {
        when(authService.verifyOtpAndCompleteRegistration(any())).thenThrow(new RuntimeException("OTP expiré"));

        mockMvc.perform(post("/api/auth/verify-otp").contentType(MediaType.APPLICATION_JSON)
                .content(VERIFY_OTP.formatted("123456", "password1")))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.message").value("OTP expiré"));
    }

    @Test
    @DisplayName("POST /api/auth/resend-otp email invalide (@Email) → 400")
    void resend_otp_invalid_400() throws Exception {
        mockMvc.perform(post("/api/auth/resend-otp").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"not-an-email\"}"))
            .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("POST /api/auth/resend-otp service lève → 400")
    void resend_otp_service_error_400() throws Exception {
        when(authService.resendOtp(anyString())).thenThrow(new RuntimeException("Compte introuvable"));

        mockMvc.perform(post("/api/auth/resend-otp").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.success").value(false));
    }

    @Test
    @DisplayName("POST /api/auth/forgot-password email invalide (@Email) → 400")
    void forgot_password_invalid_400() throws Exception {
        mockMvc.perform(post("/api/auth/forgot-password").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"not-an-email\"}"))
            .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("POST /api/auth/reset-password nouveau mot de passe trop court (@Size) → 400")
    void reset_password_short_400() throws Exception {
        mockMvc.perform(post("/api/auth/reset-password").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"a@b.dev\",\"otpCode\":\"123456\",\"newPassword\":\"short\"}"))
            .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("POST /api/auth/refresh-token sans cookie ni corps → 401 (refresh manquant)")
    void refresh_token_missing_401() throws Exception {
        // Le refresh token vient désormais du cookie HttpOnly (repli sur le corps) ; absent des
        // deux → 401 « non autorisé » (et non plus 400 : le champ de corps n'est plus obligatoire).
        mockMvc.perform(post("/api/auth/refresh-token").contentType(MediaType.APPLICATION_JSON)
                .content("{}"))
            .andExpect(status().isUnauthorized());
    }

    @Test
    @DisplayName("POST /api/auth/refresh-token token expiré (service lève) → 401")
    void refresh_token_expired_401() throws Exception {
        when(authService.refreshToken(anyString())).thenThrow(new RuntimeException("Token expiré"));

        mockMvc.perform(post("/api/auth/refresh-token").contentType(MediaType.APPLICATION_JSON)
                .content("{\"refreshToken\":\"rt\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.success").value(false));
    }
}
