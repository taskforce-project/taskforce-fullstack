package com.taskforce.tf_api.shared.security;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseCookie;
import org.springframework.stereotype.Component;

/**
 * Le cookie qui lie l'état d'une connexion par GitHub ou Google au navigateur qui l'a commencée.
 *
 * <p>Posé au départ ({@code /api/auth/oauth/{provider}/authorize}), il garde une valeur au hasard que la signature de
 * l'état couvre ({@link OAuthLoginService#isStateValid}) ; lu puis effacé au retour ({@code /api/auth/oauth/callback}).
 * Un état reçu d'ailleurs, sans ce cookie, ne vaut rien. {@code HttpOnly}, limité aux routes {@code /api/auth/oauth},
 * il vit le temps de l'aller-retour chez le fournisseur. {@code Secure} et {@code SameSite} suivent le cookie du refresh
 * token ({@link RefreshTokenCookie}) : même site, même réglage.</p>
 */
@Component
public class OAuthStateCookie {

    public static final String NAME = "tf_oauth_state";

    private final boolean secure;
    private final String sameSite;

    public OAuthStateCookie(
            @Value("${auth.refresh-cookie.secure:false}") boolean secure,
            @Value("${auth.refresh-cookie.same-site:Lax}") String sameSite) {
        this.secure = secure;
        this.sameSite = sameSite;
    }

    public ResponseCookie set(String value) {
        return base(value).maxAge(OAuthLoginService.STATE_MAX_AGE).build();
    }

    public ResponseCookie clear() {
        return base("").maxAge(0).build();
    }

    private ResponseCookie.ResponseCookieBuilder base(String value) {
        return ResponseCookie.from(NAME, value)
            .httpOnly(true)
            .secure(secure)
            .sameSite(sameSite)
            .path("/api/auth/oauth");
    }
}
