package com.taskforce.tf_api.shared.security;

import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.ProviderManager;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2TokenValidator;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.server.resource.authentication.BearerTokenAuthenticationToken;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationProvider;
import org.springframework.security.oauth2.server.resource.web.authentication.BearerTokenAuthenticationFilter;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter;

@Configuration
@EnableWebSecurity
public class SecurityConfig {

    // Aucun réglage ne désactive l'authentification. L'ancien `keycloak.enabled=false` ouvrait toutes les routes
    // sans jeton : une seule variable mal posée chez un hébergeur suffisait (OSS-1.4). Les tests simulent le jeton.

    // Pas de jeton CSRF dans les trois chaînes : une requête n'est authentifiée que par son en-tête `Authorization`,
    // qu'un navigateur n'ajoute jamais de lui-même à une requête venue d'un autre site. Seul cookie : le refresh token
    // (RefreshTokenCookie, HttpOnly, SameSite=Lax, limité à /api/auth sur l'hôte de l'API), qui ne fait que renouveler
    // une session dont la réponse reste illisible hors de l'origine admise par le CORS.

    /** Adresse INTERNE de Keycloak (réseau Docker) — sert à récupérer les clés (JWKS), appel serveur. */
    @Value("${keycloak.url:http://localhost:8080}")
    private String keycloakUrl;

    /**
     * Adresse PUBLIQUE de Keycloak — celle que le navigateur joint, et donc l'{@code issuer} que
     * portent les jetons. Distincte de {@link #keycloakUrl}. Repli sur l'interne si non définie, ce
     * qui préserve le comportement des environnements à URL unique (prod derrière un seul domaine).
     */
    @Value("${keycloak.public-url:${keycloak.url:http://localhost:8080}}")
    private String keycloakPublicUrl;

    @Value("${keycloak.realm:taskforce}")
    private String keycloakRealm;

    /** Client confidentiel du backend : les jetons des personnes sont obtenus par lui (cf. {@link AuthorizedPartyValidator}). */
    @Value("${keycloak.client-id:}")
    private String keycloakClientId;

    /** Préfixe des clients des runners de Claude Code ({@code tf-runner-<nom>}), seuls autres clients admis. */
    @Value("${delivery.local-runner.client-prefix:tf-runner-}")
    private String runnerClientPrefix;

    /**
     * Filtres à exécuter juste après l'authentification du bearer (cf. {@link PostAuthenticationFilter}).
     * Vide tant qu'aucune fonctionnalité n'en déclare : la chaîne protégée est alors inchangée.
     */
    @Autowired
    private ObjectProvider<PostAuthenticationFilter> postAuthenticationFilters;

    /**
     * Bearers qui ne sont pas des JWT de Keycloak (jeton personnel, OSS-5.1), essayés avant le décodeur JWT
     * (cf. {@link BearerTokenAuthenticator}). Vide : seul le décodeur JWT authentifie.
     */
    @Autowired
    private ObjectProvider<BearerTokenAuthenticator> bearerTokenAuthenticators;

