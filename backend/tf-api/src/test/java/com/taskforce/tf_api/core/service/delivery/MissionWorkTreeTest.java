package com.taskforce.tf_api.core.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import jakarta.validation.Validation;
import jakarta.validation.ValidatorFactory;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import com.fasterxml.jackson.databind.JsonNode;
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
    @DisplayName("une consommation refusée et revenue sans ses nombres dit qu'ils manquent")
    void a_refused_usage_says_it_is_missing() {
        assertThat(MissionWorkTree.usage(new RunnerResultRequest.Usage(null, null, null, null, null, null, true)))
            .isEqualTo(Map.of("from", "claude-code", "unread", true));
    }

    private static RunnerEventsRequest.Finish finish(String status, Integer actions, RunnerEventsRequest.Tokens tokens, String from) {
        return new RunnerEventsRequest.Finish(status, 5L, actions, tokens, from, null, null);
    }

    static Stream<RunnerEventsRequest.Work> placesOutOfBounds() {
        return Stream.of(
            new RunnerEventsRequest.Work(0, null),
            new RunnerEventsRequest.Work(1_000_001, 1),
            new RunnerEventsRequest.Work(1, -1),
            new RunnerEventsRequest.Work(1, null, -5L, null, null),
            new RunnerEventsRequest.Work(1, null, Long.MAX_VALUE, null, null),
            new RunnerEventsRequest.Work(1, 2, null, new RunnerEventsRequest.Launch(0, "x", null, null, null), null),
            new RunnerEventsRequest.Work(null, 1, null, null, finish("perfect", 1, TOKENS, "stream")),
            new RunnerEventsRequest.Work(null, 1, null, null, finish(null, 1, TOKENS, "stream")),
            new RunnerEventsRequest.Work(null, 1, null, null, finish("completed", 1_000_001, TOKENS, "stream")),
            new RunnerEventsRequest.Work(null, 1, null, null, finish("completed", 1, new RunnerEventsRequest.Tokens(-1L, 1L, 1L, 1L), "stream")),
            new RunnerEventsRequest.Work(null, 1, null, null, finish("completed", 1, TOKENS, "a guess")),
            new RunnerEventsRequest.Work(1, 1, 5L, null, null, true));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("placesOutOfBounds")
    @DisplayName("une place hors de ses bornes se laisse tomber en entier, et l'événement dit qu'elle manque")
    void a_place_out_of_bounds_is_dropped_and_said(RunnerEventsRequest.Work work) {
        RunnerEventsRequest.Work kept = MissionWorkTree.sound(work);
        assertThat(MissionWorkTree.place(kept)).isEqualTo(Map.of("unplaced", true));
        assertThat(MissionWorkTree.started(kept.started())).isEmpty();
        assertThat(MissionWorkTree.ended(kept.ended())).isEmpty();
    }

    @Test
    @DisplayName("le serveur accepte tout ce que le runner peut envoyer de plus long et de plus grand (contracts/evidence/work-tree-bounds.json)")
    void the_server_accepts_the_most_the_runner_sends() throws Exception {
        JsonNode most = EvidenceExampleContractTest.example("work-tree-bounds.json");
        int number = most.get("number").asInt();
        long count = most.get("count").asLong();
        String name = "n".repeat(most.get("name").asInt());
        String type = "t".repeat(most.get("agentType").asInt());
        String model = "m".repeat(most.get("model").asInt());
        RunnerEventsRequest.Tokens tokens = new RunnerEventsRequest.Tokens(count, count, count, count);

        RunnerEventsRequest.Work launched = new RunnerEventsRequest.Work(number, number, count,
            new RunnerEventsRequest.Launch(number, name, type, model, true, true), null);
        RunnerEventsRequest.Work ended = new RunnerEventsRequest.Work(number, number, count, null, new RunnerEventsRequest.Finish("completed",
            count, number, tokens, "transcript", Collections.nCopies(most.get("models").asInt(), model), number));
        RunnerResultRequest.Usage usage = new RunnerResultRequest.Usage(number, count, tokens, Collections.nCopies(
            most.get("usageModels").asInt(), new RunnerResultRequest.ModelUsage(model, count, count, count, count, count)), count, true);

        assertThat(MissionWorkTree.sound(launched)).isSameAs(launched);
        assertThat(MissionWorkTree.sound(ended)).isSameAs(ended);
        try (ValidatorFactory bounds = Validation.buildDefaultValidatorFactory()) {
            assertThat(bounds.getValidator().validate(usage)).isEmpty();
        }
        // Et le dossier garde ces mots en entier.
        assertThat(MissionWorkTree.started(launched.started())).containsEntry("name", name).containsEntry("agentType", type)
            .containsEntry("modelAsked", model);
    }

    @Test
    @DisplayName("une place qui tient dans ses bornes ne change pas, et un événement sans place n'en reçoit pas")
    void a_sound_place_is_kept() {
        RunnerEventsRequest.Work work = new RunnerEventsRequest.Work(1_000_000, 1, 14L, null, finish("completed", 0, TOKENS, "stream"));
        assertThat(MissionWorkTree.sound(work)).isSameAs(work);
        assertThat(MissionWorkTree.sound(null)).isNull();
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
