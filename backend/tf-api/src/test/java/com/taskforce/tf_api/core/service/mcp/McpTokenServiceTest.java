package com.taskforce.tf_api.core.service.mcp;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionSynchronizationUtils;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.enums.ConnectionState;
import com.taskforce.tf_api.core.model.ConnectorApp;
import com.taskforce.tf_api.core.model.ConnectorConnection;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.ConnectorAppRepository;
import com.taskforce.tf_api.core.repository.ConnectorConnectionRepository;
import com.taskforce.tf_api.core.service.integration.ConnectorCatalog;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Tests unitaires - {@link McpTokenService} (TF-MCP-02, séance n°22 R158) : stockage, renouvellement avec rotation,
 * passage à « Needs reconnecting » quand l'éditeur refuse, révocation à la déconnexion (RFC 7009).
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("McpTokenService")
class McpTokenServiceTest {

    @Mock private McpOAuthClient client;
    @Mock private ConnectorConnectionRepository repository;
    @Mock private ConnectorAppRepository apps;

    private final ObjectMapper om = new ObjectMapper();
    private McpTokenService service;

    @BeforeEach
    void setup() {
        ConnectorCatalog catalog = new ConnectorCatalog();
        catalog.build();
        service = new McpTokenService(client, repository, om, catalog, apps);
    }

    private ConnectorConnection conn(String config) {
        return ConnectorConnection.builder().id(5L).connectorKey("linear").config(config).build();
    }

    private static final String EXPIRED = "{\"mcpOAuthIssuer\":\"i\",\"mcpAccessToken\":\"OLD\",\"mcpRefreshToken\":\"RT\","
        + "\"mcpExpiresAt\":\"1000\",\"mcpTokenEndpoint\":\"https://as.ex/token\",\"mcpClientId\":\"cid\","
        + "\"mcpResource\":\"https://mcp.ex/mcp\"}";

    @Test
    @DisplayName("isOAuth : vrai seulement avec issuer + access token")
    void isOAuth() {
        assertThat(service.isOAuth(Map.of("mcpOAuthIssuer", "i", "mcpAccessToken", "a"))).isTrue();
        assertThat(service.isOAuth(Map.of("mcpUrl", "u"))).isFalse();
        assertThat(service.isOAuth(null)).isFalse();
    }

    @Test
    @DisplayName("validAccessToken : connexion non-OAuth -> null, aucun appel")
    void notOAuth() {
        assertThat(service.validAccessToken(conn("{\"mcpUrl\":\"https://x/mcp\"}"))).isNull();
        verifyNoInteractions(client);
    }

    @Test
    @DisplayName("validAccessToken : token encore valide (ou sans expiration connue) -> renvoye tel quel, aucun refresh")
    void stillValid() {
        long future = System.currentTimeMillis() + 3_600_000L;
        String cfg = "{\"mcpOAuthIssuer\":\"i\",\"mcpAccessToken\":\"AT\",\"mcpExpiresAt\":\"" + future + "\"}";
        assertThat(service.validAccessToken(conn(cfg))).isEqualTo("AT");
        assertThat(service.validAccessToken(conn("{\"mcpOAuthIssuer\":\"i\",\"mcpAccessToken\":\"AT\"}"))).isEqualTo("AT");
        verifyNoInteractions(client);
        verify(repository, never()).save(any());
    }

    @Test
    @DisplayName("validAccessToken : expire -> refresh avec la ressource, le nouveau jeton de renouvellement remplace l'ancien")
    void refreshRotates() throws Exception {
        ConnectorConnection c = conn(EXPIRED);
        when(client.postForm(eq("https://as.ex/token"), any()))
            .thenReturn(om.readTree("{\"access_token\":\"NEW\",\"refresh_token\":\"RT2\",\"expires_in\":3600}"));

        assertThat(service.validAccessToken(c)).isEqualTo("NEW");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, String>> form = ArgumentCaptor.forClass(Map.class);
        verify(client).postForm(eq("https://as.ex/token"), form.capture());
        assertThat(form.getValue()).containsEntry("grant_type", "refresh_token").containsEntry("refresh_token", "RT")
            .containsEntry("resource", "https://mcp.ex/mcp");
        verify(repository).save(c);
        assertThat(c.getConfig()).contains("\"mcpRefreshToken\":\"RT2\"").doesNotContain("\"RT\"");
        assertThat(c.getState()).isEqualTo(ConnectionState.CONNECTED);
    }

