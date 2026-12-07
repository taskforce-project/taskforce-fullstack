package com.taskforce.tf_api.core.cloud;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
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
