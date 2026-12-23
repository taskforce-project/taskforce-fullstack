package com.taskforce.tf_api.shared.security;

import io.github.bucket4j.Bandwidth;
import io.github.bucket4j.Bucket;
import io.github.bucket4j.BucketConfiguration;
import io.github.bucket4j.ConsumptionProbe;
import io.github.bucket4j.TimeMeter;
import io.github.bucket4j.distributed.proxy.ProxyManager;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.PathContainer;
import org.springframework.http.server.RequestPath;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.time.Duration;
import java.util.EnumMap;
import java.util.HexFormat;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import com.taskforce.tf_api.shared.util.LogSafe;

/**
 * Filtre de rate limiting par adresse IP ({@link ClientAddress}) ; un réseau IPv6 (/64), celui d'une connexion, compte
 * comme une adresse.
 *
 * Limites appliquées (par IP) :
 *  - /api/auth/login, /oauth/2fa  → 10 req / 60 s  (brute force protection)
 *  - /api/auth/register           → 10 req / 60 s
 *  - /api/auth/forgot-password, /reset-password → 10 req / 60 s
 *  - /api/auth/verify-otp         → 10 req / 60 s
 *  - /api/auth/resend-otp         → 10 req / 60 s
 *  - /api/auth/runner/**          → 10 req / 60 s  (jeton machine d'un runner local, ADR-013)
 *  - /api/auth/passkey/login     → 10 req / 60 s  (connexion par passkey)
 *  - /api/auth/passkey/options   → 30 req / 60 s  (défi demandé à chaque affichage de la page de connexion)
 *  - /api/auth/desktop/token, /revoke → 10 req / 60 s  (code à usage unique de l'app de bureau)
 *  - /api/auth/refresh-token      → 20 req / 60 s  (clients silencieux fréquents)
 *  - /api/auth/desktop/session    → 20 req / 60 s  (l'app de bureau vérifie sa session)
 *  - /api/auth/desktop/license    → 20 req / 60 s, à part (l'app de bureau relit sa licence avec sa session)
 *  - /api/auth/desktop/billing/** → 10 req / 60 s  (chaque demande ouvre une session chez Stripe)
 *  - endpoints IA (smart-assign)  → 20 req / 60 s
 *  - autres endpoints             → 200 req / 60 s (protection DDoS léger)
 */
@Slf4j
public class RateLimitFilter extends OncePerRequestFilter {

    private static final Duration WINDOW = Duration.ofMinutes(1);

    // Mode local (mono-instance) : buckets en mémoire, un par profil et par adresse.
    private final Map<RateProfile, Map<String, Bucket>> localBuckets = new EnumMap<>(RateProfile.class);
    private final TimeMeter clock;
    private final AtomicLong lastCleaning;

    // Mode distribué (multi-instances) — buckets partagés via Redis. null → mode local. TF-SEC-011.
    private final ProxyManager<String> proxyManager;

    private final ClientAddress clientAddress;

    /** Mode distribué si {@code proxyManager} non null (buckets Redis partagés), sinon local. */
    public RateLimitFilter(ProxyManager<String> proxyManager, ClientAddress clientAddress) {
        this(proxyManager, clientAddress, TimeMeter.SYSTEM_MILLISECONDS);
    }

    RateLimitFilter(ProxyManager<String> proxyManager, ClientAddress clientAddress, TimeMeter clock) {
        this.proxyManager = proxyManager;
        this.clientAddress = clientAddress;
        this.clock = clock;
        this.lastCleaning = new AtomicLong(clock.currentTimeNanos());
        for (RateProfile profile : RateProfile.values()) {
            localBuckets.put(profile, new ConcurrentHashMap<>());
        }
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain chain) throws ServletException, IOException {
        String ip = clientAddress.of(request);
        String path = matchedPath(request);

        RateProfile profile = profileFor(path);
        Bucket bucket = resolveBucket(counted(ip), profile);

        ConsumptionProbe probe = bucket.tryConsumeAndReturnRemaining(1);
        if (probe.isConsumed()) {
            // Le client peut ainsi lever le pied AVANT le mur, plutôt que de le découvrir en 429.
            response.setHeader("X-RateLimit-Remaining", String.valueOf(probe.getRemainingTokens()));
            chain.doFilter(request, response);
        } else {
            // `refillIntervally` rend tous les jetons d'un coup en fin de fenêtre : l'attente réelle
            // va de 0 à 60 s. Sans Retry-After, le client ne peut que deviner — et réessayer trop tôt.
            long waitSeconds = Math.max(1, TimeUnit.NANOSECONDS.toSeconds(probe.getNanosToWaitForRefill()));
            log.warn("Rate limit dépassé : ip={} path={} profile={} retryAfter={}s", LogSafe.of(ip), LogSafe.of(path), profile, waitSeconds);
            response.setStatus(HttpStatus.TOO_MANY_REQUESTS.value());
            response.setHeader("Retry-After", String.valueOf(waitSeconds));
            response.setHeader("X-RateLimit-Remaining", "0");
            response.setContentType("application/json");
            response.getWriter().write(
                "{\"error\":\"Too Many Requests\",\"message\":\"Rate limit reached. Retry in "
                    + waitSeconds + "s.\",\"retryAfterSeconds\":" + waitSeconds + "}");
        }
    }

