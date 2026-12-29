package com.taskforce.tf_api.core.service.mcp;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.enums.ConnectionState;
import com.taskforce.tf_api.core.model.ConnectorConnection;
import com.taskforce.tf_api.core.repository.ConnectorConnectionRepository;
import com.taskforce.tf_api.shared.exception.BusinessException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Un appel à l'API d'un éditeur (Google Drive, Microsoft 365) que l'éditeur refuse : renouveler, reconnecter, attendre. */
@ExtendWith(MockitoExtension.class)
@DisplayName("CompanyConnections : un appel refusé")
class CompanyConnectionsTest {

    @Mock private ConnectorConnectionRepository repository;
    @Mock private McpTokenService tokens;

    private final List<String> calls = new ArrayList<>();
    private ConnectorConnection conn;
    private CompanyConnections.Usable usable;
    private CompanyConnections connections;

    @BeforeEach
    void setup() {
        connections = new CompanyConnections(repository, tokens, new ObjectMapper());
        conn = ConnectorConnection.builder().id(3L).connectorKey("google-drive").config("{}").build();
        usable = connections.of(conn);
        when(tokens.validAccessToken(conn)).thenReturn("OLD");
    }

    /** L'API de l'éditeur : elle accepte les jetons donnés et refuse les autres (401). */
    private Function<String, String> api(String... accepted) {
        List<String> valid = List.of(accepted);
        return token -> {
            calls.add(token);
            if (!valid.contains(token)) throw new CompanyApiHttp.Unauthorized();
            return "read with " + token;
        };
    }

    @Test
    @DisplayName("un refus : le jeton renouvelé sert à l'appel refait, et la connexion reste branchée")
    void renewedTokenServesTheCall() {
        when(tokens.renew(conn)).thenReturn(McpTokenService.Renewal.renewed("NEW"));

        assertThat(connections.call(usable, api("NEW"))).isEqualTo("read with NEW");
        assertThat(calls).containsExactly("OLD", "NEW");
        assertThat(conn.getState()).isEqualTo(ConnectionState.CONNECTED);
    }

    @Test
    @DisplayName("un refus que le jeton renouvelé ne répare pas : la connexion est à refaire, et la personne le lit")
    void stillRefusedNeedsReconnect() {
        when(tokens.renew(conn)).thenReturn(McpTokenService.Renewal.renewed("NEW"));

        assertThatThrownBy(() -> connections.call(usable, api()))
            .isInstanceOf(BusinessException.class).hasMessage(CompanyConnections.RECONNECT);
        assertThat(conn.getState()).isEqualTo(ConnectionState.NEEDS_RECONNECT);
        verify(repository).save(conn);
    }

    @Test
    @DisplayName("un renouvellement réussi qui rend le jeton refusé : l'appel se refait une fois, puis la connexion est à refaire")
    void renewalWithTheRefusedTokenNeedsReconnect() {
        when(tokens.renew(conn)).thenReturn(McpTokenService.Renewal.renewed("OLD"));

        assertThatThrownBy(() -> connections.call(usable, api()))
            .isInstanceOf(BusinessException.class).hasMessage(CompanyConnections.RECONNECT);
        assertThat(calls).containsExactly("OLD", "OLD");
        assertThat(conn.getState()).isEqualTo(ConnectionState.NEEDS_RECONNECT);
    }

    @Test
    @DisplayName("un refus sans renouvellement possible : la connexion est à refaire, sans second appel")
    void noRenewalNeedsReconnect() {
        when(tokens.renew(conn)).thenReturn(McpTokenService.Renewal.reconnect());

        assertThatThrownBy(() -> connections.call(usable, api()))
            .isInstanceOf(BusinessException.class).hasMessage(CompanyConnections.RECONNECT);
        assertThat(calls).containsExactly("OLD");
        assertThat(conn.getState()).isEqualTo(ConnectionState.NEEDS_RECONNECT);
    }

    @Test
    @DisplayName("un refus pendant une panne passagère du renouvellement : la connexion reste branchée, sans second appel")
    void renewalOutageKeepsTheConnection() {
        when(tokens.renew(conn)).thenReturn(McpTokenService.Renewal.outage("OLD"));

        assertThatThrownBy(() -> connections.call(usable, api()))
            .isInstanceOf(BusinessException.class).hasMessage(CompanyConnections.RENEWAL_DOWN);
        assertThat(calls).containsExactly("OLD");
        assertThat(conn.getState()).isEqualTo(ConnectionState.CONNECTED);
        verify(repository, never()).save(any());
    }
}