    /**
     * JwtDecoder RS256 adossé au JWK Set de Keycloak : valide les access tokens <b>émis par
     * Keycloak</b> (clé asymétrique, rotation gérée par l'IdP) au lieu des anciens tokens HS512
     * auto-émis (clé symétrique — dette PC-019 / TF-SEC-009, supprimée).
     *
     * <p>La signature est vérifiée via les clés publiques exposées sur {@code /protocol/openid-connect/certs},
     * et l'{@code issuer} est validé (défense contre un token signé par un autre realm/IdP). Le client qui a obtenu le
     * jeton aussi : le backend ou un runner, jamais un jeton du même realm obtenu ailleurs, qui contournerait la double
     * authentification de l'app ({@link AuthorizedPartyValidator}).</p>
     *
     * <p><b>Issuer public, clés internes — le piège interne/public, encore.</b> Depuis que le realm
     * porte un {@code frontendUrl} fixe (URL publique), <b>tous</b> les jetons — connexion classique
     * (ROPC) comme connexion externe (GitHub) — ont {@code iss = URL publique}. L'issuer attendu doit
     * donc être l'URL <b>publique</b>. Les clés, elles, se récupèrent sur l'adresse <b>interne</b> :
     * le backend joint {@code keycloak:8080}, jamais {@code localhost:8180} (qui, dans le conteneur,
     * désigne le conteneur lui-même). Confondre les deux rejetait les jetons du navigateur, ou rendait
     * le JWKS injoignable. Auparavant l'issuer était bâti sur l'URL interne et les jetons ROPC, émis
     * en interne, correspondaient par <b>coïncidence</b> ; le jour où l'issuer est devenu public
     * (nécessaire à la connexion externe), la coïncidence a cessé et toute l'authentification tombait.</p>
     */
    @Bean
    public JwtDecoder jwtDecoder() {
        String issuer = keycloakPublicUrl + "/realms/" + keycloakRealm;
        String jwkSetUri = keycloakUrl + "/realms/" + keycloakRealm + "/protocol/openid-connect/certs";

        NimbusJwtDecoder decoder = NimbusJwtDecoder.withJwkSetUri(jwkSetUri).build();
        OAuth2TokenValidator<Jwt> withIssuer = JwtValidators.createDefaultWithIssuer(issuer);
        decoder.setJwtValidator(new DelegatingOAuth2TokenValidator<>(
            withIssuer, new AuthorizedPartyValidator(keycloakClientId, runnerClientPrefix)));
        return decoder;
    }

    // Endpoints publics partagés entre les deux configurations
    private static final String[] PUBLIC_MATCHERS = {
        "/api/auth/**",
        // Preview publique d'une invitation : l'invité clique le lien du mail sans être connecté
        // (il n'a parfois pas encore de compte). Un seul segment `*` → seul GET /api/invitations/{token}
        // est public ; POST /api/invitations/{token}/accept (2 segments) reste authentifié (JWT requis). WS-03/04.
        "/api/invitations/*",
        "/api/files/brain/**",
        // Avatars servis en <img> (impossible d'y joindre un Bearer) → publics, comme les fichiers Brain.
        // La clé Minio dérive de l'userId ; l'endpoint renvoie 404 si absent (cf. FileController#getAvatar).
        "/api/files/avatars/*",
        // En prod, l'actuator vit sur le port de gestion (management.server.port), jamais publié : sur le port
        // de l'API ces chemins répondent 404. Seules les sondes /livez et /readyz restent sur le port de l'API.
        "/actuator/**",
        "/livez",
        "/readyz",
        "/swagger-ui/**",
        "/v3/api-docs/**",
        "/api-docs/**",
        "/ws/**",
        "/ws-sockjs/**",
        "/api/integrations/github/callback",
        "/api/integrations/slack/callback",
        // Callback OAuth des serveurs MCP (TF-MCP-02) : le fournisseur y redirige le navigateur ;
        // tout est résolu depuis le `state` (anti-CSRF), aucun JWT possible sur cette redirection.
        "/api/mcp/oauth/callback",
        // Nos documents de métadonnées client (CIMD) : le serveur d'autorisation d'un éditeur les lit (TF-J2-12).
        "/api/mcp/oauth/client.json",
        "/api/mcp/oauth/desktop-client.json",
        // Les webhooks de Stripe : aucun jeton possible, la signature du corps (STRIPE_WEBHOOK_SECRET) les authentifie.
        "/api/stripe/webhook"
    };

    // CSP stricte pour une API REST (pas de HTML servi — aucune ressource active autorisée)
    private static final String API_CSP =
        "default-src 'none'; frame-ancestors 'none'; form-action 'none'";

    private static void applySecurityHeaders(HttpSecurity http) throws Exception {
        http.headers(headers -> headers
            .httpStrictTransportSecurity(hsts -> hsts
                .includeSubDomains(true)
                .maxAgeInSeconds(31_536_000)
                .preload(true)
            )
            .frameOptions(frame -> frame.deny())
            .contentTypeOptions(Customizer.withDefaults())
            .referrerPolicy(referrer -> referrer
                .policy(ReferrerPolicyHeaderWriter.ReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN)
            )
            .contentSecurityPolicy(csp -> csp.policyDirectives(API_CSP))
            .permissionsPolicy(permissions -> permissions
                .policy("camera=(), microphone=(), geolocation=(), payment=(), usb=(), screen-wake-lock=()")
            )
        );
    }

