package com.taskforce.tf_api.core.cloud;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

@DisplayName("CloudRouteFilter — une route fermée répond 404 avant tout le reste")
class CloudRouteFilterTest {

    private final CloudRouteFilter filter = new CloudRouteFilter();

    @Test
    @DisplayName("une route du compte passe au reste de la chaîne")
    void an_open_route_goes_on() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/auth/desktop/session");
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertThat(chain.getRequest()).isSameAs(request);
        assertThat(response.getStatus()).isEqualTo(200);
    }

    @Test
    @DisplayName("une route du travail répond 404, dans l'enveloppe de l'API, sans aller plus loin")
    void a_closed_route_is_not_found() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/workspaces/acme/projects");
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertThat(chain.getRequest()).isNull();
        assertThat(response.getStatus()).isEqualTo(404);
        assertThat(response.getContentType()).startsWith("application/json");
        assertThat(response.getContentAsString()).contains("\"success\":false").contains("Not found");
    }

    /**
     * La sonde de R159 sur #569 : Spring MVC apparie le chemin décodé, le filtre lisait l'URI brute. Un {@code %74}
     * ({@code t}) faisait passer une route fermée sous un préfixe ouvert : les jetons personnels et la copie de la
     * webapp répondaient en ligne.
     */
    @ParameterizedTest(name = "{0} {1} répond 404")
    @CsvSource({
        "GET, /api/users/me/%74okens",
        "GET, /api/users/me/%74%6f%6b%65%6e%73",
        "POST, /api/users/me/%74okens",
        "POST, /api/auth/desktop/%74ransfer/workspace-import",
        "POST, /api/auth/desktop/transfe%72/workspace-import",
        "POST, /api/auth/desktop/transfer%2Fworkspace-import",
        // Une route ouverte écrite avec un caractère encodé : aucune route du compte n'en a besoin.
        "GET, /api/users/m%65",
        "GET, /api/users/me/%32fa"
    })
    void an_encoded_character_never_opens_a_route(String method, String uri) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest(method, uri);
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertThat(chain.getRequest()).isNull();
        assertThat(response.getStatus()).isEqualTo(404);
        assertThat(response.getContentAsString()).contains("Not found");
    }

    /** Un chemin qu'un serveur normaliserait autrement que le filtre : point, double barre, paramètre de segment. */
    @ParameterizedTest(name = "{0} {1} répond 404")
    @CsvSource({
        "GET, /api/users/me/./tokens",
        "GET, /api/users/me//tokens",
        "GET, '/api/users/me/;x/../tokens'",
        "GET, '/api/users/me;x/tokens'",
        "GET, /api/users/me/../me/tokens",
        "GET, '/api/users/me\\tokens'",
        "GET, /api/users/me/"
    })
    void a_path_written_in_another_form_never_opens_a_route(String method, String uri) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest(method, uri);
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertThat(chain.getRequest()).isNull();
        assertThat(response.getStatus()).isEqualTo(404);
    }

    @Test
    @DisplayName("la demande préalable du navigateur pour une route du compte passe, avec la méthode qu'elle sert")
    void a_preflight_for_an_open_route_goes_on() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("OPTIONS", "/api/auth/login");
        request.addHeader("Access-Control-Request-Method", "POST");
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertThat(chain.getRequest()).isSameAs(request);
    }

    @Test
    @DisplayName("la demande préalable pour une méthode que la route ne sert pas répond 404")
    void a_preflight_for_another_method_is_not_found() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("OPTIONS", "/api/auth/login");
        request.addHeader("Access-Control-Request-Method", "DELETE");
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertThat(chain.getRequest()).isNull();
        assertThat(response.getStatus()).isEqualTo(404);
    }

    @Test
    @DisplayName("une demande préalable du navigateur sur une route fermée répond 404 aussi")
    void a_preflight_on_a_closed_route_is_not_found() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("OPTIONS", "/api/workspaces");
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertThat(chain.getRequest()).isNull();
        assertThat(response.getStatus()).isEqualTo(404);
    }
}
