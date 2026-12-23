package com.taskforce.tf_api.modules.billing.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Optional;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.modules.billing.service.AppReturn;
import com.taskforce.tf_api.modules.billing.service.TeamBilling;
import com.taskforce.tf_api.modules.billing.service.TeamPrices;
import com.taskforce.tf_api.modules.billing.stripe.BillingInterval;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.shared.security.JwtIdentityResolver;
import com.taskforce.tf_api.shared.security.SecurityConfig;

/** Les routes du paiement telles que l'app desktop les appelle : sans jeton d'accès, la session dans le corps. */
@WebMvcTest(DesktopBillingController.class)
@Import({SecurityConfig.class, JwtIdentityResolver.class})
@ActiveProfiles("test")
@DisplayName("DesktopBillingController : la page de paiement et le portail de Stripe pour l'app (@WebMvcTest)")
class DesktopBillingControllerWebMvcTest {

    private static final String TOKEN = "tfa_" + "c".repeat(43);

    @Autowired private MockMvc mockMvc;

    @MockitoBean private TeamBilling billing;
    @MockitoBean private TeamPrices prices;
    @MockitoBean private UserRepository userRepository;                        // JwtIdentityResolver
    @MockitoBean private WorkspaceRepository workspaceRepository;             // WorkspaceAccessInterceptor
    @MockitoBean private WorkspaceMemberRepository workspaceMemberRepository; // WorkspaceAccessInterceptor

    private ResultActions checkout(String body) throws Exception {
        return mockMvc.perform(post("/api/auth/desktop/billing/checkout").contentType(MediaType.APPLICATION_JSON).content(body));
    }

    @Test
    @DisplayName("la page de paiement : son adresse, sans jeton d'accès")
    void the_checkout_page() throws Exception {
        when(billing.checkout(TOKEN, BillingInterval.YEAR, 3, "Engines", null)).thenReturn("https://checkout.stripe.com/c/pay/cs_1");

        checkout("{\"token\":\"" + TOKEN + "\",\"interval\":\"YEAR\",\"seats\":3,\"team\":\"Engines\"}")
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.url").value("https://checkout.stripe.com/c/pay/cs_1"));
    }