    /**
     * Les préflights CORS ne sont pas des actions utilisateur : le navigateur en émet un par requête
     * non simple, sur une origine différente (localhost:3000 → localhost:8080). Les compter revenait
     * à diviser par deux le quota réel — l'utilisateur atteignait la limite deux fois plus vite, sans
     * qu'aucun appel métier supplémentaire n'ait été fait.
     */
    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return HttpMethod.OPTIONS.matches(request.getMethod());
    }

    // =========================================================================

    private enum RateProfile {
        AUTH_STRICT(10),   // login, register, mot de passe oublié, codes reçus par e-mail ou de l'application 2FA
        AUTH_REFRESH(20),  // refresh-token
        PASSKEY_CHALLENGE(30), // défi de connexion par passkey, à part : il ne réduit pas le quota de la connexion
        LICENSE(20),       // licence de l'app de bureau, à part : elle ne réduit pas le quota de la relecture de session
        AI(20),            // smart-assign, assistant
        DEFAULT(200);

        private final int perMinute;

        RateProfile(int perMinute) {
            this.perMinute = perMinute;
        }
    }

    /** Le chemin que Spring MVC apparie à une route : chaque segment décodé, sans ses paramètres ({@code ;a=b}). */
    private static String matchedPath(HttpServletRequest request) {
        StringBuilder path = new StringBuilder();
        for (PathContainer.Element element : RequestPath.parse(request.getRequestURI(), null).pathWithinApplication().elements()) {
            path.append(element instanceof PathContainer.PathSegment segment ? segment.valueToMatch() : element.value());
        }
        return path.toString();
    }

    private RateProfile profileFor(String path) {
        if (path.startsWith("/api/auth/login")
                || path.startsWith("/api/auth/register")
                || path.startsWith("/api/auth/oauth/2fa")
                || path.startsWith("/api/auth/forgot-password")
                || path.startsWith("/api/auth/reset-password")
                || path.startsWith("/api/auth/verify-otp")
                || path.startsWith("/api/auth/resend-otp")
                // Jeton machine d'un runner local (ADR-013) : échange d'un secret, même risque qu'un login.
                || path.startsWith("/api/auth/runner/")
                || path.startsWith("/api/auth/passkey/login")
                || path.startsWith("/api/auth/desktop/token")
                || path.startsWith("/api/auth/desktop/revoke")
                // Le paiement et le portail ouvrent chacun une session chez Stripe : pas plus qu'une connexion.
                || path.startsWith("/api/auth/desktop/billing/")) {
            return RateProfile.AUTH_STRICT;
        }
        if (path.startsWith("/api/auth/refresh-token") || path.startsWith("/api/auth/desktop/session")) {
            return RateProfile.AUTH_REFRESH;
        }
        // La licence se demande avec la session de l'app, juste après sa relecture (modules/licensing) : un quota à elle.
        if (path.startsWith("/api/auth/desktop/license")) {
            return RateProfile.LICENSE;
        }
        if (path.startsWith("/api/auth/passkey/options")) {
            return RateProfile.PASSKEY_CHALLENGE;
        }
        if (path.contains("/smart-assign") || path.contains("/assistant")) {
            return RateProfile.AI;
        }
        return RateProfile.DEFAULT;
    }

    /** Ce qui compte comme une adresse : l'adresse IPv4, ou le réseau /64 d'une adresse IPv6. */
    private static String counted(String address) {
        if (address.indexOf(':') < 0) {
            return address;
        }
        try {
            // Entre crochets, le texte est une adresse IPv6 ou une erreur, jamais un nom à chercher.
            InetAddress parsed = InetAddress.getByName("[" + address + "]");
            return parsed instanceof Inet6Address
                ? HexFormat.of().formatHex(parsed.getAddress(), 0, 8)
                : parsed.getHostAddress(); // une adresse IPv4 écrite en IPv6 (::ffff:203.0.113.7)
        } catch (UnknownHostException e) {
            return address;
        }
    }

    /** Résout le bucket : proxy Redis partagé si distribué, sinon bucket local en mémoire. */
    private Bucket resolveBucket(String address, RateProfile profile) {
        if (proxyManager != null) {
            return proxyManager.builder().build(address + ":" + profile.name(),
                () -> BucketConfiguration.builder().addLimit(bandwidthFor(profile)).build());
        }
        forgetFullBuckets();
        return localBuckets.get(profile).computeIfAbsent(address,
            k -> Bucket.builder().addLimit(bandwidthFor(profile)).withCustomTimePrecision(clock).build());
    }

    /** Un bucket de nouveau plein ne retient plus rien : il s'oublie, une fois par minute, au lieu de rester en mémoire. */
    private void forgetFullBuckets() {
        long now = clock.currentTimeNanos();
        long last = lastCleaning.get();
        if (now - last >= WINDOW.toNanos() && lastCleaning.compareAndSet(last, now)) {
            localBuckets.forEach((profile, buckets) ->
                buckets.values().removeIf(bucket -> bucket.getAvailableTokens() >= profile.perMinute));
        }
    }

    private static Bandwidth bandwidthFor(RateProfile profile) {
        return Bandwidth.builder().capacity(profile.perMinute).refillIntervally(profile.perMinute, WINDOW).build();
    }
}
