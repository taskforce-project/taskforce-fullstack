package com.taskforce.tf_api.core.service.delivery;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import jakarta.validation.Validation;
import jakarta.validation.Validator;

import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.dto.request.RunnerResultRequest;
import com.taskforce.tf_api.core.harness.evidence.EvidenceIntake;

/**
 * L'arbre du travail au dossier (contracts/README.md, « The work tree ») : la place de chaque événement (son appel d'outil,
 * son sous-agent), le lancement et la fin des sous-agents, et ce que la mission a consommé. Ce que le runner n'envoie pas
 * n'est pas écrit : un nombre qui manque est inconnu, jamais zéro.
 */
final class MissionWorkTree {

    /** Qui annonce les jetons, les tours et le prix : l'agent, pas TaskForce. */
    static final String SAID_BY = "claude-code";
    /** Qui mesure le temps que l'agent a tourné. */
    static final String CLOCK = "runner";
    private static final int MAX_NAME = 120;
    private static final Validator BOUNDS = Validation.buildDefaultValidatorFactory().getValidator();
    private static final RunnerEventsRequest.Work UNPLACED = new RunnerEventsRequest.Work(null, null, null, null, null, true);

    private MissionWorkTree() {
    }

    /**
     * La place telle que le dossier peut la garder : une place hors de ses bornes se laisse tomber en entier, et l'événement dit
     * qu'elle manque. Sans cette marque, il passerait pour une action de l'agent principal.
     */
    static RunnerEventsRequest.Work sound(RunnerEventsRequest.Work work) {
        if (work == null) return null;
        return Boolean.TRUE.equals(work.unplaced()) || !BOUNDS.validate(work).isEmpty() ? UNPLACED : work;
    }

    /** La place d'un événement : son appel, son sous-agent (absent pour l'agent principal), la durée de son outil. */
    static Map<String, Object> place(RunnerEventsRequest.Work work) {
        Map<String, Object> data = new LinkedHashMap<>();
        if (Boolean.TRUE.equals(work.unplaced())) data.put("unplaced", true);
        if (work.call() != null) data.put("call", work.call());
        if (work.agent() != null) data.put("agent", work.agent());
        if (work.durationMs() != null) data.put("durationMs", work.durationMs());
        return data;
    }

    /**
     * Le lancement d'un sous-agent, sans sa consigne, gardée à côté de la chaîne. Son nom est ce que l'agent a écrit en le
     * lançant, et le dossier le dit ({@code nameFrom}).
     */
    static Map<String, Object> started(RunnerEventsRequest.Launch launch) {
        Map<String, Object> data = new LinkedHashMap<>();
        if (launch == null) return data;
        if (launch.parent() != null) data.put("parent", launch.parent());
        if (launch.name() != null && !launch.name().isBlank()) {
            data.put("name", EvidenceIntake.clip(launch.name().strip(), MAX_NAME));
            data.put("nameFrom", "agent");
        }
        put(data, "agentType", launch.type());
        put(data, "modelAsked", launch.modelAsked());
        if (launch.background() != null) data.put("background", launch.background());
        if (Boolean.TRUE.equals(launch.unseen())) data.put("unseen", true);
        return data;
    }

    /** La fin d'un sous-agent, telle que Claude Code la dit. */
    static Map<String, Object> ended(RunnerEventsRequest.Finish finish) {
        Map<String, Object> data = new LinkedHashMap<>();
        if (finish == null) return data;
        data.put("status", finish.status());
        if (finish.durationMs() != null) data.put("durationMs", finish.durationMs());
        if (finish.actions() != null) data.put("actions", finish.actions());
        if (finish.tokens() != null) {
            data.put("tokens", tokens(finish.tokens()));
            put(data, "tokensFrom", finish.tokensFrom());
        }
        if (finish.models() != null) {
            List<String> models = finish.models().stream().filter(Objects::nonNull).map(String::strip).filter(m -> !m.isEmpty())
                .map(m -> EvidenceIntake.clip(m, MAX_NAME)).toList();
            if (!models.isEmpty()) data.put("models", models);
        }
        if (finish.compactions() != null) data.put("compactions", finish.compactions());
        return data;
    }

    /** Ce que la mission a consommé, tel que Claude Code l'annonce ; null quand il ne l'a pas dit. */
    static Map<String, Object> usage(RunnerResultRequest.Usage usage) {
        if (usage == null) return null;
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("from", SAID_BY);
        if (usage.turns() != null) data.put("turns", usage.turns());
        if (usage.durationMs() != null) {
            data.put("durationMs", usage.durationMs());
            data.put("durationFrom", CLOCK);
        }
        if (usage.main() != null) data.put("main", tokens(usage.main()));
        if (usage.models() != null && !usage.models().isEmpty()) {
            data.put("models", usage.models().stream().filter(Objects::nonNull).map(MissionWorkTree::model).toList());
        }
        if (usage.apiPriceMicroUsd() != null) data.put("apiPriceMicroUsd", usage.apiPriceMicroUsd());
        if (Boolean.TRUE.equals(usage.includesEarlier())) data.put("includesEarlier", true);
        if (Boolean.TRUE.equals(usage.unread())) data.put("unread", true);
        return data;
    }

    private static Map<String, Object> model(RunnerResultRequest.ModelUsage usage) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("model", usage.model().strip());
        data.put("input", usage.input());
        data.put("output", usage.output());
        data.put("cacheRead", usage.cacheRead());
        data.put("cacheWrite", usage.cacheWrite());
        if (usage.apiPriceMicroUsd() != null) data.put("apiPriceMicroUsd", usage.apiPriceMicroUsd());
        return data;
    }

    private static Map<String, Object> tokens(RunnerEventsRequest.Tokens tokens) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("input", tokens.input());
        if (tokens.output() != null) data.put("output", tokens.output());
        data.put("cacheRead", tokens.cacheRead());
        data.put("cacheWrite", tokens.cacheWrite());
        return data;
    }

    private static void put(Map<String, Object> data, String key, String value) {
        if (value != null && !value.isBlank()) data.put(key, EvidenceIntake.clip(value.strip(), MAX_NAME));
    }
}
