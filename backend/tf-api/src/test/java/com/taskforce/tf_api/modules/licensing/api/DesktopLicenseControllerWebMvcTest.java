package com.taskforce.tf_api.modules.licensing.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.modules.licensing.dto.DesktopLicenseResponse;
import com.taskforce.tf_api.modules.licensing.service.LicenseEnvelope;
import com.taskforce.tf_api.modules.licensing.service.LicenseIssuer;
import com.taskforce.tf_api.shared.security.JwtIdentityResolver;
import com.taskforce.tf_api.shared.security.SecurityConfig;

/**
 * La route de la licence telle que l'app desktop la lit : ouverte sans jeton d'accès, comme la relecture de la session
 * (le jeton de la session est dans le corps), et l'enveloppe signée champ pour champ. Spring Boot 4 écrit les réponses
 * avec Jackson 3 : un nœud de Jackson 2 y sortirait comme un objet ordinaire, que l'app n'ouvrirait pas.
 */
@WebMvcTest(DesktopLicenseController.class)
@Import({SecurityConfig.class, JwtIdentityResolver.class})
@ActiveProfiles("test")
@DisplayName("DesktopLicenseController : la licence que le service signe pour la session de l'app (@WebMvcTest)")
class DesktopLicenseControllerWebMvcTest {

    private static final String TOKEN = "tfa_" + "s".repeat(43);
    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired private MockMvc mockMvc;

    @MockitoBean private LicenseIssuer issuer;
    @MockitoBean private UserRepository userRepository;                        // JwtIdentityResolver
    @MockitoBean private WorkspaceRepository workspaceRepository;             // WorkspaceAccessInterceptor
    @MockitoBean private WorkspaceMemberRepository workspaceMemberRepository; // WorkspaceAccessInterceptor

    @BeforeEach
    void theServiceHasItsKey() {
        when(issuer.canSign()).thenReturn(true);
    }

    private ResultActions ask(String token) throws Exception {
        return mockMvc.perform(post("/api/auth/desktop/license").contentType(MediaType.APPLICATION_JSON)
            .content("{\"token\":\"" + token + "\"}"));
    }

    @Test
    @DisplayName("l'app reçoit l'enveloppe signée telle quelle, et l'ouvre avec la clé du service")
    void the_app_gets_the_signed_envelope() throws Exception {
        KeyPair service = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        ObjectNode payload = JsonNodeFactory.instance.objectNode().put("v", 1).put("plan", "TRIAL");
        ObjectNode envelope = LicenseEnvelope.sign(payload, service.getPrivate(), service.getPublic());
        when(issuer.forSession(TOKEN)).thenReturn(Optional.of(DesktopLicenseResponse.of(envelope)));

        String reply = ask(TOKEN)
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.license.payloadType").value(LicenseEnvelope.PAYLOAD_TYPE))
            .andExpect(jsonPath("$.data.license.signatures.length()").value(1))
            .andReturn().getResponse().getContentAsString();

        JsonNode license = JSON.readTree(reply).path("data").path("license");
        LicenseEnvelope.Opened opened = LicenseEnvelope.open(license, List.of(service.getPublic()));
        assertThat(opened.valid()).isTrue();
        assertThat(opened.payload()).isEqualTo(payload);
    }

    @Test
    @DisplayName("sans organisation active, la réponse n'a pas de licence : l'app efface la sienne")
    void no_active_organization_no_license() throws Exception {
        when(issuer.forSession(TOKEN)).thenReturn(Optional.of(new DesktopLicenseResponse(null)));

        ask(TOKEN)
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.success").value(true))
            .andExpect(jsonPath("$.data.license").doesNotExist());
    }

    @Test
    @DisplayName("une session qui ne vaut plus reçoit 401, comme sa relecture")
    void an_ended_session_gets_401() throws Exception {
        when(issuer.forSession(TOKEN)).thenReturn(Optional.empty());

        ask(TOKEN)
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.message").value("The session ended: sign in again."));
    }

    @Test
    @DisplayName("sans clé : 503, et pas de réponse sans licence, qui ferait effacer à l'app celle qu'elle a")
    void no_key_503() throws Exception {
        when(issuer.canSign()).thenReturn(false);

        ask(TOKEN)
            .andExpect(status().isServiceUnavailable())
            .andExpect(jsonPath("$.success").value(false))
            .andExpect(jsonPath("$.data").doesNotExist());

        verify(issuer, never()).forSession(any());
    }

    @Test
    @DisplayName("sans jeton, 400, et le service ne cherche aucune licence")
    void no_token_400() throws Exception {
        ask("").andExpect(status().isBadRequest());

        verify(issuer, never()).forSession(any());
    }
}