    @Test
    @DisplayName("deux renouvellements de la même connexion : le second reprend le jeton du premier, sans re-présenter l'ancien")
    void secondRefreshReusesTheFirst() throws Exception {
        when(client.postForm(eq("https://as.ex/token"), any()))
            .thenReturn(om.readTree("{\"access_token\":\"NEW\",\"refresh_token\":\"RT2\",\"expires_in\":3600}"));

        assertThat(service.validAccessToken(conn(EXPIRED))).isEqualTo("NEW");
        // Une autre lecture de la même ligne, faite avant le premier renouvellement, a encore l'ancien jeton.
        assertThat(service.validAccessToken(conn(EXPIRED))).isEqualTo("NEW");

        verify(client, times(1)).postForm(any(), anyMap());
    }

    @Test
    @DisplayName("refus du renouvellement (invalid_grant) -> connexion à refaire, aucun jeton rendu")
    void invalidGrantNeedsReconnect() {
        ConnectorConnection c = conn(EXPIRED);
        when(client.postForm(eq("https://as.ex/token"), any()))
            .thenThrow(new McpOAuthClient.OAuthError("refused", "invalid_grant", 400));

        assertThat(service.validAccessToken(c)).isNull();
        assertThat(c.getState()).isEqualTo(ConnectionState.NEEDS_RECONNECT);
        verify(repository).save(c);
    }

    @Test
    @DisplayName("panne passagère du renouvellement -> le jeton courant, la connexion reste branchée")
    void transientFailureKeepsTheToken() {
        ConnectorConnection c = conn(EXPIRED);
        when(client.postForm(eq("https://as.ex/token"), any()))
            .thenThrow(new McpOAuthClient.OAuthError("down", "temporarily_unavailable", 503));

        assertThat(service.validAccessToken(c)).isEqualTo("OLD");
        assertThat(c.getState()).isEqualTo(ConnectionState.CONNECTED);
    }

    @Test
    @DisplayName("une demande que l'éditeur refuse (400 invalid_request) -> connexion à refaire, aucun jeton rendu")
    void refusedRequestNeedsReconnect() {
        ConnectorConnection c = conn(EXPIRED);
        when(client.postForm(eq("https://as.ex/token"), any()))
            .thenThrow(new McpOAuthClient.OAuthError("refused", "invalid_request", 400));

        assertThat(service.renew(c)).isEqualTo(McpTokenService.Renewal.reconnect());
        assertThat(c.getState()).isEqualTo(ConnectionState.NEEDS_RECONNECT);
        verify(repository).save(c);
    }

    @Test
    @DisplayName("renew : une API d'éditeur ne garde que les portées demandées ; une connexion qui ne les a pas gardées ne va pas au-delà de ce qu'elle tenait")
    void aRenewalKeepsOnlyTheAskedScopes() throws Exception {
        when(client.postForm(eq("https://as.ex/token"), any())).thenReturn(om.readTree("{\"access_token\":\"NEW\","
            + "\"expires_in\":3600,\"scope\":\"offline_access Files.Read.All Files.ReadWrite.All\"}"));
        String api = EXPIRED.substring(0, EXPIRED.length() - 1) + ",\"apiKind\":\"microsoft-graph\"";

        ConnectorConnection read = graph(11L, api + ",\"apiAsked\":\"offline_access Files.Read.All\",\"apiScope\":\"Files.Read.All\"}");
        ConnectorConnection writes = graph(12L, api + ",\"apiAsked\":\"offline_access https://graph.microsoft.com/Files.ReadWrite.All\"}");
        ConnectorConnection earlier = graph(13L, api + ",\"apiScope\":\"offline_access Files.Read.All\"}");
        ConnectorConnection unknown = graph(14L, api + "}");
        for (ConnectorConnection c : List.of(read, writes, earlier, unknown)) {
            assertThat(service.renew(c).outcome()).isEqualTo(McpTokenService.Renewal.Outcome.RENEWED);
        }

        assertThat(service.grantedScope(read)).isEqualTo("offline_access Files.Read.All");
        assertThat(service.grantedScope(writes)).isEqualTo("offline_access Files.ReadWrite.All");
        assertThat(service.grantedScope(earlier)).isEqualTo("offline_access Files.Read.All");
        assertThat(service.grantedScope(unknown)).isEmpty();
    }

