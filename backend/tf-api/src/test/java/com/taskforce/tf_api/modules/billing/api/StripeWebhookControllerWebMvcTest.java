package com.taskforce.tf_api.modules.billing.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.HexFormat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import com.fasterxml.jackson.databind.JsonNode;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.modules.billing.service.StripeWebhookService;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeSettings;
import com.taskforce.tf_api.modules.billing.stripe.StripeSignature;
import com.taskforce.tf_api.shared.dto.ApiResponse;
import com.taskforce.tf_api.shared.security.JwtIdentityResolver;
import com.taskforce.tf_api.shared.security.SecurityConfig;

/**
 * Le point de réception des webhooks, tel que Stripe l'appelle : sans jeton, le corps signé avec un secret de webhook tiré
 * pour l'essai (jamais celui d'un vrai point de réception), et les codes qui disent à Stripe de relivrer ou non.
 */
@WebMvcTest(StripeWebhookController.class)
@Import({SecurityConfig.class, JwtIdentityResolver.class, StripeSettings.class})
@ActiveProfiles("test")
@DisplayName("StripeWebhookController : les webhooks de Stripe, vérifiés par leur signature (@WebMvcTest)")
class StripeWebhookControllerWebMvcTest {

    private static final String SECRET = "whsec_" + HexFormat.of().formatHex(new SecureRandom().generateSeed(24));
    /** Un corps tel que Stripe l'écrit, espaces et retours compris : la signature porte sur ces octets-là. */
    private static final String EVENT = "{\n  \"id\": \"evt_1\",\n  \"object\": \"event\",\n  \"type\": \"invoice.paid\",\n"
        + "  \"data\": {\"object\": {\"object\": \"invoice\", \"subscription\": \"sub_1\"}}\n}";

    @DynamicPropertySource
    static void theWebhookSecret(DynamicPropertyRegistry registry) {
        registry.add("billing.stripe.webhook-secret", () -> SECRET);
    }

    @Autowired private MockMvc mockMvc;

    @MockitoBean private StripeWebhookService webhooks;
    @MockitoBean private UserRepository userRepository;                        // JwtIdentityResolver
    @MockitoBean private WorkspaceRepository workspaceRepository;             // WorkspaceAccessInterceptor
    @MockitoBean private WorkspaceMemberRepository workspaceMemberRepository; // WorkspaceAccessInterceptor

    private static String signature(String body, String secret) {
        long now = Instant.now().getEpochSecond();
        return "t=" + now + ",v1=" + StripeSignature.sign(now, body.getBytes(StandardCharsets.UTF_8), secret);
    }

    private ResultActions deliver(String body, String signature) throws Exception {
        var request = post("/api/stripe/webhook").contentType(MediaType.APPLICATION_JSON).content(body);
        if (signature != null) {
            request.header("Stripe-Signature", signature);
        }
        return mockMvc.perform(request);
    }

    @Test
    @DisplayName("un événement signé passe sans jeton, et le service le reçoit tel que Stripe l'a écrit")
    void a_signed_event_is_handled() throws Exception {
        when(webhooks.handle(any())).thenReturn(StripeWebhookService.Outcome.APPLIED);

        deliver(EVENT, signature(EVENT, SECRET))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.success").value(true))
            .andExpect(jsonPath("$.data").value("APPLIED"));

        ArgumentCaptor<JsonNode> event = ArgumentCaptor.forClass(JsonNode.class);
        verify(webhooks).handle(event.capture());
        assertThat(event.getValue().path("id").asText()).isEqualTo("evt_1");
        assertThat(event.getValue().path("type").asText()).isEqualTo("invoice.paid");
    }

    @Test
    @DisplayName("déjà traité : 200, pour que Stripe ne le relivre pas")
    void a_duplicate_answers_200() throws Exception {
        when(webhooks.handle(any())).thenReturn(StripeWebhookService.Outcome.DUPLICATE);

        deliver(EVENT, signature(EVENT, SECRET)).andExpect(status().isOk()).andExpect(jsonPath("$.data").value("DUPLICATE"));
    }

    @Test
    @DisplayName("sans signature, signé d'un autre secret, ou un corps changé après la signature : 400, rien n'est traité")
    void an_unsigned_event_is_refused() throws Exception {
        deliver(EVENT, null).andExpect(status().isBadRequest());
        deliver(EVENT, signature(EVENT, SECRET + "0")).andExpect(status().isBadRequest());
        deliver(EVENT.replace("sub_1", "sub_2"), signature(EVENT, SECRET)).andExpect(status().isBadRequest());

        verifyNoInteractions(webhooks);
    }