    /**
     * Filter chain PRIORITAIRE pour « mes invitations » (user-centric → JWT obligatoire).
     *
     * <p>{@code GET /api/invitations/mine} n'a qu'<b>un seul segment</b> après {@code /api/invitations/},
     * il matchait donc le motif public {@code /api/invitations/*} (prévu pour la seule preview par token
     * {@code GET /api/invitations/&#123;token&#125;}) → la requête tombait dans la chaîne publique, sans
     * traitement du JWT → {@code @AuthenticationPrincipal Jwt} <b>null</b> → {@code NullPointerException}
     * (500). Cette chaîne {@code @Order(0)} capte {@code /mine} <b>avant</b> la chaîne publique et exige
     * l'authentification, si bien que le JWT du membre connecté est bien décodé.</p>
     */
    @Bean
    @Order(0)
    public SecurityFilterChain myInvitationsFilterChain(HttpSecurity http) throws Exception {
        applySecurityHeaders(http);
        http
            .securityMatcher("/api/invitations/mine", "/api/invitations/mine/**")
            .cors(Customizer.withDefaults())
            .authorizeHttpRequests(authz -> authz.anyRequest().authenticated())
            .oauth2ResourceServer(oauth2 -> oauth2.jwt(jwt -> jwt.decoder(jwtDecoder())))
            .csrf(csrf -> csrf.disable())
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS));

        return http.build();
    }

    /**
     * Filter chain prioritaire pour les endpoints publics.
     */
    @Bean
    @Order(1)
    public SecurityFilterChain publicEndpointsFilterChain(HttpSecurity http) throws Exception {
        applySecurityHeaders(http);
        http
            .securityMatcher(PUBLIC_MATCHERS)
            .cors(Customizer.withDefaults())
            .csrf(csrf -> csrf.disable())
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(authz -> authz.anyRequest().permitAll());

        return http.build();
    }

    /**
     * Filter chain pour les endpoints authentifiés.
     * Le JwtDecoder HS512 est injecté explicitement pour éviter que Spring
     * n'utilise le décodeur RS256 auto-configuré depuis l'issuer Keycloak.
     */
    @Bean
    @Order(2)
    public SecurityFilterChain protectedEndpointsFilterChain(HttpSecurity http) throws Exception {
        applySecurityHeaders(http);
        AuthenticationManager bearerManager = bearerAuthenticationManager();
        http
            .cors(Customizer.withDefaults())
            .authorizeHttpRequests(authz -> authz.anyRequest().authenticated())
            .oauth2ResourceServer(oauth2 -> oauth2.authenticationManagerResolver(request -> bearerManager))
            .csrf(csrf -> csrf.disable())
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS));

        // Après le bearer, avant l'autorisation : le principal est connu, et peut encore être resserré
        // (session déléguée d'un runner, ADR-013).
        postAuthenticationFilters.orderedStream()
            .forEach(filter -> http.addFilterAfter(filter, BearerTokenAuthenticationFilter.class));

        return http.build();
    }

    /**
     * Authentifie le bearer de la chaîne protégée : un authentificateur qui reconnaît la forme du jeton le prend
     * (jeton personnel), sinon le décodeur JWT de Keycloak, comme avant. Le jeton personnel ne sort jamais de
     * cette chaîne : la chaîne des invitations et les routes publiques ne connaissent que le JWT.
     */
    private AuthenticationManager bearerAuthenticationManager() {
        AuthenticationManager jwtManager = new ProviderManager(new JwtAuthenticationProvider(jwtDecoder()));
        return authentication -> {
            if (authentication instanceof BearerTokenAuthenticationToken bearer) {
                String token = bearer.getToken();
                for (BearerTokenAuthenticator authenticator : bearerTokenAuthenticators.orderedStream().toList()) {
                    if (authenticator.supports(token)) {
                        return authenticator.authenticate(token);
                    }
                }
            }
            return jwtManager.authenticate(authentication);
        };
    }
}
