package com.taskforce.tf_api.core.api;

import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.AuthService;
import com.taskforce.tf_api.core.service.TwoFactorService;
import com.taskforce.tf_api.core.service.UserService;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.security.JwtIdentityResolver;
import com.taskforce.tf_api.shared.security.OAuthLoginService;
import com.taskforce.tf_api.core.dto.response.AuthResponse;
import com.taskforce.tf_api.shared.security.OAuthStateCookie;
import com.taskforce.tf_api.shared.security.RefreshTokenCookie;
import com.taskforce.tf_api.shared.security.SecurityConfig;

import jakarta.ws.rs.ProcessingException;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Tranche web des points d'entrée publics (connexion externe OAuth) et utilisateur. Vérifie le
 * routage et les gardes de bordure : liste blanche des fournisseurs, état anti-CSRF, exigence
 * d'authentification. L'OAuth est dans PUBLIC_MATCHERS (chaîne @Order(1)) → aucun JWT attendu ;
 * /users/** reste authentifié.
 */
@WebMvcTest({OAuthLoginController.class, UserController.class})
@Import({SecurityConfig.class, RefreshTokenCookie.class, OAuthStateCookie.class})
@ActiveProfiles("test")
@DisplayName("Controllers publics + utilisateur (@WebMvcTest)")
class AuthUserControllersWebMvcTest {

    @Autowired private MockMvc mockMvc;

    @MockitoBean private OAuthLoginService oauthLoginService;
    @MockitoBean private AuthService authService;
    @MockitoBean private UserService userService;
    @MockitoBean private TwoFactorService twoFactorService;
    @MockitoBean private JwtIdentityResolver identityResolver;
    // Requis pour instancier WorkspaceAccessInterceptor (WebMvcConfig chargé dans la slice), même si
    // aucune route testée ici n'est sous /api/workspaces/** → l'intercepteur ne s'applique pas.
    @MockitoBean private UserRepository userRepository;
    @MockitoBean private WorkspaceRepository workspaceRepository;
    @MockitoBean private WorkspaceMemberRepository workspaceMemberRepository;

    private static final String EMAIL = "dev@it.dev";

    // ── OAuth (public) ──────────────────────────────────────────────────────────

    @Test
    @DisplayName("GET oauth authorize — fournisseur hors liste blanche → 400")
    void oauth_unsupported_provider_400() throws Exception {
        mockMvc.perform(get("/api/auth/oauth/twitter/authorize").param("redirectUri", "http://localhost:3000/cb"))
            .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("GET oauth authorize : github → 200 + authUrl, et l'état lié à ce navigateur par un cookie HttpOnly")
    void oauth_github_authorize_200() throws Exception {
        when(oauthLoginService.newBrowserBinding()).thenReturn("browser-1");
        when(oauthLoginService.buildAuthorizationUrl(eq("github"), anyString(), eq("browser-1"))).thenReturn("http://kc/auth?x=1");
        mockMvc.perform(get("/api/auth/oauth/github/authorize").param("redirectUri", "http://localhost:3000/cb"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.authUrl").value("http://kc/auth?x=1"))
            .andExpect(header().string("Set-Cookie", org.hamcrest.Matchers.allOf(
                org.hamcrest.Matchers.startsWith(OAuthStateCookie.NAME + "=browser-1"),
                org.hamcrest.Matchers.containsString("HttpOnly"),
                org.hamcrest.Matchers.containsString("Path=/api/auth/oauth"))));
    }

    @Test
    @DisplayName("POST oauth callback — état anti-CSRF invalide → 400")
    void oauth_callback_invalid_state_400() throws Exception {
        when(oauthLoginService.isStateValid(any(), any())).thenReturn(false);
        mockMvc.perform(post("/api/auth/oauth/callback")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"c\",\"state\":\"bad\",\"redirectUri\":\"http://localhost:3000/cb\"}"))
            .andExpect(status().isBadRequest())
            // Le cookie reste : la connexion commencée dans un autre onglet peut encore finir.
            .andExpect(header().doesNotExist("Set-Cookie"));
        verify(oauthLoginService, never()).exchangeCode(any(), any());
    }

    @Test
    @DisplayName("POST oauth callback : l'état est vérifié avec le cookie de ce navigateur, qui part ensuite")
    void oauth_callback_checksTheStateWithThisBrowsersCookie() throws Exception {
        providerAnswers();
        when(authService.completeOAuthLogin(any(), any())).thenReturn(AuthResponse.builder().accessToken("at").build());

        mockMvc.perform(post("/api/auth/oauth/callback")
                .cookie(new jakarta.servlet.http.Cookie(OAuthStateCookie.NAME, "browser-1"))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"c\",\"state\":\"s\",\"redirectUri\":\"http://localhost:3000/cb\"}"))
            .andExpect(status().isOk())
            .andExpect(header().string("Set-Cookie", org.hamcrest.Matchers.startsWith(OAuthStateCookie.NAME + "=;")));
        verify(oauthLoginService).isStateValid("s", "browser-1");
    }

    /** Une connexion externe qui arrive jusqu'au compte TaskForce : l'état, le code et le profil sont bons. */
    private void providerAnswers() {
        when(oauthLoginService.isStateValid(any(), any())).thenReturn(true);
        when(oauthLoginService.exchangeCode(any(), any())).thenReturn(Map.of("access_token", "at"));
        when(oauthLoginService.fetchUserInfo(any())).thenReturn(Map.of("email", EMAIL));
    }

    static Stream<Arguments> providerFailures() {
        return Stream.of(
            Arguments.of(new DataIntegrityViolationException(
                "could not execute statement [ERROR: duplicate key value violates unique constraint \"users_keycloak_id_key\"]"),
                "An unexpected error occurred. Please try again later."),
            Arguments.of(new ProcessingException(
                "RESTEASY004655: Unable to invoke request: org.apache.http.NoHttpResponseException: keycloak:8080 failed to respond"),
                "The identity service is unavailable. Please try again later."),
            Arguments.of(new RuntimeException(
                "The email address of your external account isn't verified. Verify it at the provider, then try again."),
                "The email address of your external account isn't verified. Verify it at the provider, then try again."));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("providerFailures")
    @DisplayName("POST oauth callback : la personne lit notre texte, jamais celui de la base ou de Keycloak")
    void oauth_callback_failure_saysOurText(Exception failure, String said) throws Exception {
        providerAnswers();
        when(authService.completeOAuthLogin(any(), any())).thenThrow(failure);

        mockMvc.perform(post("/api/auth/oauth/callback")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"c\",\"state\":\"s\",\"redirectUri\":\"http://localhost:3000/cb\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.message").value(said));
    }

    @ParameterizedTest(name = "{0} : {1}")
    @CsvSource({"SIGN_IN_NEXT_REGISTER, register", "SIGN_IN_NEXT_RESET, reset"})
    @DisplayName("POST oauth callback : un refus dit ce qui aide ensuite, sans jeton")
    void oauth_callback_refusal_saysWhatHelpsNext(String code, String next) throws Exception {
        providerAnswers();
        when(authService.completeOAuthLogin(any(), any())).thenThrow(new BusinessException(code, "Refused."));

        mockMvc.perform(post("/api/auth/oauth/callback")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"c\",\"state\":\"s\",\"redirectUri\":\"http://localhost:3000/cb\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.message").value("Refused."))
            .andExpect(jsonPath("$.data.next").value(next))
            .andExpect(jsonPath("$.data.accessToken").doesNotExist())
            .andExpect(header().doesNotExist("Set-Cookie"));
    }

