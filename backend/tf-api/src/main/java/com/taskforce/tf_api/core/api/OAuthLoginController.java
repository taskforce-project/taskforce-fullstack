package com.taskforce.tf_api.core.api;

import java.util.Map;
import java.util.Set;

import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.CookieValue;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.taskforce.tf_api.core.dto.response.AuthResponse;
import com.taskforce.tf_api.core.service.AuthService;
import com.taskforce.tf_api.shared.dto.ApiResponse;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.PublicMessage;
import com.taskforce.tf_api.shared.security.OAuthLoginService;
import com.taskforce.tf_api.shared.security.OAuthStateCookie;
import com.taskforce.tf_api.shared.security.RefreshTokenCookie;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Connexion via un fournisseur externe — flux d'autorisation.
 *
 * <p>Trois points d'entrée, tous publics (ils précèdent l'authentification, par définition) :
 * <ol>
 *   <li>{@code GET /api/auth/oauth/{provider}/authorize} — renvoie l'URL vers laquelle envoyer le
 *       navigateur. Le client ne construit pas cette URL lui-même : elle contient l'état anti-CSRF,
 *       que seul le serveur peut signer.</li>
 *   <li>{@code POST /api/auth/oauth/callback} — reçoit le code d'autorisation récupéré par la page de
 *       rappel, l'échange contre des jetons, et renvoie une session TaskForce.</li>
 *   <li>{@code POST /api/auth/oauth/2fa} : second facteur quand le 2FA est actif. Le rappel ne rend alors
 *       qu'un défi scellé ; ce point d'entrée l'échange, avec le code TOTP, contre la session.</li>
 * </ol>
 *
 * <p><b>Pourquoi l'échange est un POST venant du navigateur, et non une redirection serveur.</b>
 * Keycloak redirige le <i>navigateur</i> vers une URL enregistrée sur le client
 * ({@code http://localhost:3000/*} l'est déjà). La page de rappel du frontend relaie alors le code à
 * cette API, qui seule détient le secret du client Keycloak. Faire porter la redirection finale par
 * l'API aurait imposé d'enregistrer une URL supplémentaire et de rendre les jetons dans une
 * redirection — donc dans une barre d'adresse et un historique.</p>
 */
@RestController
// Connexion par GitHub ou Google via Keycloak : absente de l'app desktop, où le compte se connecte dans la coque.
@Profile("!desktop")
@RequestMapping("/api/auth/oauth")
@RequiredArgsConstructor
@Slf4j
public class OAuthLoginController {

    /**
     * Liste blanche des fournisseurs. Sans elle, le segment d'URL serait recopié tel quel dans
     * {@code kc_idp_hint} : une valeur arbitraire fournie par l'appelant se retrouverait dans une URL
     * que nous demandons au navigateur de suivre.
     */
    private static final Set<String> FOURNISSEURS = Set.of("github", "google");

    private final OAuthLoginService oauthLoginService;
    private final AuthService authService;
    private final RefreshTokenCookie refreshCookie;
    private final OAuthStateCookie stateCookie;

    /** URL de démarrage de la connexion externe ; le cookie lie son état à ce navigateur. */
    @GetMapping("/{provider}/authorize")
    public ResponseEntity<ApiResponse<Map<String, String>>> authorize(
        @PathVariable String provider,
        @RequestParam("redirectUri") String redirectUri
    ) {
        String p = provider == null ? "" : provider.toLowerCase();
        if (!FOURNISSEURS.contains(p)) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(ApiResponse.error("Unsupported provider: " + provider));
        }

        String browser = oauthLoginService.newBrowserBinding();
        String authUrl = oauthLoginService.buildAuthorizationUrl(p, redirectUri, browser);
        return ResponseEntity.ok()
            .header(HttpHeaders.SET_COOKIE, stateCookie.set(browser).toString())
            .body(ApiResponse.success("Authorization URL generated", Map.of("authUrl", authUrl)));
    }

    /** Échange du code d'autorisation contre une session TaskForce. L'état ne sert qu'une fois : son cookie part. */
    @PostMapping("/callback")
    public ResponseEntity<ApiResponse<AuthResponse>> callback(
        @RequestBody CallbackRequest request,
        @CookieValue(name = OAuthStateCookie.NAME, required = false) String browser
    ) {
        String spent = stateCookie.clear().toString();
        if (!oauthLoginService.isStateValid(request.state(), browser)) {
            // Message volontairement identique quelle que soit la cause (état absent, falsifié,
            // expiré, venu d'un autre navigateur) : détailler renseignerait un attaquant sur sa tentative.
            log.warn("Rappel de connexion externe refusé : état anti-CSRF invalide.");
            return refused("The sign-in expired or is invalid. Please start again.", spent);
        }

        Map<String, Object> jetons = oauthLoginService.exchangeCode(request.code(), request.redirectUri());
        if (jetons == null || jetons.get("access_token") == null) {
            return refused("External sign-in failed. Please start again.", spent);
        }

        Map<String, Object> profil = oauthLoginService.fetchUserInfo(String.valueOf(jetons.get("access_token")));
        if (profil == null) {
            return refused("The identity provider returned an unreadable profile.", spent);
        }

        try {
            // 2FA actif : la réponse ne porte qu'un défi scellé, aucun jeton (cf. completeOAuthTwoFactor).
            return withSession(authService.completeOAuthLogin(profil, jetons), spent);
        } catch (BusinessException refusal) {
            // Le message peut nommer l'adresse : le journal n'en garde que la suite.
            log.info("Connexion externe refusée : {}", refusal.getErrorCode());
            return refused(refusal.getMessage(), spent, NEXT.get(refusal.getErrorCode()));
        } catch (Exception e) {
            log.error("Finalisation de la connexion externe impossible : {}", e.getMessage());
            return refused(PublicMessage.of(e), spent);
        }
    }

    /** Ce que la page de rappel propose après un refus : créer un compte, ou choisir un mot de passe. */
    private static final Map<String, String> NEXT = Map.of(AuthService.NEXT_REGISTER, "register", AuthService.NEXT_RESET, "reset");

    private static ResponseEntity<ApiResponse<AuthResponse>> refused(String message, String spent, String next) {
        if (next == null) return refused(message, spent);
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
            .header(HttpHeaders.SET_COOKIE, spent)
            .body(ApiResponse.error(message, AuthResponse.builder().tokenType(null).next(next).build()));
    }

    private static ResponseEntity<ApiResponse<AuthResponse>> refused(String message, String spent) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
            .header(HttpHeaders.SET_COOKIE, spent)
            .body(ApiResponse.error(message));
    }

    /** Second facteur d'une connexion externe : défi scellé + code TOTP contre une session TaskForce. */
    @PostMapping("/2fa")
    public ResponseEntity<ApiResponse<AuthResponse>> twoFactor(@RequestBody TwoFactorRequest request) {
        try {
            return withSession(authService.completeOAuthTwoFactor(request.challenge(), request.totp()));
        } catch (Exception e) {
            log.warn("Second facteur de connexion externe refusé : {}", e.getMessage());
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(ApiResponse.error(PublicMessage.of(e)));
        }
    }

    /** Le refresh token part en cookie HttpOnly (jamais dans le corps), comme le login classique. */
    private ResponseEntity<ApiResponse<AuthResponse>> withSession(AuthResponse reponse, String... cookies) {
        String refresh = reponse.getRefreshToken();
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok();
        for (String cookie : cookies) {
            ok.header(HttpHeaders.SET_COOKIE, cookie);
        }
        if (refresh == null || refresh.isBlank()) {
            return ok.body(ApiResponse.success("Signed in", reponse));
        }
        reponse.setRefreshToken(null);
        return ok.header(HttpHeaders.SET_COOKIE, refreshCookie.set(refresh).toString())
            .body(ApiResponse.success("Signed in", reponse));
    }

    /** Charge utile du rappel. `redirectUri` doit être identique à celle envoyée à l'autorisation. */
    public record CallbackRequest(String code, String state, String redirectUri) { }

    /** Charge utile du second facteur : le défi rendu par le rappel, et le code de l'application TOTP. */
    public record TwoFactorRequest(String challenge, String totp) { }
}