    private static ConnectorConnection graph(Long id, String config) {
        return ConnectorConnection.builder().id(id).connectorKey("microsoft-365").config(config).build();
    }

    @Test
    @DisplayName("markApi : les portées demandées se gardent, et parmi celles accordées, seulement elles")
    void markApiKeepsTheAskedScopes() throws Exception {
        ConnectorConnection c = conn("{}");

        service.markApi(c, "microsoft-graph", "offline_access Files.Read.All",
            "offline_access Files.Read.All https://graph.microsoft.com/Files.ReadWrite.All");

        Map<String, String> config = om.readValue(c.getConfig(), new com.fasterxml.jackson.core.type.TypeReference<>() {});
        assertThat(config).containsEntry("apiKind", "microsoft-graph").containsEntry("apiAsked", "offline_access Files.Read.All")
            .containsEntry("apiScope", "offline_access Files.Read.All");
    }

    @Test
    @DisplayName("renew : part de la connexion telle qu'elle est en base, et c'est elle qui s'écrit")
    void aRenewalStartsFromTheConnectionAsItIsNow() throws Exception {
        String api = EXPIRED.substring(0, EXPIRED.length() - 1) + ",\"apiKind\":\"microsoft-graph\"";
        ConnectorConnection held = graph(21L, api + ",\"apiAsked\":\"offline_access Files.ReadWrite.All\","
            + "\"apiScope\":\"offline_access Files.ReadWrite.All\"}");
        ConnectorConnection now = graph(21L, api.replace("\"RT\"", "\"RT-NOW\"") + ",\"apiAsked\":\"offline_access Files.Read.All\","
            + "\"apiScope\":\"offline_access Files.Read.All\"}");
        when(repository.findById(21L)).thenReturn(Optional.of(now));
        when(client.postForm(eq("https://as.ex/token"), any())).thenReturn(om.readTree("{\"access_token\":\"NEW\","
            + "\"expires_in\":3600,\"scope\":\"offline_access Files.Read.All Files.ReadWrite.All\"}"));

        assertThat(service.renew(held)).isEqualTo(McpTokenService.Renewal.renewed("NEW"));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, String>> form = ArgumentCaptor.forClass(Map.class);
        verify(client).postForm(eq("https://as.ex/token"), form.capture());
        assertThat(form.getValue()).containsEntry("refresh_token", "RT-NOW");
        verify(repository).save(now);
        verify(repository, never()).save(held);
        assertThat(service.grantedScope(now)).isEqualTo("offline_access Files.Read.All");
        assertThat(held.getConfig()).isEqualTo(now.getConfig());
    }

