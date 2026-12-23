package com.taskforce.tf_api.shared.security;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.util.ReflectionTestUtils;

import io.github.bucket4j.TimeMeter;
import jakarta.servlet.FilterChain;

import java.time.Duration;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

/**
 * Tests unitaires — {@link RateLimitFilter} (protection brute-force / DDoS léger par IP).
 * Vérifie le passage sous quota, le 429 au dépassement et le cloisonnement des buckets par profil et par IP.
 * D'où vient l'adresse : {@link ClientAddressTest}.
 */
@DisplayName("RateLimitFilter")
class RateLimitFilterTest {

    private final RateLimitFilter filter = new RateLimitFilter(null, new ClientAddress(""));

    private MockHttpServletRequest req(String uri, String forwardedFor, String realIp, String remoteAddr) {
        MockHttpServletRequest r = new MockHttpServletRequest();
        r.setRequestURI(uri);
        if (forwardedFor != null) r.addHeader("X-Forwarded-For", forwardedFor);
        if (realIp != null) r.addHeader("X-Real-IP", realIp);
        r.setRemoteAddr(remoteAddr);
        return r;
    }

    @Test
    @DisplayName("laisse passer une requête sous le quota (chain appelée, pas de 429)")
    void allows_request_under_limit() throws Exception {
        var request = req("/api/projects", null, null, "10.0.0.1");
        var response = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, response, chain);

