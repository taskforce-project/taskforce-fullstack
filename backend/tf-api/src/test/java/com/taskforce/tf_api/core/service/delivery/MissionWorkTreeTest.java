package com.taskforce.tf_api.core.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Arrays;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.dto.request.RunnerResultRequest;

/** L'arbre du travail tel que le dossier l'écrit : ce que le runner ne dit pas n'y est pas, jamais à zéro. */
@DisplayName("L'arbre du travail au dossier")
class MissionWorkTreeTest {

    private static final RunnerEventsRequest.Tokens TOKENS = new RunnerEventsRequest.Tokens(5L, null, 0L, 2L);

    @Test
    @DisplayName("ce que le runner ne dit pas n'est pas écrit")
    void what_is_missing_stays_missing() {
        assertThat(MissionWorkTree.place(new RunnerEventsRequest.Work(null, null))).isEmpty();
        assertThat(MissionWorkTree.started(null)).isEmpty();
        assertThat(MissionWorkTree.started(new RunnerEventsRequest.Launch(null, " ", "", null, null))).isEmpty();
        assertThat(MissionWorkTree.ended(null)).isEmpty();
        assertThat(MissionWorkTree.ended(new RunnerEventsRequest.Finish("failed", null, null, null, "stream", Arrays.asList(null, " "), null)))
            .containsExactlyEntriesOf(Map.of("status", "failed"));
        assertThat(MissionWorkTree.usage(null)).isNull();
        assertThat(MissionWorkTree.usage(new RunnerResultRequest.Usage(null, null, null, List.of(), null, false)))
            .containsExactlyEntriesOf(Map.of("from", "claude-code"));
    }

    @Test
    @DisplayName("les jetons de sortie que Claude Code ne donne pas sont absents, un vrai zéro reste")
    void an_unknown_count_is_absent() {
        Map<String, Object> ended = MissionWorkTree.ended(new RunnerEventsRequest.Finish("completed", 0L, 0, TOKENS, "stream", List.of(" m "), 0));
        assertThat(ended).containsEntry("durationMs", 0L).containsEntry("actions", 0).containsEntry("compactions", 0)
            .containsEntry("tokensFrom", "stream").containsEntry("models", List.of("m"));
        assertThat(ended.get("tokens")).isEqualTo(Map.of("input", 5L, "cacheRead", 0L, "cacheWrite", 2L));
    }

    @Test
    @DisplayName("un sous-agent dont le lancement ne s'est pas vu le dit ; un nom est toujours donné comme les mots de l'agent")
    void a_launch_nobody_saw() {
        assertThat(MissionWorkTree.started(new RunnerEventsRequest.Launch(null, null, "Explore", null, null, true)))
            .isEqualTo(Map.of("agentType", "Explore", "unseen", true));
        assertThat(MissionWorkTree.started(new RunnerEventsRequest.Launch(2, "x".repeat(300), null, "haiku", true)))
            .containsEntry("parent", 2).containsEntry("nameFrom", "agent").containsEntry("background", true)
            .doesNotContainKey("unseen")
            .hasEntrySatisfying("name", name -> assertThat((String) name).hasSizeLessThanOrEqualTo(120));
    }

    @Test
    @DisplayName("la consommation dit qui l'annonce, et qui tient l'horloge")
    void usage_says_who_said_it() {
        Map<String, Object> usage = MissionWorkTree.usage(new RunnerResultRequest.Usage(3, 900L, TOKENS,
            List.of(new RunnerResultRequest.ModelUsage(" m ", 1L, 2L, 3L, 4L, null)), 77L, true));
        assertThat(usage).containsEntry("from", "claude-code").containsEntry("durationFrom", "runner").containsEntry("turns", 3)
            .containsEntry("includesEarlier", true).containsEntry("apiPriceMicroUsd", 77L)
            .containsEntry("models", List.of(Map.of("model", "m", "input", 1L, "output", 2L, "cacheRead", 3L, "cacheWrite", 4L)));
    }
}
