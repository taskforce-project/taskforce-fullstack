package com.taskforce.tf_api.core.service;

import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import com.taskforce.tf_api.core.dto.response.AssistantAnswer.AssistantRead;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.agent.AgentContext;
import com.taskforce.tf_api.core.service.agent.CortexRecordService;
import com.taskforce.tf_api.core.service.agent.TargetSystems;
import com.taskforce.tf_api.core.service.integration.ConnectorCatalog;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

import jakarta.persistence.EntityManager;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Une conversation supprimée l'est en entier : le dossier d'une réponse (V107) garde la question, ce que Cortex a demandé à
 * ses outils et ce qu'ils ont rendu.
 */
@DisplayName("Supprimer une conversation efface le dossier de ses réponses (intégration Postgres)")
@Import({AiConversationService.class, CortexRecordService.class, TargetSystems.class, ConnectorCatalog.class})
class ConversationDeletionIntegrationTest extends AbstractIntegrationTest {

    @Autowired private AiConversationService service;
    @Autowired private CortexRecordService records;
    @Autowired private UserRepository users;
    @Autowired private WorkspaceRepository workspaces;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private EntityManager entityManager;

    @MockitoBean private LlmClient llm;
    @MockitoBean private AiMeter aiMeter;

    private AgentContext ctx;

    @BeforeEach
    void someoneWhoTalksToCortex() {
        User user = users.save(User.builder().keycloakId("kc-cortex").email("cortex@it.dev").isActive(true).build());
        Workspace ws = workspaces.save(Workspace.builder().name("WS").slug("ws-cortex").owner(user).build());
        ctx = new AgentContext(ws.getSlug(), ws.getId(), user.getId());
    }

    private Long conversation() {
        return service.create(ctx.workspaceId(), ctx.userId(), null, null).getId();
    }

    /** Le dossier d'une réponse qui a lu un outil. */
    private UUID aRecord() {
        UUID id = records.open(ctx, "Quel est le budget ?", Map.of());
        records.append(id, "action.result", CortexRecordService.Actor.SERVER,
            Map.of("tool", "read_page", "status", "success", "output", "42 000 euros"));
        return id;
    }

    @Test
    @DisplayName("le sien part, que la réponse le garde avec sa lecture ou à part ; celui d'une autre conversation reste")
    void itsRecordsGoWithIt() {
        Long deleted = conversation();
        UUID read = aRecord();
        service.appendAnswer(deleted, "42 000 euros", null, 0, null,
            new AssistantRead(null, null, null, 0, null, null, null, null, null, read.toString()), null);
        UUID remadeCard = aRecord();
        service.appendAnswer(deleted, "La carte, refaite", null, 0, null, null, null, remadeCard.toString());
        service.appendMessage(deleted, "assistant", "Sans outil", null, 0);
        Long kept = conversation();
        UUID other = aRecord();
        service.appendAnswer(kept, "42 000 euros", null, 0, null, null, null, other.toString());
        jdbc.update("INSERT INTO eval_cases (workspace_id, created_at, criteria_at, source_record, title, question, asked_on, "
            + "notes, cassette, criteria) VALUES (?, now(), now(), ?, 'Budget', 'Quel est le budget ?', current_date, '[]', '[]', "
            + "'[]')", ctx.workspaceId(), read);

        service.delete(deleted, ctx.userId());
        entityManager.flush();

        assertThat(jdbc.queryForList("SELECT id FROM cortex_records WHERE user_id = ?", UUID.class, ctx.userId()))
            .containsExactly(other);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM cortex_record_events WHERE record_id IN (?, ?)", Integer.class,
            read, remadeCard)).isZero();
        assertThat(service.detail(kept, ctx.userId()).messages()).hasSize(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM eval_cases WHERE title = 'Budget' AND source_record IS NULL",
            Integer.class)).as("un cas de la banque tiré de cette réponse reste").isEqualTo(1);
    }
}