    @Test
    @DisplayName("un renouvellement et une reconnexion de la même connexion ne se croisent pas : la seconde attend que le premier soit validé")
    void aRenewalAndAReconnectionNeverCross() throws Exception {
        CountDownLatch inFlight = new CountDownLatch(1);
        CountDownLatch answer = new CountDownLatch(1);
        when(client.postForm(eq("https://as.ex/token"), any())).thenAnswer(inv -> {
            inFlight.countDown();
            assertThat(answer.await(5, TimeUnit.SECONDS)).isTrue();
            return om.readTree("{\"access_token\":\"NEW\",\"refresh_token\":\"RT2\",\"expires_in\":3600}");
        });
        CountDownLatch renewed = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        CountDownLatch completion = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<Object> renewal = pool.submit(() -> {
                TransactionSynchronizationManager.initSynchronization();
                try {
                    service.renew(conn(EXPIRED));
                    renewed.countDown();
                    assertThat(commit.await(5, TimeUnit.SECONDS)).isTrue();
                    List<TransactionSynchronization> after = TransactionSynchronizationManager.getSynchronizations();
                    TransactionSynchronizationUtils.invokeAfterCommit(after);
                    assertThat(completion.await(5, TimeUnit.SECONDS)).isTrue();
                    TransactionSynchronizationUtils.invokeAfterCompletion(after, TransactionSynchronization.STATUS_COMMITTED);
                } finally {
                    TransactionSynchronizationManager.clearSynchronization();
                }
                return null;
            });
            assertThat(inFlight.await(5, TimeUnit.SECONDS)).isTrue();
            Future<Object> reconnection = pool.submit(() -> {
                service.markApi(conn("{}"), "microsoft-graph", "Files.Read.All", "Files.Read.All");
                return null;
            });

            // Pendant l'appel au point de jeton, puis jusqu'à la validation du renouvellement, et pas au-delà.
            assertThatThrownBy(() -> reconnection.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            answer.countDown();
            assertThat(renewed.await(5, TimeUnit.SECONDS)).isTrue();
            assertThatThrownBy(() -> reconnection.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            commit.countDown();
            reconnection.get(5, TimeUnit.SECONDS);
            completion.countDown();
            renewal.get(5, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
        InOrder order = inOrder(repository);
        order.verify(repository).save(argThat((ConnectorConnection c) -> c.getConfig().contains("RT2")));
        order.verify(repository).save(argThat((ConnectorConnection c) -> c.getConfig().contains("apiAsked")));
    }

    @Test
    @DisplayName("renew : l'éditeur rend le même jeton d'accès -> renouvelé quand même, c'est l'appel refait qui tranche")
    void renewedWithTheSameAccessToken() throws Exception {
        ConnectorConnection c = conn(EXPIRED);
        when(client.postForm(eq("https://as.ex/token"), any()))
            .thenReturn(om.readTree("{\"access_token\":\"OLD\",\"refresh_token\":\"RT2\",\"expires_in\":3600}"));

        assertThat(service.renew(c)).isEqualTo(McpTokenService.Renewal.renewed("OLD"));
        assertThat(c.getState()).isEqualTo(ConnectionState.CONNECTED);
    }

    @Test
    @DisplayName("renew : un jeton de renouvellement sans point de jeton gardé, ou vide -> à refaire, sans appel à l'éditeur")
    void noTokenEndpointOrBlankRefreshNeedsReconnect() {
        ConnectorConnection noEndpoint = conn("{\"mcpOAuthIssuer\":\"i\",\"mcpAccessToken\":\"OLD\",\"mcpRefreshToken\":\"RT\"}");
        ConnectorConnection blank = conn(EXPIRED.replace("\"RT\"", "\"\""));

        assertThat(service.renew(noEndpoint)).isEqualTo(McpTokenService.Renewal.reconnect());
        assertThat(noEndpoint.getState()).isEqualTo(ConnectionState.NEEDS_RECONNECT);
        assertThat(service.renew(blank)).isEqualTo(McpTokenService.Renewal.reconnect());
        assertThat(blank.getState()).isEqualTo(ConnectionState.NEEDS_RECONNECT);
        verifyNoInteractions(client);
    }

    @Test
    @DisplayName("trop de demandes, ou le réseau coupé, au renouvellement forcé -> le jeton courant, la connexion reste branchée")
    void tooManyRequestsOrNoNetworkKeepsTheToken() {
        ConnectorConnection busy = conn(EXPIRED);
        when(client.postForm(eq("https://as.ex/token"), any()))
            .thenThrow(new McpOAuthClient.OAuthError("slow down", null, 429))
            .thenThrow(ConnectFailure.of(ConnectFailure.SIGN_IN_UNREACHABLE, "OAuth token https://as.ex/token failed"));

        assertThat(service.renew(busy)).isEqualTo(McpTokenService.Renewal.outage("OLD"));
        assertThat(busy.getState()).isEqualTo(ConnectionState.CONNECTED);
        ConnectorConnection offline = conn(EXPIRED);
        assertThat(service.renew(offline)).isEqualTo(McpTokenService.Renewal.outage("OLD"));
        assertThat(offline.getState()).isEqualTo(ConnectionState.CONNECTED);
        verify(repository, never()).save(any());
    }

    @Test
    @DisplayName("validAccessToken : expire sans refresh token -> token courant (best-effort) ; renew -> à refaire")
    void expiredNoRefresh() {
        String cfg = "{\"mcpOAuthIssuer\":\"i\",\"mcpAccessToken\":\"AT\",\"mcpExpiresAt\":\"1000\"}";
        assertThat(service.validAccessToken(conn(cfg))).isEqualTo("AT");
        ConnectorConnection c = conn(cfg);
        assertThat(service.renew(c)).isEqualTo(McpTokenService.Renewal.reconnect());
        assertThat(c.getState()).isEqualTo(ConnectionState.NEEDS_RECONNECT);
        verifyNoInteractions(client);
    }

    @Test
    @DisplayName("storeInitialTokens : ecrit mcpUrl + nom + issuer + tokens + revocation, et retire un jeton colle precedent")
    void storeInitial() throws Exception {
        ConnectorConnection c = conn("{\"mcpToken\":\"old\",\"mcpHeader\":\"X-Api-Key\"}");
        service.storeInitialTokens(c,
            om.readTree("{\"access_token\":\"AT\",\"refresh_token\":\"RT\",\"expires_in\":3600}"),
            new McpTokenService.OAuthGrant("https://mcp.ex/mcp", "Team docs", "https://as.ex", "cid", "csecret",
                "https://as.ex/token", "https://as.ex/revoke", "dcr", "https://mcp.ex/mcp", true));

        verify(repository).save(c);
        assertThat(c.getConfig())
            .contains("\"mcpUrl\":\"https://mcp.ex/mcp\"")
            .contains("\"mcpOAuthIssuer\":\"https://as.ex\"")
            .contains("\"mcpAccessToken\":\"AT\"")
            .contains("\"mcpRefreshToken\":\"RT\"")
            .contains("\"mcpClientId\":\"cid\"")
            .contains("\"mcpTokenEndpoint\":\"https://as.ex/token\"")
            .contains("\"mcpRevocationEndpoint\":\"https://as.ex/revoke\"")
            .contains("\"mcpClientSource\":\"dcr\"")
            .contains("\"mcpName\":\"Team docs\"")
            .contains("\"mcpWrites\":\"true\"")
            .doesNotContain("mcpToken\"").doesNotContain("mcpHeader");
    }

    @Test
    @DisplayName("revoke : le jeton de renouvellement puis le jeton d'accès, à l'endpoint de l'éditeur (RFC 7009)")
    void revokesBothTokens() {
        ConnectorConnection c = conn("{\"mcpOAuthIssuer\":\"i\",\"mcpAccessToken\":\"AT\",\"mcpRefreshToken\":\"RT\","
            + "\"mcpClientId\":\"cid\",\"mcpRevocationEndpoint\":\"https://as.ex/revoke\"}");
        when(client.postFormStatus(eq("https://as.ex/revoke"), anyMap())).thenReturn(200);

        assertThat(service.canRevoke(Map.of("mcpOAuthIssuer", "i", "mcpAccessToken", "AT",
            "mcpRevocationEndpoint", "https://as.ex/revoke"))).isTrue();
        assertThat(service.revoke(c)).isTrue();

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, String>> form = ArgumentCaptor.forClass(Map.class);
        verify(client, times(2)).postFormStatus(eq("https://as.ex/revoke"), form.capture());
        assertThat(form.getAllValues().get(0)).containsEntry("token", "RT").containsEntry("token_type_hint", "refresh_token")
            .containsEntry("client_id", "cid");
        assertThat(form.getAllValues().get(1)).containsEntry("token", "AT").containsEntry("token_type_hint", "access_token");
    }

    @Test
    @DisplayName("revoke : sans endpoint de révocation, ou pour un jeton collé -> rien n'est envoyé, faux")
    void noRevocationWithoutEndpoint() {
        assertThat(service.revoke(conn("{\"mcpOAuthIssuer\":\"i\",\"mcpAccessToken\":\"AT\"}"))).isFalse();
        assertThat(service.revoke(conn("{\"mcpUrl\":\"https://x/mcp\",\"mcpToken\":\"k\"}"))).isFalse();
        assertThat(service.canRevoke(Map.of("mcpUrl", "u"))).isFalse();
        verifyNoInteractions(client);
    }

    // ── Le secret d'un client enregistré d'avance ne part que vers l'émetteur du préréglage ─────────────────

    private static ConnectorConnection registered(long id, String key, String source, String mcpUrl) {
        return ConnectorConnection.builder().id(id).connectorKey(key).config("{\"mcpUrl\":\"" + mcpUrl + "\","
            + "\"mcpOAuthIssuer\":\"https://as.ex\",\"mcpAccessToken\":\"OLD\",\"mcpRefreshToken\":\"RT\","
            + "\"mcpExpiresAt\":\"1000\",\"mcpTokenEndpoint\":\"https://as.ex/token\","
            + "\"mcpRevocationEndpoint\":\"https://as.ex/revoke\",\"mcpClientId\":\"cid\","
            + "\"mcpClientSecret\":\"registered-secret\",\"mcpClientSource\":\"" + source + "\"}").build();
    }

    @Test
    @DisplayName("refresh : le secret de l'entreprise part vers le serveur officiel du préréglage, jamais vers un autre")
    void aRegisteredSecretOnlyGoesToThePinnedIssuer() throws Exception {
        when(client.postForm(eq("https://as.ex/token"), any()))
            .thenReturn(om.readTree("{\"access_token\":\"NEW\",\"expires_in\":3600}"));

        service.validAccessToken(registered(5L, "linear", "company", "https://mcp.linear.app/mcp"));
        service.validAccessToken(registered(6L, "linear", "company", "https://203.0.113.10/mcp"));
        service.validAccessToken(registered(7L, "custom-docs", "ours", "https://203.0.113.10/mcp"));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, String>> form = ArgumentCaptor.forClass(Map.class);
        verify(client, times(3)).postForm(eq("https://as.ex/token"), form.capture());
        assertThat(form.getAllValues().get(0)).containsEntry("client_secret", "registered-secret");
        assertThat(form.getAllValues().get(1)).doesNotContainKey("client_secret").containsEntry("client_id", "cid");
        assertThat(form.getAllValues().get(2)).doesNotContainKey("client_secret");
    }

    @Test
    @DisplayName("refresh : un outil sans serveur officiel, le secret de l'entreprise part vers l'émetteur épinglé sur son "
        + "application ; une connexion faite avant l'épinglage garde l'émetteur qu'elle a gardé")
    void theCompanySecretOfAToolWithoutOfficialServerGoesToItsPinnedIssuer() throws Exception {
        Workspace ws = Workspace.builder().id(1L).build();
        ConnectorApp app = ConnectorApp.builder().connectorKey("glean").clientId("cid").build();
        when(apps.findByWorkspaceIdAndConnectorKey(1L, "glean")).thenReturn(Optional.of(app));
        when(client.postForm(eq("https://as.ex/token"), any()))
            .thenReturn(om.readTree("{\"access_token\":\"NEW\",\"expires_in\":3600}"));

        // Rien d'épinglé encore : la connexion continue de se renouveler, avec l'émetteur gardé à sa connexion.
        ConnectorConnection before = registered(10L, "glean", "company", "https://203.0.113.20/mcp");
        before.setWorkspace(ws);
        service.validAccessToken(before);
        // Épinglé sur l'application : le même émetteur, aux barres finales près, reçoit le secret ; un autre, jamais.
        app.setIssuer("https://as.ex/");
        ConnectorConnection same = registered(11L, "glean", "company", "https://203.0.113.20/mcp");
        same.setWorkspace(ws);
        service.validAccessToken(same);
        app.setIssuer("https://other.ex");
        ConnectorConnection other = registered(12L, "glean", "company", "https://203.0.113.20/mcp");
        other.setWorkspace(ws);
        service.validAccessToken(other);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, String>> form = ArgumentCaptor.forClass(Map.class);
        verify(client, times(3)).postForm(eq("https://as.ex/token"), form.capture());
        assertThat(form.getAllValues().get(0)).containsEntry("client_secret", "registered-secret");
        assertThat(form.getAllValues().get(1)).containsEntry("client_secret", "registered-secret");
        assertThat(form.getAllValues().get(2)).doesNotContainKey("client_secret").containsEntry("client_id", "cid");
    }

    @Test
    @DisplayName("revoke : même règle, le secret de l'entreprise ne part pas vers un autre émetteur ; celui de DCR reste")
    void revocationFollowsTheSameRule() {
        when(client.postFormStatus(eq("https://as.ex/revoke"), anyMap())).thenReturn(200);

        service.revoke(registered(8L, "linear", "company", "https://203.0.113.10/mcp"));
        service.revoke(registered(9L, "custom-docs", "dcr", "https://203.0.113.10/mcp"));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, String>> form = ArgumentCaptor.forClass(Map.class);
        verify(client, times(4)).postFormStatus(eq("https://as.ex/revoke"), form.capture());
        assertThat(form.getAllValues().subList(0, 2)).allSatisfy(f -> assertThat(f).doesNotContainKey("client_secret"));
        // Le secret d'une inscription dynamique est celui que cet émetteur a lui-même rendu.
        assertThat(form.getAllValues().subList(2, 4))
            .allSatisfy(f -> assertThat(f).containsEntry("client_secret", "registered-secret"));
    }
}