        verify(chain, times(1)).doFilter(request, response);
        assertThat(response.getStatus()).isEqualTo(200);
    }

    @Test
    @DisplayName("profil AUTH_STRICT : 11e login depuis la même IP → 429 + corps JSON")
    void blocks_after_auth_strict_limit() throws Exception {
        FilterChain chain = mock(FilterChain.class);
        // Quota AUTH_STRICT = 10/min : les 10 premières passent
        for (int i = 0; i < 10; i++) {
            filter.doFilter(req("/api/auth/login", null, null, "1.2.3.4"), new MockHttpServletResponse(), chain);
        }
        verify(chain, times(10)).doFilter(any(), any());

        // La 11e est bloquée
        var blocked = new MockHttpServletResponse();
        filter.doFilter(req("/api/auth/login", null, null, "1.2.3.4"), blocked, mock(FilterChain.class));

        assertThat(blocked.getStatus()).isEqualTo(429);
        assertThat(blocked.getContentType()).contains("application/json");
        assertThat(blocked.getContentAsString()).contains("Too Many Requests");
    }

    @Test
    @DisplayName("les buckets sont cloisonnés par IP (une IP saturée n'affecte pas une autre)")
    void buckets_isolated_per_ip() throws Exception {
        FilterChain chain = mock(FilterChain.class);
        for (int i = 0; i < 10; i++) {
            filter.doFilter(req("/api/auth/login", null, null, "9.9.9.9"), new MockHttpServletResponse(), chain);
        }
        // IP saturée
        var blocked = new MockHttpServletResponse();
        filter.doFilter(req("/api/auth/login", null, null, "9.9.9.9"), blocked, mock(FilterChain.class));
        assertThat(blocked.getStatus()).isEqualTo(429);

        // Autre IP : passe
        var okChain = mock(FilterChain.class);
        var ok = new MockHttpServletResponse();
        filter.doFilter(req("/api/auth/login", null, null, "8.8.8.8"), ok, okChain);
        verify(okChain, times(1)).doFilter(any(), any());
        assertThat(ok.getStatus()).isEqualTo(200);
    }

    @Test
    @DisplayName("sans proxy nommé par un réglage, l'adresse est celle de la connexion, quoi que dise la requête")
    void the_connection_gives_the_address() throws Exception {
        for (int i = 0; i < 10; i++) {
            var request = req("/api/auth/register", "198.51.100." + i, "198.51.100." + i, "203.0.113.7");
            request.addHeader("CF-Connecting-IP", "198.51.100." + i);
            filter.doFilter(request, new MockHttpServletResponse(), mock(FilterChain.class));
        }
        var blocked = new MockHttpServletResponse();
        filter.doFilter(req("/api/auth/register", null, null, "203.0.113.7"), blocked, mock(FilterChain.class));
        assertThat(blocked.getStatus()).isEqualTo(429);
    }

    @Test
    @DisplayName("derrière le proxy nommé par le réglage, chaque personne a sa limite")
    void each_person_behind_the_proxy_has_a_limit() throws Exception {
        RateLimitFilter behindProxy = new RateLimitFilter(null, new ClientAddress("X-Real-IP"));
        for (int i = 0; i < 10; i++) {
            behindProxy.doFilter(req("/api/auth/register", null, "203.0.113.7", "127.0.0.1"),
                new MockHttpServletResponse(), mock(FilterChain.class));
        }

        var blocked = new MockHttpServletResponse();
        behindProxy.doFilter(req("/api/auth/register", null, "203.0.113.7", "127.0.0.1"), blocked, mock(FilterChain.class));
        var someoneElse = new MockHttpServletResponse();
        behindProxy.doFilter(req("/api/auth/register", null, "203.0.113.8", "127.0.0.1"), someoneElse, mock(FilterChain.class));

        assertThat(blocked.getStatus()).isEqualTo(429);
        assertThat(someoneElse.getStatus()).isEqualTo(200);
    }

    @org.junit.jupiter.params.ParameterizedTest(name = "{0} et {1} : {2}")
    @org.junit.jupiter.params.provider.CsvSource({
        // Le même réseau, quelle que soit l'écriture.
        "2001:db8:1:2::1,            2001:db8:1:2:ffff:ffff:ffff:ffff,  429",
        "2001:db8:1:2::1,            2001:0DB8:0001:0002:0:0:0:99,      429",
        // Le réseau d'à côté.
        "2001:db8:1:2::1,            2001:db8:1:3::1,                   200",
        // Une adresse IPv4 écrite en IPv6 reste cette adresse-là.
        "::ffff:203.0.113.7,         203.0.113.7,                       429",
        "::ffff:203.0.113.7,         ::ffff:203.0.113.8,                200",
    })
    @DisplayName("un réseau IPv6 (/64), celui d'une connexion, compte comme une adresse")
    void an_ipv6_network_counts_as_one_address(String first, String second, int status) throws Exception {
        for (int i = 0; i < 10; i++) {
            filter.doFilter(req("/api/auth/login", null, null, first), new MockHttpServletResponse(), mock(FilterChain.class));
        }

        var response = new MockHttpServletResponse();
        filter.doFilter(req("/api/auth/login", null, null, second), response, mock(FilterChain.class));
        assertThat(response.getStatus()).isEqualTo(status);
    }

    @Test
    @DisplayName("en mémoire, une adresse s'oublie quand sa limite est de nouveau entière, jamais avant")
    void an_address_is_forgotten_once_its_limit_is_whole() throws Exception {
        AtomicLong seconds = new AtomicLong();
        TimeMeter clock = new TimeMeter() {
            @Override public long currentTimeNanos() { return Duration.ofSeconds(seconds.get()).toNanos(); }
            @Override public boolean isWallClockBased() { return false; }
        };
        RateLimitFilter timed = new RateLimitFilter(null, new ClientAddress(""), clock);
        for (int i = 0; i < 1000; i++) {
            timed.doFilter(req("/api/projects", null, null, "10.0." + i / 256 + "." + i % 256),
                new MockHttpServletResponse(), mock(FilterChain.class));
        }
        seconds.set(59);
        for (int i = 0; i < 10; i++) {
            timed.doFilter(req("/api/auth/login", null, null, "203.0.113.7"), new MockHttpServletResponse(), mock(FilterChain.class));
        }

        seconds.set(61);
        var stillBlocked = new MockHttpServletResponse();
        timed.doFilter(req("/api/auth/login", null, null, "203.0.113.7"), stillBlocked, mock(FilterChain.class));
        assertThat(stillBlocked.getStatus()).isEqualTo(429);
        Map<?, Map<?, ?>> kept = (Map<?, Map<?, ?>>) ReflectionTestUtils.getField(timed, "localBuckets");
        assertThat(kept.values().stream().mapToInt(Map::size).sum()).isEqualTo(1);

        seconds.set(120);
        var open = new MockHttpServletResponse();
        timed.doFilter(req("/api/auth/login", null, null, "203.0.113.7"), open, mock(FilterChain.class));
        assertThat(open.getStatus()).isEqualTo(200);
    }

    @Test
    @DisplayName("profil AI (smart-assign) et refresh-token routés vers leurs quotas dédiés (20/min)")
    void ai_and_refresh_profiles_have_higher_quota() throws Exception {
        FilterChain chain = mock(FilterChain.class);
        // 20 requêtes AI passent (quota 20)
        for (int i = 0; i < 20; i++) {
            filter.doFilter(req("/api/workspaces/x/smart-assign", null, null, "5.5.5.5"),
                new MockHttpServletResponse(), chain);
        }
        var blockedAi = new MockHttpServletResponse();
        filter.doFilter(req("/api/workspaces/x/smart-assign", null, null, "5.5.5.5"), blockedAi, mock(FilterChain.class));
        assertThat(blockedAi.getStatus()).isEqualTo(429);

        // refresh-token : profil distinct, même IP → non impacté par la saturation AI
        var refresh = new MockHttpServletResponse();
        var refreshChain = mock(FilterChain.class);
        filter.doFilter(req("/api/auth/refresh-token", null, null, "5.5.5.5"), refresh, refreshChain);
        verify(refreshChain, times(1)).doFilter(any(), any());
        assertThat(refresh.getStatus()).isEqualTo(200);
    }

    @Test
    @DisplayName("la licence de l'app de bureau a son quota : la relecture de la session n'en prend rien, et l'inverse")
    void the_license_has_its_own_quota() throws Exception {
        for (int i = 0; i < 20; i++) {
            filter.doFilter(req("/api/auth/desktop/session", null, null, "8.8.4.4"), new MockHttpServletResponse(), mock(FilterChain.class));
        }
        var session = new MockHttpServletResponse();
        filter.doFilter(req("/api/auth/desktop/session", null, null, "8.8.4.4"), session, mock(FilterChain.class));
        assertThat(session.getStatus()).isEqualTo(429);

        FilterChain licenseChain = mock(FilterChain.class);
        for (int i = 0; i < 20; i++) {
            filter.doFilter(req("/api/auth/desktop/license", null, null, "8.8.4.4"), new MockHttpServletResponse(), licenseChain);
        }
        verify(licenseChain, times(20)).doFilter(any(), any());
        var license = new MockHttpServletResponse();
        filter.doFilter(req("/api/auth/desktop/license", null, null, "8.8.4.4"), license, mock(FilterChain.class));
        assertThat(license.getStatus()).isEqualTo(429);
    }

    @Test
    @DisplayName("un dépassement n'appelle jamais la chaîne de filtres (requête stoppée net)")
    void blocked_request_does_not_call_chain() throws Exception {
        for (int i = 0; i < 10; i++) {
            filter.doFilter(req("/api/auth/verify-otp", null, null, "4.4.4.4"), new MockHttpServletResponse(), mock(FilterChain.class));
        }
        FilterChain chain = mock(FilterChain.class);
        var response = new MockHttpServletResponse();
        filter.doFilter(req("/api/auth/verify-otp", null, null, "4.4.4.4"), response, chain);

        verify(chain, never()).doFilter(any(), any());
        assertThat(response.getStatus()).isEqualTo(429);
        assertThat(response.getContentAsString()).contains("Rate limit reached");
        // Le client doit savoir COMBIEN de temps patienter : sans Retry-After il ne peut que
        // deviner, et réessaie trop tôt. `refillIntervally` rend les jetons en fin de fenêtre,
        // donc l'attente annoncée va jusqu'à 60 s.
        assertThat(response.getHeader("Retry-After")).isNotNull();
        assertThat(Integer.parseInt(response.getHeader("Retry-After"))).isBetween(1, 60);
        assertThat(response.getHeader("X-RateLimit-Remaining")).isEqualTo("0");
    }

    @Test
    @DisplayName("les préflights CORS (OPTIONS) ne consomment aucun jeton")
    void cors_preflights_are_not_counted() throws Exception {
        // Le front est sur une autre origine : le navigateur émet un préflight par requête non
        // simple. Les compter revenait à diviser le quota réel par deux, sans qu'aucun appel
        // métier supplémentaire n'ait été fait.
        var primed = new MockHttpServletResponse();
        filter.doFilter(req("/api/projects", null, null, "9.9.9.9"), primed, mock(FilterChain.class));
        int remainingBefore = Integer.parseInt(primed.getHeader("X-RateLimit-Remaining"));

        for (int i = 0; i < 20; i++) {
            MockHttpServletRequest preflight = req("/api/projects", null, null, "9.9.9.9");
            preflight.setMethod("OPTIONS");
            filter.doFilter(preflight, new MockHttpServletResponse(), mock(FilterChain.class));
        }

        var after = new MockHttpServletResponse();
        filter.doFilter(req("/api/projects", null, null, "9.9.9.9"), after, mock(FilterChain.class));
        // Seule la requête réelle ci-dessus a consommé un jeton — les 20 préflights, aucun.
        assertThat(Integer.parseInt(after.getHeader("X-RateLimit-Remaining"))).isEqualTo(remainingBefore - 1);
    }

    @org.junit.jupiter.params.ParameterizedTest(name = "{0} compte avec {1}")
    @org.junit.jupiter.params.provider.CsvSource({
        "/api/auth/l%6Fgin, /api/auth/login, 10",
        "/api/%61uth/reset-password, /api/auth/reset-password, 10",
        "/api/auth;a=b/login, /api/auth/login, 10",
        "/api/workspaces/x/smart%2Dassign, /api/workspaces/x/smart-assign, 20",
    })
    @DisplayName("la limite est celle de la route, quelle que soit l'écriture du chemin")
    void the_limit_is_the_one_of_the_route(String written, String route, int limit) throws Exception {
        for (int i = 0; i < limit; i++) {
            filter.doFilter(req(route, null, null, "7.7.7.7"), new MockHttpServletResponse(), mock(FilterChain.class));
        }

        var blocked = new MockHttpServletResponse();
        filter.doFilter(req(written, null, null, "7.7.7.7"), blocked, mock(FilterChain.class));
        assertThat(blocked.getStatus()).isEqualTo(429);
    }

    @org.junit.jupiter.params.ParameterizedTest(name = "{0} : {1} requêtes par minute")
    @org.junit.jupiter.params.provider.CsvSource({
        "/api/auth/reset-password, 10",
        "/api/auth/oauth/2fa, 10",
        "/api/auth/passkey/options, 30",
        "/api/auth/passkey/login, 10",
        "/api/auth/desktop/token, 10",
        "/api/auth/desktop/revoke, 10",
        "/api/auth/desktop/session, 20",
        "/api/auth/desktop/license, 20",
        "/api/auth/desktop/billing/checkout, 10",
        "/api/auth/desktop/billing/portal, 10",
    })
    @DisplayName("les routes qui acceptent un code, une passkey ou l'app de bureau sont limitées comme la connexion")
    void sign_in_routes_are_limited(String path, int limit) throws Exception {
        FilterChain chain = mock(FilterChain.class);
        for (int i = 0; i < limit; i++) {
            filter.doFilter(req(path, null, null, "6.6.6.6"), new MockHttpServletResponse(), chain);
        }
        verify(chain, times(limit)).doFilter(any(), any());

        var blocked = new MockHttpServletResponse();
        filter.doFilter(req(path, null, null, "6.6.6.6"), blocked, mock(FilterChain.class));
        assertThat(blocked.getStatus()).isEqualTo(429);
    }
}
