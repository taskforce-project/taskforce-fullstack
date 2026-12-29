package com.taskforce.tf_api.core.cloud;

import java.util.List;
import java.util.regex.Pattern;

import org.springframework.http.HttpMethod;
import org.springframework.http.server.PathContainer;
import org.springframework.http.server.RequestPath;
import org.springframework.web.util.pattern.PathPattern;
import org.springframework.web.util.pattern.PathPatternParser;

/**
 * Les routes du service en ligne (profil {@code cloud}) : ce qui doit rester en ligne quand le travail se fait dans l'app
 * desktop (le CEO, 06/12/2026). Les comptes et la connexion de l'app y vivent ; le reste du backend (espaces, projets,
 * IA, agents, Brain OS) n'y répond pas.
 *
 * <p>Une liste de routes exactes, méthode et motif, tels que les contrôleurs les déclarent : une route ajoutée au
 * backend, même à côté d'une route du compte, reste fermée en ligne tant qu'on ne l'ajoute pas ici (R159 sur #569, M1).
 * {@code CloudRoutesMappingTest} parcourt chaque route des contrôleurs et vérifie que seules celles-ci passent.</p>
 */
public final class CloudRoutes {

    /** Une route servie en ligne : sa méthode et son motif, celui du contrôleur. */
    record Route(HttpMethod method, String pattern, PathPattern parsed) {

        boolean matches(HttpMethod asked, PathContainer path) {
            return method.equals(asked) && parsed.matches(path);
        }
    }

    static final List<Route> OPEN = List.of(
        // La connexion : le défi de l'inscription, l'inscription et son code, le mot de passe et sa réinitialisation, le
        // renouvellement de la session et la déconnexion.
        route(HttpMethod.GET, "/api/auth/challenge"),
        route(HttpMethod.POST, "/api/auth/register"),
        route(HttpMethod.POST, "/api/auth/verify-otp"),
        route(HttpMethod.POST, "/api/auth/resend-otp"),
        route(HttpMethod.POST, "/api/auth/login"),
        route(HttpMethod.POST, "/api/auth/refresh-token"),
        route(HttpMethod.POST, "/api/auth/logout"),
        route(HttpMethod.POST, "/api/auth/forgot-password"),
        route(HttpMethod.POST, "/api/auth/reset-password"),
        // GitHub et Google, et la double authentification qui les suit.
        route(HttpMethod.GET, "/api/auth/oauth/{provider}/authorize"),
        route(HttpMethod.POST, "/api/auth/oauth/callback"),
        route(HttpMethod.POST, "/api/auth/oauth/2fa"),
        // La connexion par passkey.
        route(HttpMethod.POST, "/api/auth/passkey/options"),
        route(HttpMethod.POST, "/api/auth/passkey/login"),
        // La session de l'app desktop : le jeton, sa relecture, sa révocation, et la licence de l'équipe du compte, que
        // l'app demande avec sa relecture (modules/licensing).
        route(HttpMethod.POST, "/api/auth/desktop/token"),
        route(HttpMethod.POST, "/api/auth/desktop/session"),
        route(HttpMethod.POST, "/api/auth/desktop/revoke"),
        route(HttpMethod.POST, "/api/auth/desktop/license"),
        // Le paiement de l'équipe depuis l'app desktop : le Checkout et le portail de Stripe (modules/billing), avec le
        // jeton de la session dans le corps, comme la licence.
        route(HttpMethod.POST, "/api/auth/desktop/billing/checkout"),
        route(HttpMethod.POST, "/api/auth/desktop/billing/portal"),
        // Ce que coûte un siège, que l'app montre avant le paiement, sans session.
        route(HttpMethod.GET, "/api/auth/desktop/billing/prices"),
        // Le compte : la personne, la double authentification, les passkeys, les ordinateurs connectés à l'app desktop.
        // Ni le profil (nom, avatar), ni l'onboarding : la page du compte ne les montre pas.
        route(HttpMethod.GET, "/api/users/me"),
        route(HttpMethod.GET, "/api/users/me/2fa"),
        route(HttpMethod.POST, "/api/users/me/2fa/setup"),
        route(HttpMethod.POST, "/api/users/me/2fa/confirm"),
        route(HttpMethod.DELETE, "/api/users/me/2fa"),
        route(HttpMethod.GET, "/api/users/me/passkeys"),
        route(HttpMethod.POST, "/api/users/me/passkeys/options"),
        route(HttpMethod.POST, "/api/users/me/passkeys"),
        route(HttpMethod.DELETE, "/api/users/me/passkeys/{passkeyId}"),
        route(HttpMethod.GET, "/api/users/me/desktop-sessions"),
        route(HttpMethod.POST, "/api/users/me/desktop-sessions/authorize"),
        route(HttpMethod.DELETE, "/api/users/me/desktop-sessions/{sessionId}"),
        // Le RGPD : l'export, la suppression du compte et sa restauration.
        route(HttpMethod.GET, "/api/gdpr/export"),
        route(HttpMethod.DELETE, "/api/gdpr/account"),
        route(HttpMethod.POST, "/api/gdpr/account/restore"),
        // Les webhooks de Stripe, ouverts sans jeton : leur signature dit qu'ils viennent de Stripe (modules/billing).
        route(HttpMethod.POST, "/api/stripe/webhook"),
        // Les erreurs du navigateur, journalisées par le backend.
        route(HttpMethod.POST, "/api/logs/client"),
        // Le document de métadonnées client des connexions MCP de l'app desktop, que les éditeurs lisent à cette adresse
        // pour les connexions qui la nomment ; l'app présente celui du site (application-desktop.yml, cimd-url).
        route(HttpMethod.GET, "/api/mcp/oauth/desktop-client.json"),
        // Les sondes des conteneurs (Actuator, hors des contrôleurs).
        route(HttpMethod.GET, "/livez"),
        route(HttpMethod.GET, "/readyz")
    );

