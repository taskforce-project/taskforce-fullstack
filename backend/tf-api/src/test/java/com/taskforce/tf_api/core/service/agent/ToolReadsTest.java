package com.taskforce.tf_api.core.service.agent;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.taskforce.tf_api.core.model.TextOrigin;

@DisplayName("Ce qu'un outil de lecture de Cortex rend, à son niveau (V142)")
class ToolReadsTest {

    @Test
    @DisplayName("le pire niveau reste ; seul un texte entier du dehors nomme son origine ; un niveau inconnu en est un")
    void the_worst_level_stays() {
        List<ToolReads.Seen> seen = new ArrayList<>();
        String out = ToolReads.during(() -> {
            ToolReads.saw(CortexGate.NOTE_FROM_OUTSIDE, TextOrigin.TITLES);
            ToolReads.saw(CortexGate.NOTE_FROM_OUTSIDE, TextOrigin.PEOPLE);
            return "read";
        }, seen::add);
        assertThat(out).isEqualTo("read");
        assertThat(seen).containsExactly(new ToolReads.Seen(TextOrigin.TITLES, java.util.Set.of()));

        seen.clear();
        ToolReads.during(() -> {
            ToolReads.saw(CortexGate.PROJECT_BY_AGENT, null);
            return null;
        }, seen::add);
        assertThat(seen.getFirst().level()).isEqualTo(TextOrigin.TEXT);
        assertThat(seen.getFirst().whence()).containsExactly(CortexGate.PROJECT_BY_AGENT);
    }

    @Test
    @DisplayName("hors d'un appel du noyau, rien n'est gardé ; un appel dans un autre rend à chacun le sien ; un échec rend ce qu'il a lu")
    void each_call_gets_its_own() {
        ToolReads.saw(CortexGate.NOTE_FROM_OUTSIDE, TextOrigin.TEXT);
        List<ToolReads.Seen> outer = new ArrayList<>();
        List<ToolReads.Seen> inner = new ArrayList<>();
        ToolReads.during(() -> {
            ToolReads.during(() -> {
                ToolReads.saw(CortexGate.NOTE_FROM_OUTSIDE, TextOrigin.TEXT);
                return null;
            }, inner::add);
            ToolReads.saw(CortexGate.PROJECT_BY_AGENT, TextOrigin.TITLES);
            return null;
        }, outer::add);
        assertThat(inner).containsExactly(new ToolReads.Seen(TextOrigin.TEXT, java.util.Set.of(CortexGate.NOTE_FROM_OUTSIDE)));
        assertThat(outer).containsExactly(new ToolReads.Seen(TextOrigin.TITLES, java.util.Set.of()));

        List<ToolReads.Seen> failed = new ArrayList<>();
        assertThatThrownBy(() -> ToolReads.during(() -> {
            ToolReads.saw(CortexGate.NOTE_FROM_OUTSIDE, TextOrigin.TEXT);
            throw new IllegalStateException("down");
        }, failed::add)).isInstanceOf(IllegalStateException.class);
        assertThat(failed.getFirst().level()).isEqualTo(TextOrigin.TEXT);
    }
}
