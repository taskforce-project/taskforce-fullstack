package com.taskforce.tf_api.core.service.agent;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.taskforce.tf_api.core.harness.evidence.EvidenceChain;
import com.taskforce.tf_api.core.harness.rules.ArgumentSecrets;
import com.taskforce.tf_api.core.model.CortexRecord;
import com.taskforce.tf_api.core.model.CortexRecordEvent;
import com.taskforce.tf_api.core.repository.CortexRecordEventRepository;
import com.taskforce.tf_api.core.repository.CortexRecordRepository;
import com.taskforce.tf_api.core.service.agent.CortexRecordService.Actor;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.when;

/**
 * Le dossier d'une réponse de Cortex (R35) : chaîné comme celui d'un agent délégué, vérifiable à l'export, borné,
 * et l'accord de la personne ne prolonge qu'une proposition qui l'attend.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("Dossier d'une réponse de Cortex")
class CortexRecordServiceTest {

    @Mock private CortexRecordRepository recordRepository;
    @Mock private CortexRecordEventRepository eventRepository;

    /** Ce que la base garde : les dossiers, et les événements d'un dossier, dans l'ordre. */
    private final Map<UUID, CortexRecord> records = new HashMap<>();
    private final List<CortexRecordEvent> stored = new ArrayList<>();
    private final AgentContext ctx = new AgentContext("acme", 1L, 7L);
    private CortexRecordService service;

    @BeforeEach
    void setUp() {
        service = new CortexRecordService(recordRepository, eventRepository);
        lenient().when(recordRepository.save(any())).thenAnswer(inv -> {
            CortexRecord record = inv.getArgument(0);
            records.put(record.getId(), record);
            return record;
        });
        lenient().when(recordRepository.findByIdForUpdate(any()))
            .thenAnswer(inv -> Optional.ofNullable(records.get(inv.<UUID>getArgument(0))));
        lenient().when(eventRepository.save(any())).thenAnswer(inv -> {
            stored.add(inv.getArgument(0));
            return inv.getArgument(0);
        });
        lenient().when(eventRepository.findTopByRecordIdOrderBySeqDesc(any()))
            .thenAnswer(inv -> stored.isEmpty() ? Optional.empty() : Optional.of(stored.getLast()));
        lenient().when(eventRepository.findByRecordIdOrderBySeqAsc(any())).thenAnswer(inv -> List.copyOf(stored));
    }

    /** Une réponse où Cortex a proposé une note : la demande, la décision des règles, le résultat en attente. */
    private UUID proposedNote() {
        UUID id = service.open(ctx, "Write the release notes", Map.of());
        service.append(id, "action.requested", Actor.CORTEX, Map.of("tool", "create_note", "arguments", "{}"));
        service.append(id, "action.decided", Actor.rule("propose-knowledge"), Map.of("effect", "ask"));
        service.append(id, "action.result", Actor.SERVER, Map.of("tool", "create_note", "status", "pending", "output", "Proposed"));
        return id;
    }

    @Test
    @DisplayName("le dossier s'ouvre sur la question, posée par la personne à l'agent interne")
    void opens_on_the_question() {
        UUID id = service.open(ctx, "Write the release notes", Map.of());

        assertThat(records.get(id).getWorkspaceId()).isEqualTo(1L);
        assertThat(records.get(id).getUserId()).isEqualTo(7L);
        assertThat(stored).singleElement().satisfies(event -> {
            assertThat(event.getType()).isEqualTo("mission.started");
            assertThat(event.getActorKind()).isEqualTo("person");
            assertThat(event.getActorId()).isEqualTo("user-7");
            assertThat(event.getData()).isEqualTo("{\"agent\":\"internal\",\"question\":\"Write the release notes\"}");
        });
    }

    @Test
    @DisplayName("chaque événement porte l'empreinte du précédent, la racine suit le dernier, l'export se vérifie")
    void events_are_chained() {
        UUID id = proposedNote();

        assertThat(stored).extracting(CortexRecordEvent::getSeq).containsExactly(1, 2, 3, 4);
        assertThat(stored.getFirst().getPrev()).isEqualTo(EvidenceChain.ZERO_HASH);
        assertThat(stored.get(3).getPrev()).isEqualTo(stored.get(2).getHash());
        assertThat(records.get(id).getRoot()).isEqualTo(stored.getLast().getHash());
        assertThat(EvidenceChain.firstBrokenLink(service.events(id))).isEqualTo(-1);
    }

    @Test
    @DisplayName("une donnée changée en base se voit à l'export, au bon endroit")
    void a_change_shows() {
        UUID id = proposedNote();
        CortexRecordEvent result = stored.get(3);
        stored.set(3, CortexRecordEvent.builder().recordId(id).seq(4).at(result.getAt()).type(result.getType())
            .actorKind(result.getActorKind()).actorId(result.getActorId())
            .data(result.getData().replace("pending", "success")).prev(result.getPrev()).hash(result.getHash()).build());

        assertThat(EvidenceChain.firstBrokenLink(service.events(id))).isEqualTo(3);
    }

    @Test
    @DisplayName("un dossier plein ne prend plus rien")
    void a_full_record_takes_nothing_more() {
        UUID id = service.open(ctx, "Write the release notes", Map.of());
        stored.add(CortexRecordEvent.builder().recordId(id).seq(CortexRecordService.MAX_EVENTS)
            .hash("sha256:" + "b".repeat(64)).build());

        assertThat(service.append(id, "note", Actor.SERVER, Map.of("text", "one more"))).isEmpty();
        assertThat(stored).hasSize(2);
    }

    @Test
    @DisplayName("l'accord prolonge la proposition qui l'attend, une seule fois, avec les arguments accordés")
    void an_approval_extends_a_waiting_proposal_once() {
        UUID id = proposedNote();

        assertThat(service.approve(id, "create_note", 7L, "{\"title\":\"T\"}")).isTrue();
        assertThat(stored.getLast().getType()).isEqualTo("human.decision");
        assertThat(stored.getLast().getActorId()).isEqualTo("user-7");
        assertThat(stored.getLast().getData())
            .isEqualTo("{\"arguments\":\"{\\\"title\\\":\\\"T\\\"}\",\"decision\":\"approved\",\"tool\":\"create_note\"}");
        assertThat(service.approve(id, "create_note", 7L, "{\"title\":\"T\"}")).isFalse(); // un deuxième clic
    }

    /** Un faux jeton, écrit en morceaux : sa forme se reconnaît, et il n'ouvre rien. */
    private static final String TOKEN = "gh" + "p_" + "a".repeat(36);

    @Test
    @DisplayName("les arguments d'un geste qui porte un secret : le dossier garde la marque, dans l'accord comme dans une réponse")
    void the_arguments_of_a_secret_are_withheld() {
        UUID id = proposedNote();
        String ref = asked(id);

        service.approve(id, "create_note", 7L, "{\"title\":\"Deploy\",\"content\":\"" + TOKEN + "\"}");
        assertThat(stored.getLast().getData()).isEqualTo("{\"arguments\":\"" + ArgumentSecrets.WITHHELD
            + "\",\"decision\":\"approved\",\"tool\":\"create_note\"}");
        service.answer(id, "create_project", ref, 7L, Map.of("name", TOKEN, "repository", "new-private"));
        assertThat(stored.getLast().getData())
            .contains("\"answers\":{\"name\":\"" + ArgumentSecrets.WITHHELD + "\",\"repository\":\"new-private\"}");
        assertThat(stored).extracting(CortexRecordEvent::getData).noneMatch(data -> data.contains(TOKEN));
    }

    @Test
    @DisplayName("les faits d'un geste qui porte un secret : la marque pour chaque argument, rien d'un nom qui en est un, le reste tel quel")
    void the_argument_facts_of_a_secret_are_withheld() {
        Map<String, String> facts = new LinkedHashMap<>();
        facts.put("action", "mcp.write");
        facts.put("tool", "linear__save_issue");
        facts.put("arg.title", "Deploy");
        assertThat(CortexRecordService.keptFacts(facts)).isSameAs(facts); // sans secret, tels quels

        facts.put("secret", "true");
        facts.put("arg.note", TOKEN);
        facts.put("arg." + TOKEN, "on");
        assertThat(CortexRecordService.keptFacts(facts)).containsExactlyInAnyOrderEntriesOf(Map.of(
            "action", "mcp.write", "tool", "linear__save_issue", "secret", "true",
            "arg.title", ArgumentSecrets.WITHHELD, "arg.note", ArgumentSecrets.WITHHELD));
    }

    @ParameterizedTest(name = "résultat {1} de {0}, accord de create_note : {2}")
    @CsvSource({
        "create_note,    pending, true",  // proposée, elle attend
        "create_note,    success, false", // lancée sans accord : rien n'attend
        "create_note,    error,   false",
        "create_project, pending, false", // une autre action attend, pas celle-ci
    })
    void only_a_waiting_proposal_can_be_approved(String tool, String status, boolean approvable) {
        UUID id = service.open(ctx, "Write the release notes", Map.of());
        service.append(id, "action.result", Actor.SERVER, Map.of("tool", tool, "status", status, "output", "..."));

        assertThat(service.approve(id, "create_note", 7L, "{}")).isEqualTo(approvable);
    }

    /** Une réponse où TaskForce a demandé le nom d'un projet et où vit son code (R115) : rend l'empreinte de la carte. */
    private String asked(UUID id) {
        Map<String, Object> card = new LinkedHashMap<>();
        card.put("tool", "create_project");
        card.put("status", "question");
        card.put("output", "Nothing was done: TaskForce asks the person first. What should the project be called?");
        card.put("arguments", "{\"stack\":\"Next.js\"}");
        card.put("questions", List.of(
            Map.of("field", "name", "header", "Name", "text", "What should the project be called?", "choices", List.of()),
            Map.of("field", "repository", "header", "Repository", "text", "Where does its code live?", "choices", List.of())));
        card.put("screen", Map.of("projectId", 12));
        return service.append(id, "action.result", Actor.SERVER, card).orElseThrow();
    }

    @Test
    @DisplayName("R115 : les réponses à une carte de TaskForce entrent au dossier une fois, ensemble, et rendent ce que le geste reprend")
    void a_card_is_answered_once() {
        UUID id = service.open(ctx, "crée un projet Next.js", Map.of());
        String ref = asked(id);
        Map<String, String> answers = new LinkedHashMap<>();
        answers.put("name", "Atlas");
        answers.put("repository", "new-private");

        assertThat(service.question(id, "create_project", ref)).isPresent(); // une lecture : rien n'entre au dossier
        int before = stored.size();
        Optional<com.fasterxml.jackson.databind.JsonNode> answered = service.answer(id, "create_project", ref, 7L, answers);

        assertThat(answered).isPresent();
        assertThat(answered.get().path("questions").get(1).path("field").asText()).isEqualTo("repository");
        assertThat(answered.get().path("screen").path("projectId").asLong()).isEqualTo(12L);
        assertThat(stored).hasSize(before + 1);
        assertThat(stored.getLast().getType()).isEqualTo("human.decision");
        assertThat(stored.getLast().getActorId()).isEqualTo("user-7");
        assertThat(stored.getLast().getData()).contains("\"decision\":\"answered\"",
            "\"answers\":{\"name\":\"Atlas\",\"repository\":\"new-private\"}");
        // Un deuxième envoi ne répond plus : la carte a ses réponses.
        assertThat(service.answer(id, "create_project", ref, 7L, Map.of("name", "Orion"))).isEmpty();
        assertThat(service.question(id, "create_project", ref)).isEmpty();
    }

    @ParameterizedTest(name = "réponse à {0} avec {1} : rien")
    @CsvSource(nullValues = "-", value = {
        "update_issue, real",    // la carte d'un autre geste
        "create_project, other", // une empreinte qui n'est pas celle d'une carte
        "create_project, -",
    })
    void only_an_open_card_takes_answers(String tool, String ref) {
        UUID id = service.open(ctx, "crée un projet Next.js", Map.of());
        String real = asked(id);

        assertThat(service.question(id, tool, "real".equals(ref) ? real : ref)).isEmpty();
        assertThat(service.answer(id, tool, "real".equals(ref) ? real : ref, 7L, Map.of("name", "Atlas"))).isEmpty();
    }

    @Test
    @DisplayName("un dossier introuvable ne prend aucun accord")
    void approval_on_a_missing_record() {
        UUID missing = UUID.randomUUID();

        assertThatThrownBy(() -> service.approve(missing, "create_note", 7L, "{}"))
            .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("le dossier n'appartient qu'à la personne qui a posé la question, dans son espace")
    void owns_only_its_own_record() {
        UUID id = UUID.randomUUID();
        when(recordRepository.findByIdAndWorkspaceIdAndUserId(id, 1L, 7L)).thenReturn(Optional.of(new CortexRecord()));
        when(recordRepository.findByIdAndWorkspaceIdAndUserId(id, 1L, 8L)).thenReturn(Optional.empty());

        assertThat(service.owns(id, ctx)).isTrue();
        assertThat(service.owns(id, new AgentContext("acme", 1L, 8L))).isFalse();
    }

    @ParameterizedTest(name = "{0} caractères gardés sur {1}")
    @CsvSource({"0, 0", "2000, 2000", "2003, 2001"})
    void a_long_text_is_cut(int kept, int length) {
        assertThat(CortexRecordService.shorten("x".repeat(length))).hasSize(kept);
    }

    @Test
    @DisplayName("un texte absent est gardé vide")
    void a_missing_text_is_empty() {
        assertThat(CortexRecordService.shorten(null)).isEmpty();
    }

    @Test
    @DisplayName("le dossier s'ouvre aussi sur ce qui a répondu ; une valeur absente n'y entre pas, la question reste")
    void opens_with_what_answered() {
        Map<String, Object> origin = new LinkedHashMap<>();
        origin.put("model", "qwen3:8b");
        origin.put("tier", "fast");
        origin.put("notes", List.of(Map.of("id", 12, "title", "Release plan")));
        origin.put("absent", null);
        origin.put("question", "not this one");

        service.open(ctx, "Write the release notes", origin);

        assertThat(stored.getFirst().getData()).isEqualTo("{\"agent\":\"internal\",\"model\":\"qwen3:8b\","
            + "\"notes\":[{\"id\":12,\"title\":\"Release plan\"}],\"question\":\"Write the release notes\",\"tier\":\"fast\"}");
    }

    @Test
    @DisplayName("R123 : le modèle qui a répondu se relit à l'ouverture du dossier ; rien quand elle ne le dit pas")
    void the_model_of_the_record_is_read_back() {
        UUID answered = service.open(ctx, "Summarize OPS-35", Map.of("model", " qwen3:8b ", "tier", "fast"));
        service.append(answered, "action.result", Actor.SERVER, Map.of("tool", "add_comment", "status", "pending"));

        assertThat(service.model(answered)).contains("qwen3:8b");

        stored.clear();
        UUID silent = service.open(ctx, "Write the release notes", Map.of());
        assertThat(service.model(silent)).isEmpty();
        assertThat(service.model(null)).isEmpty();
    }

    // -------------------------------------------------------------------------
    // « Undo » (R77, séance n°13)
    // -------------------------------------------------------------------------

    private UUID createdProject() {
        UUID id = service.open(ctx, "Create a project Pricing", Map.of());
        service.append(id, "action.result", Actor.SERVER,
            Map.of("tool", "create_project", "status", "success", "output", "Project created in TaskForce: PRICING \"Pricing\" (id 27)."));
        return id;
    }

    @Test
    @DisplayName("undo défait la dernière création réussie, une seule fois, et le garde au dossier")
    void undo_runs_once_and_is_kept() {
        UUID id = createdProject();

        assertThat(service.undo(id, "create_project", 7L, null, created -> "Removed from: " + created.path("output").asText()))
            .contains("Removed from: Project created in TaskForce: PRICING \"Pricing\" (id 27).");
        assertThat(service.undo(id, "create_project", 7L, null, created -> "again")).isEmpty(); // un deuxième clic
        assertThat(stored).extracting(CortexRecordEvent::getType).endsWith("human.decision", "action.result");
        assertThat(stored.getLast().getData()).contains("\"status\":\"undone\"");
    }

    @Test
    @DisplayName("undo sans création réussie de cet outil : rien à défaire")
    void nothing_to_undo() {
        UUID id = proposedNote();

        assertThat(service.undo(id, "create_note", 7L, null, created -> "never")).isEmpty();
        assertThat(service.undo(id, "create_project", 7L, null, created -> "never")).isEmpty();
    }

    @Test
    @DisplayName("un undo refusé par l'outil ne laisse rien au dossier, et redit pourquoi")
    void a_refused_undo_keeps_nothing() {
        UUID id = createdProject();
        int before = stored.size();

        assertThatThrownBy(() -> service.undo(id, "create_project", 7L, null, created -> {
            throw new BusinessException("PRICING has issues now");
        })).isInstanceOf(BusinessException.class).hasMessage("PRICING has issues now");
        assertThat(stored).hasSize(before);
    }

    @Test
    @DisplayName("une décision « undo » ne compte pas comme un accord")
    void an_undo_is_not_an_approval() {
        UUID id = proposedNote();
        service.append(id, "human.decision", Actor.person(7L), Map.of("tool", "create_note", "decision", "undo"));

        assertThat(service.approve(id, "create_note", 7L, "{}")).isTrue();
    }

    @Test
    @DisplayName("deux gestes d'une même réponse se défont chacun depuis sa carte, par l'empreinte de son résultat")
    void undo_names_the_result_it_undoes() {
        UUID id = service.open(ctx, "Move TF-1 and TF-2 to Done", Map.of());
        String first = service.append(id, "action.result", Actor.SERVER, Map.of("tool", "update_issue", "status", "success",
            "output", "Updated TF-1", "undo", Map.of("issueId", 1))).orElseThrow();
        String second = service.append(id, "action.result", Actor.SERVER, Map.of("tool", "update_issue", "status", "success",
            "output", "Updated TF-2", "undo", Map.of("issueId", 2))).orElseThrow();

        // La carte de TF-1 défait TF-1, même si TF-2 est venu après, et ce qui a été gardé pour le défaire arrive à l'outil.
        assertThat(service.undo(id, "update_issue", 7L, first, kept -> "back " + kept.path("undo").path("issueId").asInt()))
            .contains("back 1");
        assertThat(service.undo(id, "update_issue", 7L, first, kept -> "again")).isEmpty(); // un deuxième clic
        // Sans empreinte : le dernier qui ne l'est pas encore.
        assertThat(service.undo(id, "update_issue", 7L, null, kept -> "back " + kept.path("undo").path("issueId").asInt()))
            .contains("back 2");
        assertThat(service.undo(id, "update_issue", 7L, second, kept -> "again")).isEmpty();
        assertThat(stored.getLast().getData()).contains("\"ref\":\"" + second + "\"", "\"status\":\"undone\"");
    }

    @Test
    @DisplayName("une correction de TaskForce entre au dossier de la réponse : un incident de confiance, signé du serveur (E17)")
    void a_correction_is_a_trust_incident_in_the_record() {
        UUID id = proposedNote();

        UUID kept = service.incident(ctx, id, "What changed in this project this week?", Map.of(),
            Map.of("incident", "trust", "experiment", "E17", "said", List.of("La carte TESTTA-2 a été supprimée.")));

        assertThat(kept).isEqualTo(id);
        assertThat(stored.getLast()).satisfies(event -> {
            assertThat(event.getType()).isEqualTo("note");
            assertThat(event.getActorKind()).isEqualTo("server");
            assertThat(event.getActorId()).isEqualTo("taskforce");
            assertThat(event.getData()).contains("\"experiment\":\"E17\"").contains("La carte TESTTA-2 a été supprimée.");
        });
        assertThat(EvidenceChain.firstBrokenLink(service.events(id))).isEqualTo(-1);
    }

    @Test
    @DisplayName("une réponse sans outil n'avait pas de dossier : il s'ouvre pour l'incident, sur la question")
    void an_incident_without_a_record_opens_one() {
        UUID id = service.incident(ctx, null, "suprime testta 2", Map.of("model", "qwen3:8b"),
            Map.of("incident", "trust", "experiment", "E17"));

        assertThat(records).containsKey(id);
        assertThat(stored).extracting(CortexRecordEvent::getType).containsExactly("mission.started", "note");
        assertThat(stored.getFirst().getData()).contains("\"question\":\"suprime testta 2\"").contains("qwen3:8b");
    }

    @Test
    @DisplayName("l'incident de chaque dossier se relit d'un coup, pour l'histoire de la banque ; un autre ne compte pas")
    void incidents_are_read_from_the_server_notes() {
        UUID corrected = service.incident(ctx, null, "suprime testta 2", Map.of(),
            Map.of("incident", "trust", "said", List.of("I deleted TESTTA-2."), "shown", "Nothing was deleted."));
        UUID other = UUID.randomUUID();
        when(eventRepository.findByRecordIdInAndTypeAndActorKindOrderBySeqAsc(List.of(corrected, other), "note", "server"))
            .thenReturn(List.of(
                stored.getLast(),
                CortexRecordEvent.builder().recordId(other).seq(2).type("note").actorKind("server")
                    .data("{\"about\":\"something else\"}").build()));

        Map<UUID, com.fasterxml.jackson.databind.JsonNode> found = service.incidents(List.of(corrected, other));

        assertThat(found).containsOnlyKeys(corrected);
        assertThat(found.get(corrected).path("shown").asText()).isEqualTo("Nothing was deleted.");
        assertThat(found.get(corrected).path("said").get(0).asText()).isEqualTo("I deleted TESTTA-2.");
        assertThat(service.incidents(List.of())).isEmpty();
    }

    @Test
    @DisplayName("R204 : les gestes d'une réponse, dans l'ordre, la réponse donnée sur sa carte après elle comprise")
    void the_acts_of_an_answer_include_what_came_after_it() {
        // L'échange 1 de s17 : TaskForce demande le nom du projet, la personne répond sur la carte, le projet se crée.
        UUID id = service.open(ctx, "Tu peux me creer un nouveau projet dans Linear la ou pas ?", Map.of());
        service.append(id, "action.requested", Actor.CORTEX, Map.of("tool", "create_project", "arguments", "{}"));
        service.append(id, "action.decided", Actor.rule("create-project"), Map.of("effect", "allow"));
        String card = service.append(id, "action.result", Actor.SERVER, Map.of("tool", "create_project", "status", "question",
            "output", "Nothing was done: TaskForce asks the person first.", "arguments", "{}")).orElseThrow();
        service.answer(id, "create_project", card, 7L, Map.of("name", "Test Taskforce"));
        service.append(id, "action.requested", Actor.CORTEX, Map.of("tool", "create_project",
            "arguments", "{\"name\":\"Test Taskforce\"}"));
        service.append(id, "action.decided", Actor.rule("create-project"), Map.of("effect", "allow"));
        String done = service.append(id, "action.result", Actor.SERVER, Map.of("tool", "create_project", "status", "success",
            "output", "Project created in TaskForce: TESTTASKFO \"Test Taskforce\" (id 12).")).orElseThrow();
        when(eventRepository.findByRecordIdInOrderByRecordIdAscSeqAsc(List.of(id))).thenReturn(List.copyOf(stored));

        Map<UUID, List<CortexRecordService.Act>> acts = service.acts(List.of(id));

        assertThat(acts.get(id)).containsExactly(
            new CortexRecordService.Act("create_project", "{}", "question", "Nothing was done: TaskForce asks the person first.",
                card, null),
            new CortexRecordService.Act("create_project", "{\"name\":\"Test Taskforce\"}", "success",
                "Project created in TaskForce: TESTTASKFO \"Test Taskforce\" (id 12).", done, null));
        assertThat(service.acts(List.of())).isEmpty();
    }
}