    /**
     * Un chemin écrit en clair : des segments de caractères non réservés (RFC 3986, §2.3), séparés par une seule barre.
     * Ni {@code %}, ni {@code ;}, ni barre oblique inverse, ni segment vide : aucune route du compte n'en a besoin, et
     * chacun laisse un serveur lire le chemin autrement que ce filtre (R159 sur #569, B1 : {@code %74okens} passait).
     */
    private static final Pattern PLAIN_PATH = Pattern.compile("(?:/[A-Za-z0-9._~-]+)+");

    private CloudRoutes() {
    }

    private static Route route(HttpMethod method, String pattern) {
        return new Route(method, pattern, PathPatternParser.defaultInstance.parse(pattern));
    }

    /**
     * La route est servie par le service en ligne. {@code requestUri} : l'URI telle qu'elle arrive, sans la requête ; la
     * décision porte sur le chemin que Spring MVC apparie.
     */
    public static boolean isOpen(String method, String requestUri) {
        if (method == null || requestUri == null || !PLAIN_PATH.matcher(requestUri).matches()) {
            return false;
        }
        PathContainer path = RequestPath.parse(requestUri, null).pathWithinApplication();
        boolean dotSegment = path.elements().stream()
            .filter(PathContainer.PathSegment.class::isInstance)
            .map(element -> ((PathContainer.PathSegment) element).valueToMatch())
            .anyMatch(segment -> ".".equals(segment) || "..".equals(segment));
        if (dotSegment) {
            return false;
        }
        HttpMethod asked = HttpMethod.valueOf(method);
        return OPEN.stream().anyMatch(route -> route.matches(asked, path));
    }

    /**
     * La demande préalable d'un navigateur (CORS) passe quand la méthode qu'elle annonce est servie sur ce chemin ; sans
     * méthode annoncée, elle ne demande rien que le service serve.
     */
    public static boolean isOpenPreflight(String announcedMethod, String requestUri) {
        return announcedMethod != null && !announcedMethod.isBlank() && isOpen(announcedMethod.trim(), requestUri);
    }
}
