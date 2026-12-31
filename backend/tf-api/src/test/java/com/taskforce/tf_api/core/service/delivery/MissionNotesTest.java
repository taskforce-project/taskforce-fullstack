package com.taskforce.tf_api.core.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.dto.request.MissionNoteRequest;
import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.harness.rules.RulesEngine;
import com.taskforce.tf_api.core.model.MissionDossier;
import com.taskforce.tf_api.core.model.MissionDossierSeal;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ForbiddenException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

/** Les notes et les épingles d'une personne sur le dossier d'une mission finie, contre le vrai service et son sceau. */
@DisplayName("Notes et épingles sur le dossier d'une mission")
class MissionNotesTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    /** Ada a délégué la mission, Grace est une autre personne qui peut la lire. */
    private static final long ADA = 7L;
    private static final long GRACE = 8L;

    private final EvidenceExampleContractTest.Scripted scripted = new EvidenceExampleContractTest.Scripted().prepare();
    private final MissionDossierAccess access = mock(MissionDossierAccess.class);
    private final MissionNotes notes = new MissionNotes(access, scripted.service, scripted.users);

    @BeforeEach
    void a_finished_mission_with_one_sub_agent() {
        lenient().when(access.readable(anyString(), anyLong(), anyLong())).thenAnswer(inv -> scripted.rows.get(42L));
        MissionEvidenceService service = scripted.service;
        service.open(scripted.run, scripted.rules, "tf-runner-ada", Map.of(), List.of());
        service.runnerEvent(scripted.run, new RunnerEventsRequest.Event("agent-started", null, "", null, null, 1, null, null, null,
            "Read the tests", null, null, null, new RunnerEventsRequest.Work(1, 1, null,
                new RunnerEventsRequest.Launch(null, "Read the tests", "Explore", null, false), null)));
        List<Map<String, String>> facts = List.of(Map.of("tool", "Write", "action", "file.write", "path", "README.md", "actor", "agent"));
        RulesEngine.Decision decision = RulesEngine.decideAll(scripted.rules, facts);
        service.runnerEvent(scripted.run, new RunnerEventsRequest.Event("decision", "Write", "README.md", decision.effect(),
            decision.rule().id(), 2, facts, null, null, null, null, null, null, new RunnerEventsRequest.Work(2, 1, null, null, null)));
        service.end(scripted.run, new DeliveryPoll(DeliveryRunStatus.DONE, "Done.", null, null));
    }

    private int last() {
        return scripted.stored.getLast().getSeq();
    }

    private JsonNode data(int seq) {
        try {
            return JSON.readTree(scripted.service.dossierJson(42L).orElseThrow()).get("events").get(seq - 1).get("data");
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    private int note(long person, Integer event, Integer agent, String text) {
        return notes.add("acme", 42L, person, new MissionNoteRequest("remark", event, agent, text));
    }

    private int pin(long person, Integer event, Integer agent) {
        return notes.add("acme", 42L, person, new MissionNoteRequest("pin", event, agent, null));
    }

    @Test
    @DisplayName("une note s'ajoute à la fin, sous un nouveau sceau, et rien d'écrit avant ne change")
    void a_note_never_touches_what_is_written() throws Exception {
        List<String> before = scripted.stored.stream().map(e -> e.getHash()).toList();
        MissionDossierSeal sealed = scripted.seals.getLast();

        int seq = note(GRACE, 2, null, "  Why this one?  ");

        assertThat(scripted.stored.stream().limit(before.size()).map(e -> e.getHash())).containsExactlyElementsOf(before);
        assertThat(seq).isEqualTo(last());
        assertThat(data(seq).get("kind").asText()).isEqualTo("remark");
        assertThat(data(seq).get("on").get("event").asInt()).isEqualTo(2);
        // Le texte est à côté de la chaîne : la chaîne n'en porte que l'empreinte.
        assertThat(data(seq).get("text").get("chars").asInt()).isEqualTo("Why this one?".length());
        assertThat(scripted.stored.getLast().getData()).doesNotContain("Why this one?");
        assertThat(scripted.seals).contains(sealed);
        assertThat(scripted.seals.getLast().getSeq()).isEqualTo(seq);
        EvidenceExampleContractTest.holds(JSON.readTree(scripted.service.dossierJson(42L).orElseThrow()));
    }

    @Test
    @DisplayName("une épingle vise un sous-agent ; la reposer ne l'ajoute pas deux fois, sauf une fois retirée")
    void a_pin_is_put_once() {
        int first = pin(GRACE, null, 1);
        assertThat(data(first).get("on").get("agent").asInt()).isEqualTo(1);
        assertThat(data(first).has("text")).isFalse();

        assertThat(pin(ADA, null, 1)).isEqualTo(first);
        assertThat(last()).isEqualTo(first);
        assertThat(pin(GRACE, 1, null)).isGreaterThan(first);

        notes.withdraw("acme", 42L, first, GRACE);
        assertThat(pin(ADA, null, 1)).isGreaterThan(first);
    }

    @ParameterizedTest(name = "{0} sur l''événement {1}, le sous-agent {2}, texte {3} : {4}")
    @CsvSource(nullValues = "-", value = {
        "pin, 1, -, a text, A pin has no text",
        "remark, 1, -, -, Write something",
        "remark, 1, -, '   ', Write something",
        "remark, -, -, a text, Choose one event or one sub-agent",
        "remark, 1, 1, a text, Choose one event or one sub-agent",
    })
    void a_note_that_says_nothing_clear_is_refused(String kind, Integer event, Integer agent, String text, String said) {
        int before = last();
        assertThatThrownBy(() -> notes.add("acme", 42L, GRACE, new MissionNoteRequest(kind, event, agent, text)))
            .isInstanceOf(BusinessException.class).hasMessageContaining(said);
        assertThat(last()).isEqualTo(before);
    }

    @ParameterizedTest(name = "événement {0}, sous-agent {1} : absent du dossier")
    @CsvSource(nullValues = "-", value = { "900, -", "-, 2" })
    void a_note_on_something_absent_is_refused(Integer event, Integer agent) {
        int before = last();
        assertThatThrownBy(() -> note(GRACE, event, agent, "What is this?")).isInstanceOf(ResourceNotFoundException.class);
        assertThat(last()).isEqualTo(before);
    }

    @Test
    @DisplayName("qui ne lit pas le dossier ne note pas, et ne retire pas")
    void who_cannot_read_cannot_note() {
        int seq = note(GRACE, 1, null, "Mine");
        when(access.readable("acme", 42L, 9L)).thenThrow(new ResourceNotFoundException("This run has no evidence file"));
        assertThatThrownBy(() -> pin(9L, 1, null)).isInstanceOf(ResourceNotFoundException.class);
        assertThatThrownBy(() -> notes.withdraw("acme", 42L, seq, 9L)).isInstanceOf(ResourceNotFoundException.class);
        assertThat(last()).isEqualTo(seq);
    }

    @Test
    @DisplayName("son auteur retire sa note, qui reste au dossier avec son texte ; une seule fois")
    void the_author_withdraws() {
        int seq = note(GRACE, 1, null, "Wrong place");

        int gone = notes.withdraw("acme", 42L, seq, GRACE);

        assertThat(data(gone).get("kind").asText()).isEqualTo("withdrawn");
        assertThat(data(gone).get("of").asInt()).isEqualTo(seq);
        assertThat(data(seq).get("text").get("chars").asInt()).isEqualTo("Wrong place".length());
        assertThatThrownBy(() -> notes.withdraw("acme", 42L, seq, GRACE)).isInstanceOf(BusinessException.class).hasMessageContaining("already withdrawn");
    }

    @Test
    @DisplayName("une autre personne ne retire pas la note, un responsable de l'espace oui")
    void only_the_author_or_a_manager_withdraws() {
        int seq = note(GRACE, 1, null, "Look here");
        assertThatThrownBy(() -> notes.withdraw("acme", 42L, seq, ADA)).isInstanceOf(ForbiddenException.class);

        when(access.manages(any(MissionDossier.class), eq(ADA))).thenReturn(true);
        int gone = notes.withdraw("acme", 42L, seq, ADA);

        // Le dossier dit qui a retiré : ce n'est pas l'auteur de la note.
        assertThat(scripted.stored.get(gone - 1).getActorId()).isNotEqualTo(scripted.stored.get(seq - 1).getActorId());
    }

    @Test
    @DisplayName("seule une note ou une épingle se retire : ni un événement de la mission, ni un retrait, ni la note d'une machine")
    void only_a_note_or_a_pin_is_withdrawn() {
        int seq = pin(GRACE, 1, null);
        int gone = notes.withdraw("acme", 42L, seq, GRACE);
        int machine = scripted.stored.stream().filter(e -> "note".equals(e.getType()) && !"person".equals(e.getActorKind())).findFirst()
            .orElseThrow().getSeq();
        for (int other : new int[] { 1, gone, machine, 900 }) {
            assertThatThrownBy(() -> notes.withdraw("acme", 42L, other, GRACE)).isInstanceOf(ResourceNotFoundException.class);
        }
    }

    @Test
    @DisplayName("deux notes au même texte s'effacent l'une sans l'autre")
    void the_same_words_twice_are_two_texts() {
        int one = note(GRACE, 1, null, "Same words");
        int two = note(ADA, 2, null, "Same words");
        assertThat(data(one).get("text").get("sha256").asText()).isNotEqualTo(data(two).get("text").get("sha256").asText());
    }

    @Test
    @DisplayName("l'auteur d'une note efface son propre texte, pas celui d'un autre ; le geste reste au dossier")
    void the_author_can_erase_their_own_words() throws Exception {
        MissionEvidenceService service = scripted.service;
        String mine = data(note(GRACE, 1, null, "A name that should not be here")).get("text").get("sha256").asText();
        String theirs = data(note(ADA, 1, null, "Their words")).get("text").get("sha256").asText();
        int launch = scripted.stored.stream().filter(e -> "agent.started".equals(e.getType())).findFirst().orElseThrow().getSeq();
        String brief = data(launch).path("brief").path("sha256").asText();
        assertThat(brief).startsWith("sha256:");

        assertThat(service.wroteNote(42L, mine, scripted.grace)).isTrue();
        assertThat(service.wroteNote(42L, mine, scripted.ada)).isFalse();
        assertThat(service.wroteNote(42L, theirs, scripted.grace)).isFalse();
        // Seule une note a un auteur ici : les textes de la mission restent à qui en répond.
        assertThat(service.wroteNote(42L, brief, scripted.ada)).isFalse();
        assertThat(service.wroteNote(42L, "sha256:" + "0".repeat(64), scripted.grace)).isFalse();

        service.eraseText(42L, mine, scripted.grace);

        JsonNode file = JSON.readTree(service.dossierJson(42L).orElseThrow());
        assertThat(file.toString()).doesNotContain("A name that should not be here").contains("Their words");
        assertThat(data(last()).get("kind").asText()).isEqualTo("erased");
        assertThat(data(last()).get("what").asText()).isEqualTo("remark");
        EvidenceExampleContractTest.holds(file);
    }

    @Test
    @DisplayName("une personne ajoute 50 notes et épingles au plus, retirées comprises ; les autres peuvent encore noter")
    void one_person_never_fills_the_record_alone() {
        for (int i = 0; i < MissionNotes.MAX_EACH - 1; i++) note(GRACE, 1, null, "Note " + i);
        int pinned = pin(GRACE, 1, null);
        notes.withdraw("acme", 42L, pinned, GRACE);

        assertThatThrownBy(() -> note(GRACE, 1, null, "One more")).isInstanceOf(BusinessException.class).hasMessage(MissionNotes.YOURS_FULL);
        assertThatThrownBy(() -> pin(GRACE, 1, null)).isInstanceOf(BusinessException.class).hasMessage(MissionNotes.YOURS_FULL);
        assertThat(note(ADA, 1, null, "There is room for me")).isEqualTo(last());
    }

    @Test
    @DisplayName("un dossier garde 200 notes et épingles, retirées comprises, puis le dit")
    void a_record_takes_two_hundred() {
        for (long person : new long[] { GRACE, 9L, 10L, 11L }) {
            lenient().when(scripted.users.findById(person)).thenReturn(Optional.of(User.builder().id(person).displayName("P" + person).build()));
            for (int i = 0; i < MissionNotes.MAX_EACH; i++) note(person, 1, null, "Note " + i);
        }
        assertThatThrownBy(() -> note(ADA, 1, null, "One more")).isInstanceOf(BusinessException.class).hasMessage(MissionNotes.FULL);
        int first = scripted.stored.stream().filter(e -> "person".equals(e.getActorKind()) && e.getData().contains("\"remark\"")).findFirst()
            .orElseThrow().getSeq();
        // Une note se retire toujours, même quand le dossier n'en prend plus ; sa place reste prise.
        notes.withdraw("acme", 42L, first, GRACE);
        assertThatThrownBy(() -> pin(ADA, 1, null)).isInstanceOf(BusinessException.class);
    }
}
