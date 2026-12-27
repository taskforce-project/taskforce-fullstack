package com.taskforce.tf_api.core.security;

import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;

import com.taskforce.tf_api.core.model.TextOrigin;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * L'agent d'une session déléguée, lu sur le principal que pose {@link DeliverySessionFilter} : l'activité d'une issue dit
 * par qui est passée une action faite au nom de la personne.
 */
@DisplayName("DelegatedAgent")
class DelegatedAgentTest {

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("la mission d'une session déléguée, lue dans son jeton ; aucune pour une personne ou un autre jeton (TF-J2-7)")
    void reads_the_mission_of_a_delegated_session() {
        SecurityContextHolder.getContext().setAuthentication(token(person().claim(DeliverySessionFilter.RUN_CLAIM, 100L)));
        assertThat(DelegatedAgent.missionRun()).contains(100L);

        SecurityContextHolder.getContext().setAuthentication(token(person().claim(DeliverySessionFilter.RUN_CLAIM, "101")));
        assertThat(DelegatedAgent.missionRun()).contains(101L);

        SecurityContextHolder.getContext().setAuthentication(token(person().claim(DeliverySessionFilter.RUN_CLAIM, "x")));
        assertThat(DelegatedAgent.missionRun()).isEmpty();

        SecurityContextHolder.getContext().setAuthentication(token(person()));
        assertThat(DelegatedAgent.missionRun()).isEmpty();

        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken("pierre", "x"));
        assertThat(DelegatedAgent.missionRun()).isEmpty();
    }

    private static JwtAuthenticationToken token(Jwt.Builder claims) {
        return new JwtAuthenticationToken(claims.build(), List.of(), "pierre@acme.dev");
    }

    private static Jwt.Builder person() {
        return Jwt.withTokenValue("t").header("alg", "none").claim("email", "pierre@acme.dev");
    }

    @ParameterizedTest(name = "agent [{0}] -> {1}")
    @CsvSource(value = {
        "Claude Code     | Claude Code",
        "'  Claude Code '| Claude Code",
        "''              | Agent",   // un nom vide garde la trace d'un agent, sans en inventer un
        "NULL            | Agent",   // un principal délégué sans le nom de son agent
    }, delimiter = '|', nullValues = "NULL")
    void reads_the_agent_of_a_delegated_session(String agent, String expected) {
        Jwt.Builder claims = person().claim(DeliverySessionFilter.RUN_CLAIM, 100L);
        if (agent != null) claims.claim(DeliverySessionFilter.AGENT_CLAIM, agent);
        SecurityContextHolder.getContext().setAuthentication(token(claims));

        assertThat(DelegatedAgent.current()).contains(expected);
    }

    @Test
    @DisplayName("la personne elle-même : aucun agent, même si un nom d'agent traîne dans son jeton")
    void a_person_has_no_agent() {
        SecurityContextHolder.getContext().setAuthentication(token(person().claim(DeliverySessionFilter.AGENT_CLAIM, "X")));

        assertThat(DelegatedAgent.current()).isEmpty();
    }

    @Test
    @DisplayName("sans authentification, ou une autre que par jeton : aucun agent")
    void no_jwt_no_agent() {
        assertThat(DelegatedAgent.current()).isEmpty();

        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken("pierre", "x"));

        assertThat(DelegatedAgent.current()).isEmpty();
    }

    @Test
    @DisplayName("un geste de Cortex dans la conversation : « Cortex » pendant le geste seulement, même imbriqué")
    void cortex_acts_for_the_person_during_its_gesture() {
        SecurityContextHolder.getContext().setAuthentication(token(person()));

        String inside = DelegatedAgent.actingAs("Cortex", () -> {
            String nested = DelegatedAgent.actingAs("Other", () -> DelegatedAgent.current().orElseThrow());
            return nested + "/" + DelegatedAgent.current().orElseThrow();
        });

        assertThat(inside).isEqualTo("Other/Cortex");
        assertThat(DelegatedAgent.current()).isEmpty();
    }

    @Test
    @DisplayName("un geste qui échoue ne laisse pas « Cortex » sur le fil")
    void a_failed_gesture_leaves_nothing_behind() {
        try {
            DelegatedAgent.actingAs("Cortex", () -> { throw new IllegalStateException("boom"); });
        } catch (IllegalStateException expected) {
            // l'échec remonte tel quel
        }

        assertThat(DelegatedAgent.current()).isEmpty();
    }

    @Test
    @DisplayName("le modèle qui fait parler Cortex (R123) : pendant l'action seulement, même imbriqué, et blanc ne compte pas")
    void the_model_holds_during_the_action_only() {
        String inside = DelegatedAgent.withModel("qwen3:8b", () -> DelegatedAgent.actingAs("Cortex", () -> {
            String nested = DelegatedAgent.withModel(" qwen3:14b ", () -> DelegatedAgent.model().orElseThrow());
            return nested + "/" + DelegatedAgent.model().orElseThrow();
        }));

        assertThat(inside).isEqualTo("qwen3:14b/qwen3:8b");
        assertThat(DelegatedAgent.model()).isEmpty();
        assertThat(DelegatedAgent.withModel("  ", DelegatedAgent::model)).isEmpty();
        // Un modèle nul n'en pose aucun, même sous un autre : le geste n'a pas de modèle connu.
        assertThat(DelegatedAgent.withModel("qwen3:8b", () -> DelegatedAgent.withModel(null, DelegatedAgent::model))).isEmpty();
    }

    @Test
    @DisplayName("un outil du serveur MCP, ou la session d'une mission, écrit pour un agent ; Cortex dans la conversation, non (ADR-032)")
    void an_mcp_tool_or_a_mission_session_writes_for_an_agent() {
        assertThat(DelegatedAgent.agentWrites()).isFalse();
        // Pendant l'outil seulement, même imbriqué, et le geste de Cortex qu'il lui demande aussi.
        assertThat(DelegatedAgent.throughMcp(() -> DelegatedAgent.throughMcp(DelegatedAgent::agentWrites)
            && DelegatedAgent.actingAs("Cortex", DelegatedAgent::agentWrites) && DelegatedAgent.agentWrites())).isTrue();
        assertThat(DelegatedAgent.agentWrites()).isFalse();
        try {
            DelegatedAgent.throughMcp(() -> { throw new IllegalStateException("boom"); });
        } catch (IllegalStateException expected) {
            // l'échec remonte tel quel
        }
        assertThat(DelegatedAgent.agentWrites()).isFalse();
        // Cortex dans la conversation écrit pour la personne qui le lui demande ; l'agent à l'essai, pour lui.
        assertThat(DelegatedAgent.actingAs("Cortex", DelegatedAgent::agentWrites)).isFalse();
        assertThat(DelegatedAgent.actingAs("Cortex", () -> DelegatedAgent.forTrialAgent(7L, DelegatedAgent::agentWrites))).isTrue();
        assertThat(DelegatedAgent.agentWrites()).isFalse();
        // L'agent d'une mission, par sa session déléguée, sans le MCP.
        SecurityContextHolder.getContext().setAuthentication(token(person().claim(DeliverySessionFilter.RUN_CLAIM, 100L)));
        assertThat(DelegatedAgent.agentWrites()).isTrue();
        SecurityContextHolder.getContext().setAuthentication(token(person()));
        assertThat(DelegatedAgent.agentWrites()).isFalse();
    }

    @Test
    @DisplayName("la mission qui écrit : celle de la session déléguée ou de l'agent à l'essai, aucune hors d'une mission (V142)")
    void the_mission_that_writes() {
        // Hors d'une mission, aucun run, même par le serveur MCP.
        assertThat(DelegatedAgent.writingRun()).isEmpty();
        assertThat(DelegatedAgent.throughMcp(DelegatedAgent::writingRun)).isEmpty();
        // L'agent à l'essai écrit pour sa mission, pendant l'action seulement, même après un échec.
        assertThat(DelegatedAgent.forTrialAgent(7L, DelegatedAgent::writingRun)).contains(7L);
        assertThat(DelegatedAgent.forTrialAgent(7L, () -> DelegatedAgent.forTrialAgent(null, DelegatedAgent::writingRun))).isEmpty();
        try {
            DelegatedAgent.forTrialAgent(7L, () -> { throw new IllegalStateException("boom"); });
        } catch (IllegalStateException expected) {
            // l'échec remonte tel quel
        }
        assertThat(DelegatedAgent.writingRun()).isEmpty();
        // La session déléguée d'une mission passe avant l'agent à l'essai.
        SecurityContextHolder.getContext().setAuthentication(token(person().claim(DeliverySessionFilter.RUN_CLAIM, 100L)));
        assertThat(DelegatedAgent.writingRun()).contains(100L);
        assertThat(DelegatedAgent.forTrialAgent(7L, DelegatedAgent::writingRun)).contains(100L);
    }

    @Test
    @DisplayName("le niveau de ce qui s'écrit : un agent, le brouillon qu'une personne approuve, sinon des personnes (V142)")
    void the_level_of_what_is_written() {
        assertThat(DelegatedAgent.writingOrigin()).isEqualTo(TextOrigin.PEOPLE);
        assertThat(DelegatedAgent.throughMcp(DelegatedAgent::writingOrigin)).isEqualTo(TextOrigin.TEXT);
        assertThat(DelegatedAgent.forTrialAgent(7L, DelegatedAgent::writingOrigin)).isEqualTo(TextOrigin.TEXT);
        assertThat(DelegatedAgent.actingAs("Cortex", DelegatedAgent::writingOrigin)).isEqualTo(TextOrigin.PEOPLE);
        // Un brouillon : son niveau, jamais moins qu'un agent qui écrit, et le pire de deux brouillons imbriqués.
        assertThat(DelegatedAgent.drafted(TextOrigin.TITLES, DelegatedAgent::writingOrigin)).isEqualTo(TextOrigin.TITLES);
        assertThat(DelegatedAgent.drafted(TextOrigin.PEOPLE, DelegatedAgent::writingOrigin)).isEqualTo(TextOrigin.PEOPLE);
        assertThat(DelegatedAgent.drafted(null, DelegatedAgent::writingOrigin)).isEqualTo(TextOrigin.TEXT);
        assertThat(DelegatedAgent.drafted(TextOrigin.TITLES, () -> DelegatedAgent.throughMcp(DelegatedAgent::writingOrigin)))
            .isEqualTo(TextOrigin.TEXT);
        assertThat(DelegatedAgent.drafted(TextOrigin.TITLES, () -> DelegatedAgent.drafted(TextOrigin.PEOPLE,
            DelegatedAgent::writingOrigin))).isEqualTo(TextOrigin.TITLES);
        try {
            DelegatedAgent.drafted(TextOrigin.TEXT, () -> { throw new IllegalStateException("boom"); });
        } catch (IllegalStateException expected) {
            // l'échec remonte tel quel
        }
        assertThat(DelegatedAgent.writingOrigin()).isEqualTo(TextOrigin.PEOPLE);
        // Une réécriture entière par le serveur : pendant l'action seulement.
        assertThat(DelegatedAgent.rewriting()).isFalse();
        assertThat(DelegatedAgent.rewrite(TextOrigin.TITLES, () -> DelegatedAgent.rewriting()
            && DelegatedAgent.writingOrigin() == TextOrigin.TITLES)).isTrue();
        assertThat(DelegatedAgent.drafted(TextOrigin.PEOPLE, DelegatedAgent::rewriting)).isFalse();
        try {
            DelegatedAgent.rewrite(TextOrigin.PEOPLE, () -> { throw new IllegalStateException("boom"); });
        } catch (IllegalStateException expected) {
            // l'échec remonte tel quel
        }
        assertThat(DelegatedAgent.rewriting()).isFalse();
        assertThat(DelegatedAgent.writingOrigin()).isEqualTo(TextOrigin.PEOPLE);
    }

    @Test
    @DisplayName("une action qui échoue ne laisse pas son modèle sur le fil")
    void a_failed_action_leaves_no_model_behind() {
        try {
            DelegatedAgent.withModel("qwen3:8b", () -> { throw new IllegalStateException("boom"); });
        } catch (IllegalStateException expected) {
            // l'échec remonte tel quel
        }

        assertThat(DelegatedAgent.model()).isEmpty();
    }
}