    @Test
    @DisplayName("POST oauth callback : un refus sans suite connue ne porte aucune donnée")
    void oauth_callback_otherRefusal_carriesNoData() throws Exception {
        providerAnswers();
        when(authService.completeOAuthLogin(any(), any())).thenThrow(new BusinessException("Refused."));

        mockMvc.perform(post("/api/auth/oauth/callback")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"c\",\"state\":\"s\",\"redirectUri\":\"http://localhost:3000/cb\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.data").doesNotExist());
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("providerFailures")
    @DisplayName("POST oauth 2fa : la personne lit notre texte, jamais celui de la base ou de Keycloak")
    void oauth_twoFactor_failure_saysOurText(Exception failure, String said) throws Exception {
        when(authService.completeOAuthTwoFactor(any(), any())).thenThrow(failure);

        mockMvc.perform(post("/api/auth/oauth/2fa")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"challenge\":\"ch\",\"totp\":\"123456\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.message").value(said));
    }

    // ── User (authentifié) ──────────────────────────────────────────────────────

    @Test
    @DisplayName("GET /users/me → 200")
    void user_me_200() throws Exception {
        when(identityResolver.resolveEmail(any())).thenReturn(EMAIL);
        when(userService.getByEmail(EMAIL)).thenReturn(null);
        mockMvc.perform(get("/api/users/me").with(jwt().jwt(b -> b.claim("email", EMAIL))))
            .andExpect(status().isOk());
    }

    @ParameterizedTest(name = "{0} = « {1} »")
    @CsvSource({
        "firstName, '', The first name can't be empty",
        "firstName, '   ', The first name can't be empty",
        "lastName, '', The last name can't be empty",
        "lastName, '  ', The last name can't be empty",
    })
    @DisplayName("PATCH /users/me : un prénom ou un nom vide est refusé, et rien n'est enregistré")
    void user_patch_blankName_400(String field, String value, String message) throws Exception {
        mockMvc.perform(patch("/api/users/me").with(jwt().jwt(b -> b.claim("email", EMAIL)))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"" + field + "\": \"" + value + "\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.validationErrors." + field + "[0]").value(message));

        verify(userService, never()).updateUserByEmail(anyString(), any());
    }

    @Test
    @DisplayName("PATCH /users/me : un nom absent reste permis, seul le champ envoyé change")
    void user_patch_withoutNames_200() throws Exception {
        when(identityResolver.resolveEmail(any())).thenReturn(EMAIL);
        mockMvc.perform(patch("/api/users/me").with(jwt().jwt(b -> b.claim("email", EMAIL)))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"firstName\": \"Ada\", \"displayName\": \"Ada L.\"}"))
            .andExpect(status().isOk());

        verify(userService).updateUserByEmail(eq(EMAIL), any());
    }

    @Test
    @DisplayName("GET /users/search → 200")
    void user_search_200() throws Exception {
        when(userService.searchUsers(anyString(), any())).thenReturn(List.of());
        mockMvc.perform(get("/api/users/search").param("q", "al").with(jwt().jwt(b -> b.claim("email", EMAIL))))
            .andExpect(status().isOk());
    }

    @Test
    @DisplayName("GET /users/search sans q → 400 qui nomme le paramètre, pas 500")
    void user_search_without_q_400() throws Exception {
        mockMvc.perform(get("/api/users/search").with(jwt().jwt(b -> b.claim("email", EMAIL))))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.message").value("The request parameter 'q' is required."));
    }

    @Test
    @DisplayName("GET /users/me sans JWT → 401")
    void user_me_unauthenticated_401() throws Exception {
        mockMvc.perform(get("/api/users/me")).andExpect(status().isUnauthorized());
    }
}
