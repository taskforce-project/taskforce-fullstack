package com.taskforce.tf_api.core.service.agent.tools;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.taskforce.tf_api.core.enums.NodeDomain;
import com.taskforce.tf_api.core.enums.NodeType;
import com.taskforce.tf_api.core.model.KnowledgeNode;
import com.taskforce.tf_api.core.model.TextOrigin;
import com.taskforce.tf_api.core.service.agent.AgentContext;
import com.taskforce.tf_api.core.service.agent.CortexGate;
import com.taskforce.tf_api.core.service.agent.ToolReads;
import com.taskforce.tf_api.core.service.brain.BrainAccessGuard;
import com.taskforce.tf_api.core.service.brain.BrainSearchService;
import com.taskforce.tf_api.core.service.brain.BrainViewer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Tests unitaires — {@link SearchBrainTool} (recherche sémantique Brain OS de l'agent).
 * Vérifie le formatage des résultats, le repli "aucune note", le topK par défaut et la troncature.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("SearchBrainTool")
class SearchBrainToolTest {

    @Mock private BrainSearchService search;
    @Mock private BrainAccessGuard access;

    /** Ce que lit la personne de la conversation (espace 1, personne 7) : la recherche passe par elle. */
    private final BrainViewer viewer = BrainViewer.seeing(1L, List.of(3L));

    private SearchBrainTool tool() { return new SearchBrainTool(search, access); }

    private KnowledgeNode node(String title, String content) {
        return KnowledgeNode.builder()
            .type(NodeType.DECISION).domain(NodeDomain.PROJET).title(title).content(content).build();
    }

    @Test
    @DisplayName("métadonnées : name search_brain + schema avec query requis")
    void metadata() {
        var t = tool();
        assertThat(t.name()).isEqualTo("search_brain");
        assertThat(t.description()).contains("Brain OS");
        assertThat(t.parametersSchema()).containsEntry("type", "object");
    }

    @Test
    @DisplayName("aucun résultat → message 'Aucune note pertinente trouvée.'")
    void no_result() {
        when(search.retrieveRelevant(any(), anyString(), anyInt())).thenReturn(List.of());
        assertThat(tool().execute(Map.of("query", "x"), new AgentContext("acme", 1L, 7L)))
            .isEqualTo("No relevant note found.");
    }

    @Test
    @DisplayName("résultats formatés avec domaine, titre et extrait tronqué (>200 car)")
    void formats_hits_with_truncation() {
        String longContent = "a".repeat(250);
        when(access.viewer(1L, 7L)).thenReturn(viewer);
        when(search.retrieveRelevant(any(), anyString(), anyInt()))
            .thenReturn(List.of(node("Choix techno", longContent), node("Sans contenu", null)));

        String out = tool().execute(Map.of("query", "techno", "topK", 3), new AgentContext("acme", 1L, 7L));

        assertThat(out).contains("Relevant notes").contains("Choix techno").contains("Sans contenu");
        assertThat(out).contains("…"); // contenu long tronqué
        verify(search).retrieveRelevant(eq(viewer), eq("techno"), eq(3));
    }

    @Test
    @DisplayName("topK absent → défaut 5")
    void default_topk() {
        when(access.viewer(1L, 7L)).thenReturn(viewer);
        when(search.retrieveRelevant(any(), anyString(), anyInt())).thenReturn(List.of());
        tool().execute(Map.of("query", "q"), new AgentContext("acme", 1L, 7L));
        verify(search).retrieveRelevant(eq(viewer), eq("q"), eq(5));
    }

    @Test
    @DisplayName("V142 : chaque note rendue dit son niveau à la réponse qui l'appelle ; une note du dehors, son origine")
    void each_note_says_its_level() {
        when(access.viewer(1L, 7L)).thenReturn(viewer);
        KnowledgeNode imported = node("Imported", "From Slack");
        imported.written(TextOrigin.TEXT);
        when(search.retrieveRelevant(any(), anyString(), anyInt())).thenReturn(List.of(node("Ours", "Written here"), imported));
        List<ToolReads.Seen> seen = new java.util.ArrayList<>();

        ToolReads.during(() -> tool().execute(Map.of("query", "x"), new AgentContext("acme", 1L, 7L)), seen::add);

        assertThat(seen).containsExactly(new ToolReads.Seen(TextOrigin.TEXT, java.util.Set.of(CortexGate.NOTE_FROM_OUTSIDE)));
    }
}
