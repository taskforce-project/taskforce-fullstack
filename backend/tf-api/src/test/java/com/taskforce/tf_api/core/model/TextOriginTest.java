package com.taskforce.tf_api.core.model;

import java.util.Arrays;
import java.util.List;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static com.taskforce.tf_api.core.model.TextOrigin.PEOPLE;
import static com.taskforce.tf_api.core.model.TextOrigin.TEXT;
import static com.taskforce.tf_api.core.model.TextOrigin.TITLES;
import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("TextOrigin : d'où vient un texte qu'un agent lit (V142)")
class TextOriginTest {

    @Test
    @DisplayName("le pire de deux, et de tous : TEXT, puis TITLES, puis PEOPLE")
    void the_worst_wins() {
        assertThat(PEOPLE.worst(TITLES)).isEqualTo(TITLES);
        assertThat(TITLES.worst(PEOPLE)).isEqualTo(TITLES);
        assertThat(TITLES.worst(TEXT)).isEqualTo(TEXT);
        assertThat(TEXT.worst(TITLES)).isEqualTo(TEXT);
        assertThat(TEXT.worst((TextOrigin) null)).isEqualTo(TEXT);
        assertThat(PEOPLE.worst(PEOPLE)).isEqualTo(PEOPLE);
        assertThat(TextOrigin.worst(List.of())).isEqualTo(PEOPLE);
        assertThat(TextOrigin.worst(Arrays.asList(PEOPLE, null, TITLES, PEOPLE))).isEqualTo(TITLES);
        assertThat(TextOrigin.worst(List.of(TITLES, TEXT, PEOPLE))).isEqualTo(TEXT);
    }

    @Test
    @DisplayName("un titre seul d'un texte marqué donne l'état léger, jamais le texte entier")
    void a_title_alone_gives_the_light_state() {
        assertThat(TEXT.titleOnly()).isEqualTo(TITLES);
        assertThat(TITLES.titleOnly()).isEqualTo(TITLES);
        assertThat(PEOPLE.titleOnly()).isEqualTo(PEOPLE);
        assertThat(PEOPLE.marked()).isFalse();
        assertThat(TITLES.marked()).isTrue();
        assertThat(TEXT.marked()).isTrue();
    }

    @Test
    @DisplayName("le run d'un texte : celui de la mission qui l'écrit seule, aucun dès qu'un autre l'a écrit")
    void the_run_of_a_text() {
        // Un texte sans marque prend la mission qui l'écrit.
        assertThat(TextOrigin.runAfter(PEOPLE, null, 100L)).isEqualTo(100L);
        assertThat(TextOrigin.runAfter(null, null, 100L)).isEqualTo(100L);
        // Un texte qui ne portait que la sienne la garde.
        assertThat(TextOrigin.runAfter(TEXT, 100L, 100L)).isEqualTo(100L);
        // Un texte qu'un autre run, un agent hors d'une mission ou un modèle a marqué n'en a plus.
        assertThat(TextOrigin.runAfter(TEXT, 99L, 100L)).isNull();
        assertThat(TextOrigin.runAfter(TEXT, null, 100L)).isNull();
        assertThat(TextOrigin.runAfter(TITLES, null, 100L)).isNull();
        // Une personne, ou un agent hors d'une mission, n'en laisse aucun.
        assertThat(TextOrigin.runAfter(TEXT, 100L, null)).isNull();
        assertThat(TextOrigin.runAfter(PEOPLE, null, null)).isNull();
    }

    @Test
    @DisplayName("le texte d'une issue : le niveau ne descend jamais, le run ne reste qu'à la mission seule")
    void an_issue_text_never_goes_down() {
        Issue issue = Issue.builder().build();
        assertThat(issue.textOrigin()).isEqualTo(PEOPLE);

        issue.textWritten(TITLES, null);
        assertThat(issue.writtenOrigin()).isEqualTo(TITLES);
        issue.textWritten(PEOPLE, null);
        assertThat(issue.writtenOrigin()).isEqualTo(TITLES);
        issue.textWritten(TEXT, 100L);
        assertThat(issue.writtenOrigin()).isEqualTo(TEXT);
        // Marqué par un modèle avant la mission : le texte n'est pas le sien.
        assertThat(issue.textOriginFor(100L)).isEqualTo(TEXT);
        issue.textWritten(TITLES, null);
        assertThat(issue.writtenOrigin()).isEqualTo(TEXT);

        Issue mine = Issue.builder().build();
        mine.textWritten(TEXT, 100L);
        assertThat(mine.textOriginFor(100L)).isEqualTo(PEOPLE);
        assertThat(mine.textOriginFor(99L)).isEqualTo(TEXT);
        assertThat(mine.textOriginFor(null)).isEqualTo(TEXT);
        // Un import l'emporte sur le run.
        Issue imported = Issue.builder().importedFrom("linear").build();
        imported.textWritten(TEXT, 100L);
        assertThat(imported.textOriginFor(100L)).isEqualTo(TEXT);
    }

    @Test
    @DisplayName("un commentaire, une ligne de checklist, un projet, une note : le pire reste, la note réécrite prend le sien")
    void the_other_texts() {
        IssueComment comment = IssueComment.builder().build();
        comment.written(TITLES, 100L);
        assertThat(comment.origin()).isEqualTo(TEXT);
        assertThat(comment.originFor(100L)).isEqualTo(TEXT);
        IssueComment own = IssueComment.builder().build();
        own.written(TEXT, 100L);
        assertThat(own.originFor(100L)).isEqualTo(PEOPLE);
        own.written(PEOPLE, null);
        assertThat(own.originFor(100L)).isEqualTo(TEXT);

        IssueChecklistItem item = IssueChecklistItem.builder().build();
        item.written(TITLES, null);
        item.written(PEOPLE, null);
        assertThat(item.getOrigin()).isEqualTo(TITLES);
        IssueChecklistItem line = IssueChecklistItem.builder().build();
        line.written(TEXT, 100L);
        assertThat(line.originFor(100L)).isEqualTo(PEOPLE);
        assertThat(line.originFor(7L)).isEqualTo(TEXT);

        Project project = Project.builder().build();
        project.written(TEXT);
        project.written(PEOPLE);
        assertThat(project.getOrigin()).isEqualTo(TEXT);

        KnowledgeNode note = KnowledgeNode.builder().build();
        assertThat(note.getOrigin()).isEqualTo(PEOPLE);
        note.written(TITLES);
        note.written(PEOPLE);
        assertThat(note.getOrigin()).isEqualTo(TITLES);
        note.rewritten(PEOPLE);
        assertThat(note.getOrigin()).isEqualTo(PEOPLE);
    }
}