    @Test
    @DisplayName("signé mais pas un événement : 400")
    void not_an_event() throws Exception {
        deliver("not json", signature("not json", SECRET)).andExpect(status().isBadRequest());
        deliver("[1,2]", signature("[1,2]", SECRET)).andExpect(status().isBadRequest());
        when(webhooks.handle(any())).thenThrow(new IllegalArgumentException("Not a Stripe event"));
        deliver("{}", signature("{}", SECRET)).andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("un événement de l'autre mode que la clé : 503, rien n'est traité, et Stripe le relivre")
    void an_event_of_the_other_mode_answers_503() throws Exception {
        String live = EVENT.replace("\"object\": \"event\",", "\"object\": \"event\", \"livemode\": true,");
        assertThat(live).contains("livemode");

        deliver(live, signature(live, SECRET)).andExpect(status().isServiceUnavailable());

        verifyNoInteractions(webhooks);
        when(webhooks.handle(any())).thenReturn(StripeWebhookService.Outcome.APPLIED);
        String test = live.replace("true", "false");
        deliver(test, signature(test, SECRET)).andExpect(status().isOk());
    }

    @Test
    @DisplayName("Stripe ne répond pas à la relecture : 502, et Stripe relivre l'événement")
    void stripe_down_answers_502() throws Exception {
        when(webhooks.handle(any())).thenThrow(new StripeApiException("Stripe did not answer"));

        deliver(EVENT, signature(EVENT, SECRET)).andExpect(status().isBadGateway());
    }

    @Test
    @DisplayName("sans secret de webhook sur le service : 503, sans rien lire")
    void no_secret_answers_503() {
        StripeWebhookService service = mock(StripeWebhookService.class);
        StripeWebhookController controller =
            new StripeWebhookController(new StripeSettings("", "", "", "", false, "", ""), service);

        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/stripe/webhook");
        request.setContent(EVENT.getBytes(StandardCharsets.UTF_8));
        ResponseEntity<ApiResponse<String>> reply = controller.receive(request, signature(EVENT, SECRET));

        assertThat(reply.getStatusCode().value()).isEqualTo(503);
        verify(service, never()).handle(any());
    }

    @Test
    @DisplayName("un corps de plus de 256 Kio : 413, avant la signature, qu'il annonce sa longueur ou non")
    void a_body_too_large_answers_413() throws Exception {
        String large = EVENT.replace("\"sub_1\"", "\"sub_1\", \"pad\": \""
            + "x".repeat(StripeWebhookController.MAX_EVENT_BYTES) + "\"");
        deliver(large, signature(large, SECRET)).andExpect(status().isContentTooLarge());

        // Une longueur annoncée trop grande : refusé sans rien lire.
        MockHttpServletRequest announced = new MockHttpServletRequest("POST", "/api/stripe/webhook") {
            @Override
            public long getContentLengthLong() {
                return StripeWebhookController.MAX_EVENT_BYTES + 1L;
            }

            @Override
            public jakarta.servlet.ServletInputStream getInputStream() {
                throw new AssertionError("the body was read");
            }
        };
        StripeWebhookController controller = new StripeWebhookController(
            new StripeSettings("", SECRET, "", "", false, "", ""), webhooks);
        assertThat(controller.receive(announced, signature(large, SECRET)).getStatusCode().value()).isEqualTo(413);

        // Envoyé par morceaux, sans longueur : la lecture s'arrête à la borne.
        MockHttpServletRequest chunked = new MockHttpServletRequest("POST", "/api/stripe/webhook") {
            @Override
            public long getContentLengthLong() {
                return -1;
            }
        };
        chunked.setContent(large.getBytes(StandardCharsets.UTF_8));
        assertThat(controller.receive(chunked, signature(large, SECRET)).getStatusCode().value()).isEqualTo(413);

        String atTheLimit = EVENT + " ".repeat(StripeWebhookController.MAX_EVENT_BYTES - EVENT.length());
        when(webhooks.handle(any())).thenReturn(StripeWebhookService.Outcome.APPLIED);
        deliver(atTheLimit, signature(atTheLimit, SECRET)).andExpect(status().isOk());
        verify(webhooks).handle(any());
    }
}