    @Test
    @DisplayName("les prix d'un siège, sans session ; 503 tant que le service ne les a pas")
    void the_prices() throws Exception {
        when(prices.current()).thenReturn(Optional.of(new TeamPrices.Prices("eur", 1200, 12000, TeamPrices.Vat.ADDED)));
        mockMvc.perform(get("/api/auth/desktop/billing/prices"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.currency").value("eur"))
            .andExpect(jsonPath("$.data.monthly").value(1200))
            .andExpect(jsonPath("$.data.yearly").value(12000))
            .andExpect(jsonPath("$.data.vat").value("ADDED"));

        when(prices.current()).thenReturn(Optional.of(new TeamPrices.Prices("eur", 1200, 12000, null)));
        mockMvc.perform(get("/api/auth/desktop/billing/prices"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.vat").doesNotExist());

        when(prices.current()).thenReturn(Optional.empty());
        mockMvc.perform(get("/api/auth/desktop/billing/prices"))
            .andExpect(status().isServiceUnavailable())
            .andExpect(jsonPath("$.success").value(false));
    }

    @Test
    @DisplayName("le portail : son adresse")
    void the_portal_page() throws Exception {
        when(billing.portal(TOKEN, null)).thenReturn("https://billing.stripe.com/p/session/1");

        mockMvc.perform(post("/api/auth/desktop/billing/portal").contentType(MediaType.APPLICATION_JSON)
                .content("{\"token\":\"" + TOKEN + "\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.url").value("https://billing.stripe.com/p/session/1"));
    }

    @Test
    @DisplayName("le chemin de retour vers l'app passe au service tel quel ; une autre forme : 400, sans rien demander")
    void the_way_back_to_the_app() throws Exception {
        String key = "w".repeat(43);
        when(billing.checkout(TOKEN, BillingInterval.MONTH, 2, null, new AppReturn(47823, key)))
            .thenReturn("https://checkout.stripe.com/c/pay/cs_1");
        when(billing.portal(TOKEN, new AppReturn(47820, key))).thenReturn("https://billing.stripe.com/p/session/1");
        String base = "{\"token\":\"" + TOKEN + "\",\"interval\":\"MONTH\",\"seats\":2";

        checkout(base + ",\"returnPort\":47823,\"returnKey\":\"" + key + "\"}").andExpect(status().isOk());
        mockMvc.perform(post("/api/auth/desktop/billing/portal").contentType(MediaType.APPLICATION_JSON)
                .content("{\"token\":\"" + TOKEN + "\",\"returnPort\":47820,\"returnKey\":\"" + key + "\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.url").value("https://billing.stripe.com/p/session/1"));
        verify(billing).checkout(TOKEN, BillingInterval.MONTH, 2, null, new AppReturn(47823, key));
        verify(billing).portal(TOKEN, new AppReturn(47820, key));

        checkout(base + ",\"returnPort\":3000,\"returnKey\":\"" + key + "\"}").andExpect(status().isBadRequest());
        checkout(base + ",\"returnPort\":47820}").andExpect(status().isBadRequest());
        checkout(base + ",\"returnKey\":\"" + key + "\"}").andExpect(status().isBadRequest());
        checkout(base + ",\"returnPort\":47820,\"returnKey\":\"" + key + "@evil\"}").andExpect(status().isBadRequest());
        mockMvc.perform(post("/api/auth/desktop/billing/portal").contentType(MediaType.APPLICATION_JSON)
                .content("{\"token\":\"" + TOKEN + "\",\"returnPort\":47812,\"returnKey\":\"" + key + "\"}"))
            .andExpect(status().isBadRequest());
        verifyNoMoreInteractions(billing);
    }

    @Test
    @DisplayName("moins de deux sièges, une période inconnue, ou pas de jeton : 400, sans rien demander")
    void an_invalid_request_is_refused() throws Exception {
        checkout("{\"token\":\"" + TOKEN + "\",\"interval\":\"MONTH\",\"seats\":1}").andExpect(status().isBadRequest());
        checkout("{\"token\":\"" + TOKEN + "\",\"interval\":\"WEEK\",\"seats\":2}").andExpect(status().isBadRequest());
        checkout("{\"interval\":\"MONTH\",\"seats\":2}").andExpect(status().isBadRequest());
        checkout("{\"token\":\"" + TOKEN + "\",\"seats\":2}").andExpect(status().isBadRequest());
        checkout("{\"token\":\"" + TOKEN + "\",\"interval\":\"MONTH\",\"seats\":2,\"team\":\"" + "x".repeat(121) + "\"}")
            .andExpect(status().isBadRequest());

        verifyNoInteractions(billing);
    }

    @ParameterizedTest
    @EnumSource(TeamBilling.Refusal.class)
    @DisplayName("chaque refus a son code, et sa raison pour l'app")
    void each_refusal_has_its_status(TeamBilling.Refusal refusal) throws Exception {
        when(billing.checkout(anyString(), any(), anyInt(), any(), any()))
            .thenThrow(new TeamBilling.BillingRefusedException(refusal, "the reason"));

        String body = checkout("{\"token\":\"" + TOKEN + "\",\"interval\":\"MONTH\",\"seats\":2}")
            .andExpect(jsonPath("$.success").value(false))
            .andExpect(jsonPath("$.message").value("the reason"))
            .andExpect(jsonPath("$.data.refusal").value(refusal.name()))
            .andReturn().getResponse().getStatus() + "";

        assertThat(Integer.parseInt(body)).isEqualTo(DesktopBillingController.status(refusal).value());
    }

    @Test
    @DisplayName("les codes : 503 sans réglages, 401 session finie, 403 pas propriétaire, 409 pour les autres")
    void the_statuses() {
        assertThat(DesktopBillingController.status(TeamBilling.Refusal.UNAVAILABLE)).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(DesktopBillingController.status(TeamBilling.Refusal.SESSION_ENDED)).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(DesktopBillingController.status(TeamBilling.Refusal.NOT_OWNER)).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(DesktopBillingController.status(TeamBilling.Refusal.ALREADY_PAYING)).isEqualTo(HttpStatus.CONFLICT);
        assertThat(DesktopBillingController.status(TeamBilling.Refusal.NO_SUBSCRIPTION)).isEqualTo(HttpStatus.CONFLICT);
        assertThat(DesktopBillingController.status(TeamBilling.Refusal.TOO_FEW_SEATS)).isEqualTo(HttpStatus.CONFLICT);
        assertThat(DesktopBillingController.status(TeamBilling.Refusal.PAYMENT_PENDING)).isEqualTo(HttpStatus.CONFLICT);
    }

    @Test
    @DisplayName("Stripe refuse ou ne répond pas : 502, sans le message de Stripe")
    void stripe_down_answers_502() throws Exception {
        when(billing.portal(TOKEN, null)).thenThrow(new StripeApiException("Stripe refused (500): internal detail"));

        mockMvc.perform(post("/api/auth/desktop/billing/portal").contentType(MediaType.APPLICATION_JSON)
                .content("{\"token\":\"" + TOKEN + "\"}"))
            .andExpect(status().isBadGateway())
            .andExpect(jsonPath("$.message").value("Stripe is not answering: try again in a moment"));
        verify(billing).portal(TOKEN, null);
    }
}
