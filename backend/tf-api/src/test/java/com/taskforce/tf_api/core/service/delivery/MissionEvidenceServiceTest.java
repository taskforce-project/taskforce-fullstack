package com.taskforce.tf_api.core.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.dto.request.RunnerResultRequest;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.harness.evidence.CanonicalJson;
import com.taskforce.tf_api.core.harness.evidence.EvidenceChain;
import com.taskforce.tf_api.core.harness.evidence.EvidenceSeal;
import com.taskforce.tf_api.core.harness.evidence.EvidenceSigner;
import com.taskforce.tf_api.core.harness.rules.RulesBundle;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.DeliveryRunEvidence;
import com.taskforce.tf_api.core.model.HarnessRuleSet;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.IssueChecklistItem;
import com.taskforce.tf_api.core.model.MissionDossier;
import com.taskforce.tf_api.core.model.MissionDossierSeal;
import com.taskforce.tf_api.core.model.MissionDossierText;
import com.taskforce.tf_api.core.model.MissionPerson;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.DeliveryRunEvidenceRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.HarnessRuleSetRepository;
import com.taskforce.tf_api.core.repository.IssueChecklistItemRepository;
import com.taskforce.tf_api.core.repository.MissionDossierRepository;
import com.taskforce.tf_api.core.repository.MissionDossierSealRepository;
import com.taskforce.tf_api.core.repository.MissionDossierTextRepository;
import com.taskforce.tf_api.core.repository.MissionPersonRepository;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.shared.exception.BusinessException;

/**
 * Dossier de preuve d'une mission (spécification de la v2, §9 ; TF-J2-7) : chaîné à l'ajout, vérifiable par recalcul à
 * l'export, jamais tronqué en silence, scellé à la fin ; la demande telle qu'elle part, le modèle lancé, les trous
 * marqués, les textes sensibles à côté de la chaîne, l'en-tête tiré de la chaîne, et un export qui se passe de la mission.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("Dossier de preuve d'une mission")
class MissionEvidenceServiceTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String DIGEST = "sha256:" + "a".repeat(64);

    @Mock private DeliveryRunEvidenceRepository repository;
    @Mock private DeliveryRunRepository runRepository;
    @Mock private MissionDossierRepository dossiers;
    @Mock private MissionDossierSealRepository sealRepository;
    @Mock private MissionDossierTextRepository textRepository;
    @Mock private HarnessRuleSetRepository ruleSets;
    @Mock private IssueChecklistItemRepository checklist;
    @Mock private MissionPersonRepository people;
    @Mock private ApplicationEventPublisher publisher;
    @Mock private UserRepository users;

    /** Ce que la base garde, dans l'ordre. */
    private final List<DeliveryRunEvidence> stored = new ArrayList<>();
    private final Map<Long, MissionDossier> rows = new HashMap<>();
    private final List<MissionDossierSeal> seals = new ArrayList<>();
    private final List<MissionDossierText> texts = new ArrayList<>();
    private final Map<Long, MissionPerson> persons = new HashMap<>();
    private MissionEvidenceService service;
    private DeliveryRun run;
    private Issue issue;
    private User ada;

    @BeforeEach
    void setUp() {
        // Les identifiants se tirent comme en vrai, chacun dans sa propre transaction (R159 de #555, e-d).
        service = new MissionEvidenceService(repository, runRepository, dossiers, sealRepository, textRepository, ruleSets,
            checklist, people, new EvidenceSigner("", "", ""), publisher, users,
            new com.taskforce.tf_api.core.service.PersonIds(people, users,
                org.mockito.Mockito.mock(org.springframework.transaction.PlatformTransactionManager.class)));
        ada = User.builder().id(7L).email("ada@taskforce.dev").displayName("Ada Lovelace").build();
        User bob = User.builder().id(8L).email("bob@taskforce.dev").build();
        Workspace workspace = Workspace.builder().id(3L).slug("acme").owner(ada).build();
        Project project = Project.builder().id(12L).identifier("WEB").workspace(workspace).build();
        issue = Issue.builder().id(55L).sequenceNumber(12).title("Fix the footer").description("The links point to the old site.")
            .reporter(bob).createdAt(LocalDateTime.of(2026, 11, 20, 9, 30)).project(project).build();
        run = DeliveryRun.builder().id(100L).issue(issue).providerKey("claude-code").model("claude-sonnet-5")
            .status(DeliveryRunStatus.RUNNING).startedBy(ada).claimedBy("tf-runner-ada").rulesVersion(1).rulesDigest(DIGEST)
            .origin("mcp").build();
        run.setCreatedAt(LocalDateTime.of(2026, 11, 22, 8, 0));
        lenient().when(repository.save(any())).thenAnswer(inv -> {
            stored.add(inv.getArgument(0));
            return inv.getArgument(0);
        });
        lenient().when(repository.findTopByRunIdOrderBySeqDesc(100L))
            .thenAnswer(inv -> stored.isEmpty() ? Optional.empty() : Optional.of(stored.getLast()));
        lenient().when(repository.findByRunIdOrderBySeqAsc(100L)).thenAnswer(inv -> List.copyOf(stored));
        lenient().when(runRepository.findByIdForUpdate(100L)).thenAnswer(inv -> Optional.of(run));
        lenient().when(dossiers.existsById(anyLong())).thenAnswer(inv -> rows.containsKey(inv.<Long>getArgument(0)));
        lenient().when(dossiers.findById(anyLong())).thenAnswer(inv -> Optional.ofNullable(rows.get(inv.<Long>getArgument(0))));
        lenient().when(dossiers.findByIdForUpdate(anyLong())).thenAnswer(inv -> Optional.ofNullable(rows.get(inv.<Long>getArgument(0))));
        lenient().when(dossiers.saveAndFlush(any())).thenAnswer(inv -> {
            MissionDossier row = inv.getArgument(0);
            rows.put(row.getRunId(), row);
            return row;
        });
        lenient().when(sealRepository.save(any())).thenAnswer(inv -> {
            seals.add(inv.getArgument(0));
            return inv.getArgument(0);
        });
        lenient().when(sealRepository.findTopByRunIdOrderBySeqDesc(100L))
            .thenAnswer(inv -> seals.isEmpty() ? Optional.empty() : Optional.of(seals.getLast()));
        lenient().when(sealRepository.existsByRunIdAndSeq(anyLong(), anyInt()))
            .thenAnswer(inv -> seals.stream().anyMatch(s -> s.getSeq().equals(inv.getArgument(1))));
        lenient().when(textRepository.save(any())).thenAnswer(inv -> {
            MissionDossierText text = inv.getArgument(0);
            if (!texts.contains(text)) texts.add(text);
            return text;
        });
        lenient().when(textRepository.existsByRunIdAndHash(anyLong(), anyString()))
            .thenAnswer(inv -> texts.stream().anyMatch(t -> t.getHash().equals(inv.getArgument(1))));
        lenient().when(textRepository.findByRunIdOrderByIdAsc(100L)).thenAnswer(inv -> List.copyOf(texts));
        lenient().when(textRepository.findByRunIdAndHash(anyLong(), anyString()))
            .thenAnswer(inv -> texts.stream().filter(t -> t.getHash().equals(inv.getArgument(1))).findFirst());
        lenient().when(textRepository.findFirstByRunIdAndKindAndBody(anyLong(), anyString(), anyString()))
            .thenAnswer(inv -> texts.stream().filter(t -> t.getRunId().equals(inv.getArgument(0)) && t.getKind().equals(inv.getArgument(1))
                && inv.getArgument(2).equals(t.getBody())).findFirst());
        lenient().when(textRepository.existsByRunIdAndPersonAndKind(anyLong(), anyString(), anyString()))
            .thenAnswer(inv -> texts.stream().anyMatch(t -> t.getRunId().equals(inv.getArgument(0))
                && inv.getArgument(1).equals(t.getPerson()) && t.getKind().equals(inv.getArgument(2))));
        lenient().when(textRepository.findByPersonAndBodyIsNotNull(anyString()))
            .thenAnswer(inv -> texts.stream().filter(t -> inv.getArgument(0).equals(t.getPerson()) && t.getBody() != null).toList());
        lenient().when(repository.existsByRunIdAndTypeAndActorKind(anyLong(), anyString(), anyString()))
            .thenAnswer(inv -> stored.stream().anyMatch(e -> e.getType().equals(inv.getArgument(1))
                && e.getActorKind().equals(inv.getArgument(2))));
        // Un seul espace ici : l'identifiant d'une personne se range par son compte.
        lenient().when(people.findByWorkspaceIdAndUserId(anyLong(), anyLong()))
            .thenAnswer(inv -> Optional.ofNullable(persons.get(inv.<Long>getArgument(1))));
        lenient().when(people.findByUserId(anyLong()))
            .thenAnswer(inv -> Optional.ofNullable(persons.get(inv.<Long>getArgument(0))).stream().toList());
        lenient().when(people.findByWorkspaceIdAndPerson(anyLong(), anyString()))
            .thenAnswer(inv -> persons.values().stream().filter(p -> p.getPerson().equals(inv.getArgument(1))).findFirst());
        lenient().when(people.saveAndFlush(any())).thenAnswer(inv -> {
            MissionPerson person = inv.getArgument(0);
            persons.put(person.getUserId(), person);
            return person;
        });
        // Comme INSERT ... ON CONFLICT DO NOTHING : un identifiant déjà tiré reste (R159 de #551, quatrième tour, d-b).
        lenient().when(people.drawIfAbsent(anyLong(), anyLong(), anyString(), any())).thenAnswer(inv -> persons.putIfAbsent(
            inv.getArgument(1), MissionPerson.builder().workspaceId(inv.getArgument(0)).userId(inv.getArgument(1))
                .person(inv.getArgument(2)).createdAt(inv.getArgument(3)).build()) == null ? 1 : 0);
        lenient().doAnswer(inv -> {
            inv.<List<MissionPerson>>getArgument(0).forEach(p -> persons.remove(p.getUserId()));
            return null;
        }).when(people).deleteAll(any());
    }

    /** Le texte gardé à côté de la chaîne, de cette sorte, et l'empreinte salée que la chaîne en porte. */
    private MissionDossierText text(String kind) {
        return texts.stream().filter(t -> t.getKind().equals(kind)).findFirst().orElseThrow();
    }

    private static final String PERSON = "who:[0-9a-f]{32}";

    private static RulesBundle rules() {
        return new RulesBundle("taskforce-rules/1", "acme", 12L, 3, DIGEST, null, List.of(), null,
            List.of(new RulesBundle.Layer("project", "12", 3, "sha256:" + "b".repeat(64))));
    }

    private JsonNode data(int index) throws Exception {
        return JSON.readTree(stored.get(index).getData());
    }

    private JsonNode file() throws Exception {
        return JSON.readTree(service.dossierJson(100L).orElseThrow());
    }

    private void startAndAct() {
        service.append(run, "mission.started", MissionEvidenceService.Actor.SERVER, Map.of("issue", "WEB-12"));
        service.append(run, "action.decided", new MissionEvidenceService.Actor("rule", "read-files"),
            Map.of("tool", "Read", "effect", "allow", "text", "src/app.ts"));
    }

    private static RunnerEventsRequest.Event numbered(int n, String kind, String text) {
        return new RunnerEventsRequest.Event(kind, null, text, null, null, n, null, null, null, null, null, null);
    }

    @Nested
    @DisplayName("la demande telle qu'elle part")
    class Opening {

        @Test
        @DisplayName("mission.started porte tout l'en-tête, la demande par l'empreinte de ses textes, d'où elle vient et qui en répond")
        void the_start_carries_the_request() throws Exception {
            when_layer_author("carol@taskforce.dev");

            service.open(run, rules(), "tf-runner-ada", Map.of());

            JsonNode started = data(0);
            assertThat(stored.getFirst().getType()).isEqualTo("mission.started");
            assertThat(started.get("mission").asLong()).isEqualTo(100L);
            assertThat(started.get("workspace").asText()).isEqualTo("acme");
            assertThat(started.get("project").asLong()).isEqualTo(12L);
            assertThat(started.get("issue").asText()).isEqualTo("WEB-12");
            // R159, M6 : chaque personne entre par son identifiant opaque, le même partout où elle apparaît.
            String adaId = persons.get(7L).getPerson();
            assertThat(adaId).matches(PERSON);
            assertThat(started.get("requestedBy").asText()).isEqualTo(adaId);
            assertThat(started.get("accountable").asText()).isEqualTo(adaId);
            assertThat(started.get("delegatedAt").asText()).isEqualTo("2026-11-22T08:00:00.000Z");
            assertThat(started.get("origin").get("channel").asText()).isEqualTo("mcp");
            assertThat(started.get("agent").get("model").asText()).isEqualTo("claude-sonnet-5");
            assertThat(started.get("rules").get("layers").get(0).get("author").asText()).isEqualTo(persons.get(9L).getPerson());
            // Les faits que le runner rapportera viennent du poste de l'agent (R159, M5).
            assertThat(started.get("runnerFacts").asText()).isEqualTo("agent-machine");
            JsonNode request = started.get("request");
            assertThat(request.get("reporter").asText()).isEqualTo(persons.get(8L).getPerson());
            assertThat(request.get("writtenByAgent").isBoolean()).isTrue();
            assertThat(request.get("writtenByAgent").asBoolean()).isFalse();
            assertThat(request.get("commentByAgent").isBoolean()).isTrue();
            assertThat(request.get("commentByAgent").asBoolean()).isFalse();
            assertThat(request.get("createdAt").asText()).isEqualTo("2026-11-20T09:30:00.000Z");
            // Le texte n'entre pas dans la chaîne : son empreinte salée, sa longueur ; il vit à côté, avec son sel.
            MissionDossierText title = text("title");
            assertThat(title.getSalt()).matches("[0-9a-f]{32}");
            assertThat(request.get("title").get("sha256").asText()).isEqualTo(EvidenceChain.sha256(title.getSalt() + "Fix the footer"))
                .isNotEqualTo(EvidenceChain.sha256("Fix the footer"));
            assertThat(request.get("title").get("chars").asInt()).isEqualTo(14);
            assertThat(stored.getFirst().getData()).doesNotContain("Fix the footer").doesNotContain("old site")
                .doesNotContain("@taskforce.dev");
            // Puis une note par personne : son identifiant, son courriel et son nom par leur empreinte, effaçables avec elle.
            assertThat(stored).extracting(DeliveryRunEvidence::getType).containsExactly("mission.started", "note", "note", "note");
            assertThat(data(1).get("kind").asText()).isEqualTo("person");
            assertThat(data(1).get("person").asText()).isEqualTo(adaId);
            assertThat(data(1).get("email").get("sha256").asText()).isEqualTo(EvidenceChain.sha256(text("email").getSalt() + "ada@taskforce.dev"));
            assertThat(data(1).get("name").get("sha256").asText()).isEqualTo(EvidenceChain.sha256(text("name").getSalt() + "Ada Lovelace"));
            assertThat(data(2).get("person").asText()).isEqualTo(persons.get(8L).getPerson());
            assertThat(data(3).get("person").asText()).isEqualTo(persons.get(9L).getPerson());
            assertThat(stored.stream().map(DeliveryRunEvidence::getData).toList()).noneMatch(d -> d.contains("@taskforce.dev"));
            assertThat(texts).extracting(MissionDossierText::getKind).containsExactly("title", "description", "email", "name", "email", "email");
            assertThat(texts).filteredOn(t -> "email".equals(t.getKind())).extracting(MissionDossierText::getPerson)
                .containsExactly(adaId, persons.get(8L).getPerson(), persons.get(9L).getPerson());
            // La copie du paquet que le dossier garde porte son empreinte à elle, celle que la chaîne porte (R159, second tour, N3).
            JsonNode copy = JSON.readTree(rows.get(100L).getRulesBundle());
            assertThat(copy.get("digest").asText()).isEqualTo(com.taskforce.tf_api.core.harness.rules.RulesDigest.of(copy))
                .isEqualTo(started.get("rules").get("digest").asText());
        }

        private void when_layer_author(String email) {
            lenient().when(ruleSets.findByWorkspaceIdAndVersion(3L, 3))
                .thenReturn(Optional.of(HarnessRuleSet.builder().version(3).createdBy(User.builder().id(9L).email(email).build()).build()));
        }

        @Test
        @DisplayName("un paquet qui nomme ses propriétaires par leur identifiant : le dossier le garde tel que le runner l'a reçu, "
            + "empreinte comprise, et présente chaque propriétaire")
        void a_bundle_named_by_ids_is_kept_as_the_runner_received_it() throws Exception {
            lenient().when(users.findById(7L)).thenReturn(Optional.of(ada));
            // Carol n'a ni délégué ni écrit l'issue : elle n'entre au dossier que comme propriétaire d'une règle.
            User carol = User.builder().id(9L).email("carol@taskforce.dev").displayName("Carol").build();
            lenient().when(users.findById(9L)).thenReturn(Optional.of(carol));
            String ada7 = service.personId(3L, ada);
            String carol9 = service.personId(3L, carol);
            // La couche de Carol telle qu'elle est gardée depuis la 1.18 : son propriétaire par son identifiant.
            Map<String, Object> layerRule = new java.util.LinkedHashMap<>();
            layerRule.put("id", "ledger");
            layerRule.put("effect", "ask");
            layerRule.put("owner", carol9);
            layerRule.put("require", Map.of("approvers", List.of("role:admin")));
            String layerDigest = com.taskforce.tf_api.core.harness.rules.HarnessRulesService.digestOf(List.of(layerRule));
            lenient().when(ruleSets.findByWorkspaceIdAndVersion(3L, 3)).thenReturn(Optional.of(HarnessRuleSet.builder().version(3)
                .createdBy(carol).rules(List.of(layerRule)).build()));
            RulesBundle.Rule table = new RulesBundle.Rule("read-files", new RulesBundle.Condition("file.read", null, null, null, null,
                null, null, null), "read", "allow", null, ada7, "Reading changes nothing.", "2027-01-01");
            RulesBundle.Rule ledger = new RulesBundle.Rule("ledger", new RulesBundle.Condition("file.write", null, null, "**/ledger/**",
                null, null, null, null), "reversible-exit", "ask", null, carol9, "Ask Carol first.", "2027-01-01", "workspace",
                "Ask Carol first.", new RulesBundle.Require(List.of("role:admin"), 1, false));
            RulesBundle unsigned = new RulesBundle("taskforce-rules/1", "acme", 12L, 3, null, null, List.of(ledger, table), null,
                List.of(new RulesBundle.Layer("workspace", null, 3, layerDigest)));
            String digest = com.taskforce.tf_api.core.harness.rules.RulesDigest.of(JSON.valueToTree(unsigned));
            RulesBundle live = new RulesBundle("taskforce-rules/1", "acme", 12L, 3, digest, null, List.of(ledger, table), null,
                List.of(new RulesBundle.Layer("workspace", null, 3, layerDigest)));

            service.open(run, live, "tf-runner-ada", Map.of());

            JsonNode copy = JSON.readTree(rows.get(100L).getRulesBundle());
            // Le même paquet, membre pour membre : la copie ne réécrit rien.
            assertThat(CanonicalJson.of(copy)).isEqualTo(CanonicalJson.of(JSON.valueToTree(live)));
            assertThat(copy.get("digest").asText()).isEqualTo(digest).isEqualTo(data(0).get("rules").get("digest").asText());
            // Rien de récrit : une seule empreinte, celle du runner (d-a).
            assertThat(data(0).get("rules").has("issuedDigest")).isFalse();
            assertThat(data(0).get("rules").has("rewritten")).isFalse();
            assertThat(copy.get("layers").get(0).get("digest").asText()).isEqualTo(layerDigest);
            // Ada a délégué, Bob a écrit l'issue, Carol répond d'une règle : chacun est présenté par sa note, une fois.
            assertThat(stored.stream().filter(e -> e.getData().contains("\"kind\":\"person\"")).map(e -> e.getData()))
                .hasSize(3).anySatisfy(note -> assertThat(note).contains(ada7)).anySatisfy(note -> assertThat(note).contains(carol9));
        }

        @Test
        @DisplayName("R159 de #551, quatrième tour, d-a : un paquet d'aujourd'hui dont une règle nomme un approbateur par son compte ; "
            + "le dossier le récrit, garde l'empreinte que le runner a vérifiée, et dit ce qu'il a récrit")
        void a_rewritten_bundle_keeps_the_runner_s_digest() throws Exception {
            User carol = User.builder().id(9L).email("carol@taskforce.dev").displayName("Carol").build();
            lenient().when(users.findById(9L)).thenReturn(Optional.of(carol));
            String carol9 = service.personId(3L, carol);
            RulesBundle.Rule ledger = new RulesBundle.Rule("ledger", new RulesBundle.Condition("file.write", null, null, "**/ledger/**",
                null, null, null, null), "reversible-exit", "ask", null, carol9, "Ask Carol first.", "2027-01-01", "workspace",
                "Ask Carol first.", new RulesBundle.Require(List.of("person:9"), 1, false));
            RulesBundle unsigned = new RulesBundle("taskforce-rules/1", "acme", 12L, 3, null, null, List.of(ledger), null, null);
            String digest = com.taskforce.tf_api.core.harness.rules.RulesDigest.of(JSON.valueToTree(unsigned));
            RulesBundle live = new RulesBundle("taskforce-rules/1", "acme", 12L, 3, digest, null, List.of(ledger), null, null);

            service.open(run, live, "tf-runner-ada", Map.of());

            JsonNode copy = JSON.readTree(rows.get(100L).getRulesBundle());
            JsonNode rules = data(0).get("rules");
            assertThat(copy.get("rules").get(0).get("require").get("approvers")).extracting(JsonNode::asText).containsExactly(carol9);
            assertThat(rules.get("digest").asText()).isEqualTo(copy.get("digest").asText()).isNotEqualTo(digest);
            // L'empreinte que le runner a vérifiée n'était nulle part : elle reste, avec ce qui a été récrit.
            assertThat(rules.get("issuedDigest").asText()).isEqualTo(digest);
            assertThat(rules.get("rewritten")).extracting(JsonNode::asText).containsExactly("approvers");
        }

        @Test
        @DisplayName("R159 second tour, N3 : la copie d'un paquet d'avant la 1.18 nomme chaque personne par son identifiant ; ses "
            + "empreintes se calculent sur elle")
        void the_rules_copy_names_people_by_their_id() throws Exception {
            User bob = User.builder().id(8L).email("bob@taskforce.dev").createdAt(java.time.LocalDateTime.of(2026, 9, 1, 9, 0)).build();
            lenient().when(users.findAllByEmailIgnoreCase("ada@taskforce.dev")).thenReturn(List.of(ada));
            lenient().when(users.findAllByEmailIgnoreCase("bob@taskforce.dev")).thenReturn(List.of(bob));
            lenient().when(users.findById(8L)).thenReturn(Optional.of(bob));
            // La couche de Bob telle qu'elle est gardée : ses règles nomment leur propriétaire par son courriel.
            Map<String, Object> layerRule = new java.util.LinkedHashMap<>();
            layerRule.put("id", "ledger");
            layerRule.put("effect", "ask");
            layerRule.put("owner", "bob@taskforce.dev");
            layerRule.put("require", Map.of("approvers", List.of("person:8")));
            lenient().when(ruleSets.findByWorkspaceIdAndVersion(3L, 3)).thenReturn(Optional.of(HarnessRuleSet.builder().version(3)
                .createdBy(bob).createdAt(java.time.LocalDateTime.of(2026, 10, 1, 9, 0)).rules(List.of(layerRule)).build()));
            RulesBundle.Rule table = new RulesBundle.Rule("read-files", new RulesBundle.Condition("file.read", null, null, null, null,
                null, null, null), "reversible", "allow", null, "ada@taskforce.dev", "Reading changes nothing.", "2027-01-01");
            RulesBundle.Rule ledger = new RulesBundle.Rule("ledger", new RulesBundle.Condition("file.write", null, null, "**/ledger/**",
                null, null, null, null), "reversible", "ask", null, "bob@taskforce.dev", "Ask Bob first.", "2027-01-01", "person",
                "Ask Bob first.", new RulesBundle.Require(List.of("person:8", "role:admin"), 1, false));
            String liveLayerDigest = "sha256:" + "b".repeat(64);
            RulesBundle live = new RulesBundle("taskforce-rules/1", "acme", 12L, 3, DIGEST, null, List.of(table, ledger), null,
                List.of(new RulesBundle.Layer("person", "8", 3, liveLayerDigest)));
            String before = JSON.writeValueAsString(live);

            service.open(run, live, "tf-runner-ada", Map.of());

            JsonNode copy = JSON.readTree(rows.get(100L).getRulesBundle());
            String ada7 = persons.get(7L).getPerson();
            String bob8 = persons.get(8L).getPerson();
            assertThat(copy.toString()).doesNotContain("@").doesNotContain("person:");
            // Un courriel hors de toute version ne nomme personne : rien ne montre que le compte qui le porte l'avait déjà
            // (R159 de #551, quatrième tour, d-c). Celui d'une règle de la couche de Bob, si : son compte est plus ancien.
            assertThat(copy.get("rules").get(0).get("owner").asText()).isEqualTo("who:unknown").isNotEqualTo(ada7);
            assertThat(copy.get("rules").get(1).get("owner").asText()).isEqualTo(bob8);
            assertThat(copy.get("rules").get(1).get("require").get("approvers")).extracting(JsonNode::asText).containsExactly(bob8, "role:admin");
            assertThat(copy.get("layers").get(0).get("ref").asText()).isEqualTo(bob8);
            // L'empreinte du paquet, celle que la chaîne porte, se calcule sur la copie ; celle de la couche aussi, sur ses
            // règles nommées comme le dossier les nomme : aucune ne confirme un courriel une fois effacé.
            assertThat(copy.get("digest").asText()).isEqualTo(com.taskforce.tf_api.core.harness.rules.RulesDigest.of(copy))
                .isNotEqualTo(DIGEST).isEqualTo(data(0).get("rules").get("digest").asText());
            // L'empreinte que le runner a vérifiée reste dans la chaîne, avec ce qui a été récrit (R159 de #551, d-a).
            assertThat(data(0).get("rules").get("issuedDigest").asText()).isEqualTo(DIGEST);
            assertThat(data(0).get("rules").get("rewritten")).extracting(JsonNode::asText)
                .containsExactly("approvers", "owners", "person-layer");
            String layerDigest = copy.get("layers").get(0).get("digest").asText();
            assertThat(layerDigest).isNotEqualTo(liveLayerDigest).isEqualTo(data(0).get("rules").get("layers").get(0).get("digest").asText());
            assertThat(data(0).get("rules").get("layers").get(0).get("ref").asText()).isEqualTo(bob8);
            // Chaque personne que la copie nomme est présentée au dossier ; les règles vivantes gardent leur forme.
            assertThat(stored.stream().filter(e -> e.getData().contains("\"kind\":\"person\""))).hasSize(2);
            assertThat(JSON.writeValueAsString(live)).isEqualTo(before);
        }

        @Test
        @DisplayName("R159 de #555, E1 : un compte purgé ne nomme plus personne, ni la couche qu'il a écrite, ni la règle qu'il a "
            + "ajoutée, ni l'issue ; aucun identifiant tiré, aucune note, aucun courriel de remplacement au dossier")
        void a_purged_account_names_no_one() throws Exception {
            // La purge garde la ligne du compte, anonymisée (GdprService) : la base la rend toujours, par son compte.
            User carol = User.builder().id(9L).email(User.purgedEmail(9L)).isActive(false).build();
            issue.setReporter(User.builder().id(10L).email(User.purgedEmail(10L)).isActive(false).build());
            lenient().when(users.findById(9L)).thenReturn(Optional.of(carol));
            // Sa couche telle qu'elle est gardée : la règle qu'elle a ajoutée la nomme par son courriel d'alors et son compte.
            Map<String, Object> layerRule = new java.util.LinkedHashMap<>();
            layerRule.put("id", "ledger");
            layerRule.put("effect", "ask");
            layerRule.put("owner", "carol@taskforce.dev");
            layerRule.put("addedBy", 9);
            lenient().when(ruleSets.findByWorkspaceIdAndVersion(3L, 3)).thenReturn(Optional.of(HarnessRuleSet.builder().version(3)
                .createdBy(carol).createdAt(LocalDateTime.of(2026, 11, 12, 9, 0)).rules(List.of(layerRule)).build()));

            service.open(run, rules(), "tf-runner-ada", Map.of());

            JsonNode started = data(0);
            assertThat(started.get("rules").get("layers").get(0).get("author").asText()).isEqualTo("who:unknown");
            assertThat(started.get("request").get("reporter").asText()).isEqualTo("who:unknown");
            // Seule Ada, qui a délégué, est présentée ; rien ne se tire pour les comptes purgés.
            assertThat(persons).containsOnlyKeys(7L);
            assertThat(stored.stream().filter(e -> e.getData().contains("\"kind\":\"person\""))).hasSize(1);
            assertThat(texts).extracting(MissionDossierText::getBody).noneMatch(body -> body != null && body.contains(User.PURGED_DOMAIN));
            assertThat(rows.get(100L).getRulesBundle()).doesNotContain(User.PURGED_DOMAIN);
        }

        @Test
        @DisplayName("sans runner, rien ne dit d'où viennent ses faits : il n'en rapporte pas")
        void without_a_runner_there_are_no_runner_facts() throws Exception {
            service.open(run, rules(), null, Map.of());

            assertThat(data(0).has("runnerFacts")).isFalse();
        }

        @Test
        @DisplayName("une reprise garde la mission qu'elle continue")
        void a_follow_up_names_what_it_continues() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of("followUpOf", 99L, "comments", 2));

            assertThat(data(0).get("followUpOf").asLong()).isEqualTo(99L);
        }

        @Test
        @DisplayName("une tâche dont un agent a écrit le texte par TaskForce le dit avec la demande (ADR-032)")
        void a_task_an_agent_wrote_says_it_with_the_request() throws Exception {
            issue.textWritten(com.taskforce.tf_api.core.model.TextOrigin.TEXT, null);

            service.open(run, rules(), "tf-runner-ada", Map.of());

            assertThat(data(0).get("request").get("writtenByAgent").asBoolean()).isTrue();
        }

        @Test
        @DisplayName("le nom du projet, que le brief cite, dit avec la demande s'il vient du dehors, et le dit toujours (B2)")
        void the_project_name_says_where_it_comes_from() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            assertThat(data(0).get("request").get("projectNameMarked").isBoolean()).isTrue();
            assertThat(data(0).get("request").get("projectNameMarked").asBoolean()).isFalse();

            issue.getProject().written(com.taskforce.tf_api.core.model.TextOrigin.TITLES);
            service.open(run, rules(), "tf-runner-ada", Map.of());
            JsonNode again = JSON.readTree(stored.stream().filter(e -> "mission.started".equals(e.getType())).reduce((a, b) -> b)
                .orElseThrow().getData());
            assertThat(again.get("request").get("projectNameMarked").asBoolean()).isTrue();
        }

        @Test
        @DisplayName("une tâche dont un agent a écrit un commentaire le dit avec la demande : la mission lit le fil (ADR-032)")
        void a_comment_an_agent_wrote_says_it_with_the_request() throws Exception {
            issue.getComments().add(com.taskforce.tf_api.core.model.IssueComment.builder().issue(issue).content("Read the docs.")
                .writtenByAgent(true).build());

            service.open(run, rules(), "tf-runner-ada", Map.of());

            assertThat(data(0).get("request").get("commentByAgent").asBoolean()).isTrue();
            assertThat(data(0).get("request").get("writtenByAgent").asBoolean()).isFalse();
        }

        @Test
        @DisplayName("l'agent à l'essai ne compte pas ses propres commentaires, et son dossier le dit comme lui ; ceux des autres "
            + "agents comptent (R159 de #598, M2)")
        void the_trial_agent_s_own_comment_is_not_from_outside_for_it() throws Exception {
            issue.getComments().add(com.taskforce.tf_api.core.model.IssueComment.builder().issue(issue).content("Three themes.")
                .via("Cortex · qwen3:8b").writtenByAgent(true).build());
            run.setProviderKey(TrialAgentProvider.KEY);

            service.open(run, rules(), null, Map.of());

            assertThat(data(0).get("request").get("commentByAgent").asBoolean()).isFalse();
        }

        @Test
        @DisplayName("le commentaire de l'agent à l'essai compte pour la mission d'un autre agent (R159 de #598, M2)")
        void the_trial_agent_s_comment_is_from_outside_for_another_agent() throws Exception {
            issue.getComments().add(com.taskforce.tf_api.core.model.IssueComment.builder().issue(issue).content("Three themes.")
                .via("Cortex · qwen3:8b").writtenByAgent(true).build());

            service.open(run, rules(), "tf-runner-ada", Map.of());

            assertThat(data(0).get("request").get("commentByAgent").asBoolean()).isTrue();
        }

        @Test
        @DisplayName("ce que la mission avait en main du dehors dès son départ se relit de son ouverture (R161 de #595, F1)")
        void what_the_mission_had_from_outside_at_its_start_reads_back() throws Exception {
            issue.setImportedFrom("linear");
            issue.textWritten(com.taskforce.tf_api.core.model.TextOrigin.TEXT, null);
            service.open(run, rules(), "tf-runner-ada", Map.of());
            org.mockito.Mockito.when(repository.findFirstByRunIdAndTypeOrderBySeqAsc(100L, "mission.started"))
                .thenReturn(Optional.of(stored.get(0)));

            assertThat(service.atStart(100L)).isEqualTo(new MissionEvidenceService.AtStart("linear", true, false));
            // Une mission sans dossier n'avait rien en main, à ce qu'on en sait.
            assertThat(service.atStart(101L)).isEqualTo(MissionEvidenceService.AtStart.NONE);
        }
    }

    @Nested
    @DisplayName("un trou se voit")
    class Gaps {

        @Test
        @DisplayName("un numéro déjà reçu n'est gardé ni au dossier ni à la chronologie ; un numéro qui saute laisse sa marque")
        void a_lost_batch_leaves_a_mark() throws Exception {
            assertThat(service.runnerEvent(run, numbered(1, "tool", "Read src/a.ts"))).isTrue();
            assertThat(service.runnerEvent(run, numbered(2, "tool", "Read src/b.ts"))).isTrue();
            // Le lot 1-2 renvoyé après une réponse perdue.
            assertThat(service.runnerEvent(run, numbered(2, "tool", "Read src/b.ts"))).isFalse();
            // Les événements 3 et 4 ne sont jamais arrivés.
            assertThat(service.runnerEvent(run, numbered(5, "tool", "Edit src/c.ts"))).isTrue();

            assertThat(stored).hasSize(4);
            JsonNode gap = data(2);
            assertThat(stored.get(2).getType()).isEqualTo("note");
            assertThat(stored.get(2).getActorKind()).isEqualTo("server");
            assertThat(gap.get("kind").asText()).isEqualTo("gap");
            assertThat(gap.get("from").asInt()).isEqualTo(3);
            assertThat(gap.get("to").asInt()).isEqualTo(4);
            assertThat(gap.get("text").asText()).isEqualTo("Events 3 to 4 from the runner never arrived.");
            assertThat(run.getEvidenceRunnerSeq()).isEqualTo(5);
        }

        @Test
        @DisplayName("à la fin, les événements que le runner a numérotés et qui ne sont pas arrivés se marquent aussi")
        void the_last_lost_events_are_marked_at_the_end() throws Exception {
            service.runnerEvent(run, numbered(1, "tool", "Read src/a.ts"));

            service.runnerReport(run, new RunnerResultRequest("DONE", "done", null, null, null, null, null, null, null, 4,
                new RunnerResultRequest.Session("1b2c3d4e-0000-4000-8000-000000000001", "sha256:" + "d".repeat(64), 1200L), null));

            assertThat(data(1).get("kind").asText()).isEqualTo("gap");
            assertThat(data(1).get("text").asText()).isEqualTo("Events 2 to 4 from the runner never arrived.");
            JsonNode report = data(2);
            assertThat(report.get("kind").asText()).isEqualTo("runner");
            assertThat(report.get("sent").asInt()).isEqualTo(4);
            assertThat(report.get("received").asInt()).isEqualTo(1);
            assertThat(report.get("session").get("sha256").asText()).isEqualTo("sha256:" + "d".repeat(64));
        }

        @Test
        @DisplayName("un runner d'avant la 1.18 ne numérote pas : rien n'est compté")
        void an_older_runner_counts_nothing() {
            assertThat(service.runnerEvent(run, new RunnerEventsRequest.Event("tool", "Read", "src/a.ts"))).isTrue();
            assertThat(service.runnerEvent(run, new RunnerEventsRequest.Event("tool", "Read", "src/a.ts"))).isTrue();

            assertThat(stored).hasSize(2);
            assertThat(run.getEvidenceRunnerSeq()).isZero();
        }
    }

    @Nested
    @DisplayName("ce que le runner rapporte")
    class RunnerEvents {

        @Test
        @DisplayName("ce que l'agent raconte et le brief n'entrent que par leur empreinte ; leur texte vit à côté")
        void conversation_enters_by_its_digest() throws Exception {
            service.runnerEvent(run, numbered(1, "text", "I will read the footer first."));
            service.runnerEvent(run, new RunnerEventsRequest.Event("brief", null, "The brief given to Claude Code", null, null, 2,
                null, null, null, "You are working on a task delegated from TaskForce: WEB-12", null, null));

            assertThat(stored.get(0).getData()).doesNotContain("footer");
            assertThat(data(0).get("text").get("sha256").asText())
                .isEqualTo(EvidenceChain.sha256(text("text").getSalt() + "I will read the footer first."));
            assertThat(data(1).get("brief").get("sha256").asText())
                .isEqualTo(EvidenceChain.sha256(text("brief").getSalt() + "You are working on a task delegated from TaskForce: WEB-12"));
            assertThat(texts).extracting(MissionDossierText::getKind).containsExactly("text", "brief");
        }

        @Test
        @DisplayName("R159, M6 : le même texte dans un dossier garde son sel ; dans un autre dossier, il en tire un autre")
        void a_salt_is_drawn_once_per_text_and_dossier() throws Exception {
            service.runnerEvent(run, numbered(1, "text", "Done."));
            service.runnerEvent(run, numbered(2, "text", "Done."));
            rows.put(101L, MissionDossier.builder().runId(101L).build());

            Map<String, Object> other = service.ref(101L, "text", "Done.");

            assertThat(data(1).get("text")).isEqualTo(data(0).get("text"));
            // La référence de l'autre dossier n'est nommée par aucun événement : son texte n'est pas gardé (R159, second tour, N1).
            assertThat(texts).hasSize(1);
            assertThat(other.get("sha256")).isNotEqualTo(data(0).get("text").get("sha256").asText());
        }

        @Test
        @DisplayName("R159, L5 : le modèle configuré et ceux que les réponses ont nommés, à côté du modèle retenu")
        void the_agent_keeps_the_configured_and_the_served_models() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("agent", null, "Claude Code 2.1.300", null, null, 1, null, null,
                null, null, new RunnerEventsRequest.Agent("2.1.300", "claude-sonnet-5-20261001", "1b2c3d4e", "amazon-bedrock",
                    "sonnet", List.of("claude-sonnet-5-20261001", " ", "claude-haiku-5-20261001")), null));

            JsonNode agent = data(0);
            assertThat(agent.get("provider").asText()).isEqualTo("amazon-bedrock");
            assertThat(agent.get("configured").asText()).isEqualTo("sonnet");
            assertThat(agent.get("served")).extracting(JsonNode::asText)
                .containsExactly("claude-sonnet-5-20261001", "claude-haiku-5-20261001");
        }

        @Test
        @DisplayName("R159, M5 : des tests dont la branche a changé la définition le disent")
        void the_tests_say_when_the_branch_changed_their_definition() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 1,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, List.of("package.json", " ", "vitest.config.ts"))));

            assertThat(data(0).get("definitionChanged")).extracting(JsonNode::asText).containsExactly("package.json", "vitest.config.ts");
        }

        @Test
        @DisplayName("R159 second tour, L-b : la liste que le runner a regardée, et le réglage de test du projet changé pendant la mission")
        void the_tests_say_what_the_runner_looked_at() throws Exception {
            run.getIssue().getProject().setTestCommand("npm run test:ci");

            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 1,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, null, List.of("package.json", "vitest.config.ts"))));

            assertThat(data(0).get("definitions")).extracting(JsonNode::asText).containsExactly("package.json", "vitest.config.ts");
            assertThat(data(0).get("definitionChanged")).extracting(JsonNode::asText).containsExactly(MissionEvidenceService.TEST_SETTING);
            String md = service.dossierMarkdown(100L).orElseThrow();
            assertThat(md).contains("changed during the mission (the project's test command in TaskForce)");
        }

        @Test
        @DisplayName("des tests sous un oui : celui de la mission, gardé ou non sur le poste, ou un oui gardé plus tôt et son origine")
        void the_tests_say_under_which_yes_they_ran() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 1,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, null, List.of("package.json"), true, null)));
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 2,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, null, List.of("package.json"), null,
                    new RunnerEventsRequest.AllowedEarlier(7L, "WEB-12", "2026-12-20T09:30:00.000Z"))));
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 3,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, null, List.of("package.json"), null,
                    new RunnerEventsRequest.AllowedEarlier(null, null, null))));

            assertThat(data(0).get("kept").asBoolean()).isTrue();
            assertThat(data(0).has("allowedEarlier")).isFalse();
            assertThat(data(1).has("kept")).isFalse();
            assertThat(data(1).get("allowedEarlier").get("run").asLong()).isEqualTo(7L);
            assertThat(data(1).get("allowedEarlier").get("issue").asText()).isEqualTo("WEB-12");
            assertThat(data(1).get("allowedEarlier").get("at").asText()).isEqualTo("2026-12-20T09:30:00.000Z");
            assertThat(data(1).get("allowedEarlier").size()).isEqualTo(3);
            // Un oui gardé avant que le poste n'en note l'origine : le dossier dit qu'il vient de plus tôt, sans rien inventer.
            assertThat(data(2).get("allowedEarlier").isEmpty()).isTrue();
        }

        @Test
        @DisplayName("des fichiers que le runner n'a pas pu lire : le Markdown le dit, jamais « rien n'a changé », sans montrer le repère")
        void unread_changes_are_said() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 1,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, List.of(MissionEvidenceService.CHANGES_UNREAD), List.of("package.json"))));

            assertThat(data(0).get("definitionChanged")).extracting(JsonNode::asText).containsExactly(MissionEvidenceService.CHANGES_UNREAD);
            String md = service.dossierMarkdown(100L).orElseThrow();
            assertThat(md).contains("the runner could not read which files the branch changes, so it cannot say whether what defines how "
                + "the tests run changed").doesNotContain("None of these files").doesNotContain("changed during the mission (")
                .doesNotContain("`taskforce:");
        }

        @Test
        @DisplayName("R159 second tour, L-b : rien de changé, le Markdown dit une liste, jamais que les tests sont les mêmes")
        void nothing_changed_is_said_as_a_list() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 1,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, null, List.of("package.json"))));

            assertThat(data(0).has("definitionChanged")).isFalse();
            assertThat(service.dossierMarkdown(100L).orElseThrow()).contains("None of these files, which define how the tests run, changed: `package.json`")
                .contains("not a proof that the tests are the same");
        }

        @Test
        @DisplayName("un nom de fichier dans le Markdown : seul dans un code, ses fins de ligne et ses invisibles par leur code, jamais une ligne de plus")
        void a_file_name_stays_one_name_in_the_markdown() throws Exception {
            String lines = "gradle/x.gradle\n- Chain: checked when exported, every hash holds.";
            String link = "a`b](https://example.test)";
            String sneaky = "src/a\u202Esj.exe";
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 1,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, List.of(lines, link, sneaky), null)));

            String md = service.dossierMarkdown(100L).orElseThrow();
            assertThat(md.lines().filter(line -> line.startsWith("- Chain:"))).hasSize(1);
            assertThat(md).contains("`gradle/x.gradleU+000A- Chain: checked when exported, every hash holds.`")
                .contains("``a`b](https://example.test)``")
                .contains("`src/aU+202Esj.exe`")
                .contains("- Characters that don't show on screen are written by their code in the names and actions above: U+000A, U+202E.")
                .doesNotContain("\u202E");
            // Le tableau, qui montre les données de l'événement, écrit aussi ce qui ne se voit pas par son code.
            assertThat(md.substring(md.indexOf("| # |"))).contains("src/aU+202Esj.exe");
        }

        @Test
        @DisplayName("une action refusée se nomme dans le Markdown comme sur la page : dans les mots de l'agent, puis pourquoi")
        void a_refused_action_is_named_in_the_markdown() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("decision", "Bash", "gh issue view 1 --repo acme/web", "deny", "no-agent-gh", 1,
                List.of(Map.of("action", "shell", "tool", "Bash", "command", "gh issue view 1 --repo acme/web")), null, null, null, null, null));
            service.runnerEvent(run, new RunnerEventsRequest.Event("decision", "Read", ".taskforce/rules.json", "deny", "floor-no-agent-rules", 2,
                List.of(Map.of("action", "file.read", "tool", "Read", "path", ".taskforce/rules.json")), null, null, null, null, null));
            service.runnerEvent(run, new RunnerEventsRequest.Event("decision", "Bash", "git config core.hooksPath x", "deny", "cap:git-settings", 3,
                List.of(Map.of("action", "shell", "tool", "Bash", "command", "git config core.hooksPath x")), null, null, null, null, null));

            String md = service.dossierMarkdown(100L).orElseThrow();
            assertThat(md).contains("- Refused, in the agent's words, then why:\n"
                + "  - `gh issue view 1 --repo acme/web`: event 1, refused by the rule `no-agent-gh`.\n"
                + "  - `git config core.hooksPath x`: event 3, refused by TaskForce: an agent doesn't change git's settings.\n");
            // Une lecture refusée se lit avec les autres lectures, dans le tableau.
            assertThat(md).doesNotContain("  - `.taskforce/rules.json`");
        }

        @Test
        @DisplayName("une sortie que TaskForce n'a pas faite, sans règle, se dit avec sa raison, jamais comme une règle inconnue")
        void a_refusal_by_taskforce_says_its_reason_in_the_markdown() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("exit", "git push", "the branch changed while the tests ran, so TaskForce pushed nothing",
                "deny", null, 1, null, null, null, null, null, null));
            service.runnerEvent(run, new RunnerEventsRequest.Event("exit", "gh pr create", "see [this](https://example.test) *now*",
                "deny", null, 2, null, null, null, null, null, null));

            String md = service.dossierMarkdown(100L).orElseThrow();
            // Une action de TaskForce lui-même se range à part, jamais sous les mots de l'agent.
            assertThat(md).contains("- Refused among TaskForce's own actions, then why:\n"
                + "  - Pushing the branch: event 1, refused by TaskForce: “the branch changed while the tests ran, so TaskForce pushed nothing”.\n"
                + "  - Opening the pull request: event 2, refused by TaskForce: “see \\[this\\](https://example.test) \\*now\\*”.\n")
                .doesNotContain("in the agent's words")
                .doesNotContain("the rule `?`");
        }

        @Test
        @DisplayName("une sortie refusée après une demande vient de la personne qui a répondu, ou de TaskForce : jamais de la règle qui demandait")
        void an_exit_refused_after_a_request_is_never_said_refused_by_its_rule() throws Exception {
            service.append(run, "action.decided", MissionEvidenceService.Actor.SERVER,
                Map.of("approval", 5, "askedBy", "runner", "effect", "ask", "action", "git.push", "tool", "git push", "rule", "push-ask"));
            service.append(run, "human.decision", new MissionEvidenceService.Actor("person", "ada@taskforce.dev"),
                Map.of("approval", 5, "decision", "DENIED"));
            service.runnerEvent(run, new RunnerEventsRequest.Event("exit", "git push", "not allowed in TaskForce (the rule push-ask asks)",
                "deny", "push-ask", 1, null, null, null, null, null, null));
            // Une demande expirée : personne n'a refusé, TaskForce n'a pas fait la sortie.
            service.append(run, "action.decided", MissionEvidenceService.Actor.SERVER,
                Map.of("approval", 6, "askedBy", "runner", "effect", "ask", "action", "pr.open", "tool", "gh pr create", "rule", "push-ask"));
            service.append(run, "action.decided", MissionEvidenceService.Actor.SERVER,
                Map.of("approval", 6, "askedBy", "runner", "effect", "deny", "tool", "gh pr create"));
            service.runnerEvent(run, new RunnerEventsRequest.Event("exit", "gh pr create", "not allowed in TaskForce (the rule push-ask asks)",
                "deny", "push-ask", 2, null, null, null, null, null, null));
            // Sans demande, la règle a refusé seule.
            service.runnerEvent(run, new RunnerEventsRequest.Event("exit", "gh pr create", "refused by the rule no-pr: x",
                "deny", "no-pr", 3, null, null, null, null, null, null));

            String md = service.dossierMarkdown(100L).orElseThrow();
            assertThat(md).contains("  - Pushing the branch: event 3, refused by a person, ")
                .contains("  - Opening the pull request: event 6, refused by TaskForce: “not allowed in TaskForce (the rule push-ask asks)”.\n")
                .contains("  - Opening the pull request: event 7, refused by the rule `no-pr`.\n")
                .doesNotContain("refused by the rule `push-ask`");
        }

        @Test
        @DisplayName("le Markdown dit sous quel oui les tests ont tourné, et une carte qui n'a pas pu compter les fichiers")
        void the_markdown_says_the_yes_of_the_tests_and_an_uncounted_card() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 1,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, null, List.of("package.json"), true, null)));
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 2,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, null, List.of("package.json"), null,
                    new RunnerEventsRequest.AllowedEarlier(7L, "WEB-12", "2026-12-20T09:30:00.000Z"))));
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 3,
                null, null, null, null, null, new RunnerEventsRequest.Test("npm test", true, true, 42, 42,
                    "sha256:" + "1".repeat(64), 5000L, true, null, List.of("package.json"), null,
                    new RunnerEventsRequest.AllowedEarlier(null, "The plan", "yesterday"))));
            service.append(run, "action.decided", new MissionEvidenceService.Actor("server", "taskforce"),
                Map.of("approval", 4, "effect", "ask", "delivery", Map.of("filesUnknown", true)));

            String md = service.dossierMarkdown(100L).orElseThrow();
            assertThat(md).contains("- The yes to the project's tests was kept on the agent's computer, for this command and this repository (event 1).")
                .contains("- The tests ran without a question, under a yes given earlier on the agent's computer for this command and this "
                    + "repository (event 2): in mission 7 of WEB-12, 2026-12-20 09:30 UTC. That mission's record says who gave it.")
                .contains("repository (event 3): that computer doesn't keep when it was given.")
                .contains("- The card of event 4 said that TaskForce couldn't count the files of the pull request.");
            // Les phrases ne disent d'une origine que ce qui a la forme attendue ; le tableau montre les données telles quelles.
            assertThat(md.substring(0, md.indexOf("| # |"))).doesNotContain("The plan").doesNotContain("yesterday");
        }

        @Test
        @DisplayName("dans le tableau, une espace insécable d'un texte écrit par une personne ou par TaskForce (titre, nom, raison) se lit comme une espace")
        void a_no_break_space_in_a_written_text_reads_as_a_space() throws Exception {
            service.append(run, "human.decision", new MissionEvidenceService.Actor("person", "ada@taskforce.dev"),
                Map.of("decision", "DENIED", "reason", "Qui a raison\u202F? Pas\u00A0maintenant.", "request", Map.of("title", "Qui a raison\u202F?")));

            String table = service.dossierMarkdown(100L).orElseThrow();
            table = table.substring(table.indexOf("| # |"));
            assertThat(table).contains("reason: Qui a raison ? Pas maintenant.").contains("\"title\":\"Qui a raison ?\"")
                .doesNotContain("U+202F").doesNotContain("U+00A0").doesNotContain("\u202F").doesNotContain("\u00A0");
        }

        @Test
        @DisplayName("dans le tableau, une espace insécable d'une commande, d'un chemin ou d'une adresse reste marquée par son code")
        void a_no_break_space_in_a_command_stays_marked() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("decision", "Bash", "npm\u00A0test", "allow", "tests", 1,
                List.of(Map.of("action", "shell", "tool", "Bash", "command", "npm\u00A0test")), null, null, null, null, null));
            service.runnerEvent(run, new RunnerEventsRequest.Event("decision", "Read", "src/a\u202Fb.ts", "allow", "read-files", 2,
                List.of(Map.of("action", "file.read", "tool", "Read", "path", "src/a\u202Fb.ts")), null, null, null, null, null));

            String table = service.dossierMarkdown(100L).orElseThrow();
            table = table.substring(table.indexOf("| # |"));
            assertThat(table).contains("text: npmU+00A0test").contains("npmU+00A0test\"").contains("src/aU+202Fb.ts")
                .doesNotContain("\u00A0").doesNotContain("\u202F");
        }

        @Test
        @DisplayName("R159 second tour, L-c : le dossier dit que le fournisseur est celui de la configuration du lancement")
        void the_provider_is_the_launch_configuration() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("agent", null, "Claude Code 2.1.300", null, null, 1, null, null,
                null, null, new RunnerEventsRequest.Agent("2.1.300", "claude-sonnet-5-20261001", "1b2c3d4e", "another-endpoint",
                    "sonnet", List.of(), "launch-configuration"), null));

            assertThat(data(0).get("providerFrom").asText()).isEqualTo("launch-configuration");
            assertThat(data(0).has("providerUnread")).isFalse();
        }

        @Test
        @DisplayName("R159 troisième tour, c-a : le dossier dit ce que le runner ne lit pas, le registre et les réglages du serveur")
        void the_record_says_what_the_runner_does_not_read() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("agent", null, "Claude Code 2.1.300", null, null, 1, null, null,
                null, null, new RunnerEventsRequest.Agent("2.1.300", "claude-sonnet-5-20261001", "1b2c3d4e", "anthropic",
                    "sonnet", List.of(), "launch-configuration", List.of("windows-registry", "server-managed-settings")), null));

            assertThat(data(0).get("providerUnread")).extracting(JsonNode::asText)
                .containsExactly("windows-registry", "server-managed-settings");
            assertThat(data(0).has("outsideRule")).isFalse();
        }

        @Test
        @DisplayName("la note sur l'agent porte la règle que le runner suit pour ce que les outils rapportent, dans la chaîne scellée")
        void the_agent_note_carries_the_outside_rule_in_the_sealed_chain() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("agent", null, "Claude Code 2.1.312", null, null, 1, null, null,
                null, null, new RunnerEventsRequest.Agent("2.1.312", "claude-sonnet-5-20261001", "1b2c3d4e", "anthropic",
                    "sonnet", List.of(), "launch-configuration", List.of(), 1), null));

            assertThat(data(0).get("outsideRule").asInt()).isEqualTo(1);
            // L'empreinte de l'événement couvre ses données : elle se refait telle quelle, et sans la marque, elle ne tient plus.
            DeliveryRunEvidence event = stored.getFirst();
            ObjectNode kept = (ObjectNode) JSON.readTree(event.getData());
            assertThat(EvidenceChain.link(event.getPrev(), EvidenceChain.event(event.getSeq(), event.getAt(), event.getType(),
                event.getActorKind(), event.getActorId(), kept)).get("hash").asText()).isEqualTo(event.getHash());
            kept.remove("outsideRule");
            assertThat(EvidenceChain.link(event.getPrev(), EvidenceChain.event(event.getSeq(), event.getAt(), event.getType(),
                event.getActorKind(), event.getActorId(), kept)).get("hash").asText()).isNotEqualTo(event.getHash());
        }

        @Test
        @DisplayName("l'agent réellement lancé : sa version, son modèle, sa session")
        void the_agent_that_ran() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("agent", null, "Claude Code 2.1.300 with claude-sonnet-5-20261001",
                null, null, 1, null, null, null, null,
                new RunnerEventsRequest.Agent("2.1.300", "claude-sonnet-5-20261001", "1b2c3d4e", "anthropic"), null));

            JsonNode agent = data(0);
            assertThat(stored.getFirst().getActorKind()).isEqualTo("agent");
            assertThat(agent.get("kind").asText()).isEqualTo("agent");
            assertThat(agent.get("version").asText()).isEqualTo("2.1.300");
            assertThat(agent.get("model").asText()).isEqualTo("claude-sonnet-5-20261001");
            assertThat(agent.get("provider").asText()).isEqualTo("anthropic");
            assertThat(agent.get("fingerprint").isNull()).isTrue();
        }

        @Test
        @DisplayName("une décision garde les faits jugés et l'action exacte : l'empreinte de l'entrée et du contenu écrit")
        void a_decision_keeps_its_facts_and_its_exact_action() throws Exception {
            String input = "sha256:" + "e".repeat(64);
            String content = "sha256:" + "f".repeat(64);
            service.runnerEvent(run, new RunnerEventsRequest.Event("decision", "Write", "src/footer.tsx", "allow", "write-sandbox-files", 1,
                List.of(Map.of("action", "file.write", "tool", "Write", "path", "src/footer.tsx")), input,
                new RunnerEventsRequest.Written("src/footer.tsx", content, 120L), null, null, null));

            JsonNode decision = data(0);
            assertThat(stored.getFirst().getActorId()).isEqualTo("write-sandbox-files");
            assertThat(decision.get("facts").get(0).get("path").asText()).isEqualTo("src/footer.tsx");
            assertThat(decision.get("input").asText()).isEqualTo(input);
            assertThat(decision.get("written").get("sha256").asText()).isEqualTo(content);
        }

        @Test
        @DisplayName("les tests : ce que le runner a lancé, leur résultat, et l'empreinte de leur sortie entière")
        void the_tests_keep_the_digest_of_their_output() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("test", "npm test", "Tests passed: `npm test` (4 s).", null, null, 1,
                null, null, null, null, null,
                new RunnerEventsRequest.Test("npm test", true, true, 42, 42, "sha256:" + "1".repeat(64), 5000L)));

            JsonNode test = data(0);
            assertThat(stored.getFirst().getType()).isEqualTo("test.result");
            assertThat(stored.getFirst().getActorKind()).isEqualTo("runner");
            assertThat(test.get("passed").asBoolean()).isTrue();
            assertThat(test.get("passedCount").asInt()).isEqualTo(42);
            assertThat(test.get("output").get("sha256").asText()).isEqualTo("sha256:" + "1".repeat(64));
            assertThat(test.get("output").get("kept").asText()).isEqualTo("runner");
        }

        @Test
        @DisplayName("une moitié de paire de substitution, coupée en route, entre en U+FFFD : la chaîne reste du I-JSON")
        void a_cut_surrogate_enters_as_a_replacement() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("tool", "Bash", "echo \uD83D"));

            assertThat(data(0).get("text").asText()).isEqualTo("echo �");
        }
    }

    @Nested
    @DisplayName("la fin, le sceau")
    class Sealing {

        @Test
        @DisplayName("la fin garde la liste de l'issue, clôt le dossier, pose sa racine et le scelle ; le sceau annonce la mission scellée")
        void the_end_seals_the_file() throws Exception {
            lenient().when(checklist.findByIssueIdOrderByPositionAscIdAsc(55L)).thenReturn(List.of(
                IssueChecklistItem.builder().id(1L).issueId(55L).content("Update the links").done(true).build(),
                IssueChecklistItem.builder().id(2L).issueId(55L).content("Add a test").done(false).build()));
            startAndAct();

            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "## What I did\nThe footer links.", null, null));

            assertThat(data(2).get("kind").asText()).isEqualTo("checklist");
            assertThat(data(2).get("items").get(0).get("done").asBoolean()).isTrue();
            assertThat(stored.getLast().getType()).isEqualTo("mission.ended");
            assertThat(data(3).get("summary").get("sha256").asText())
                .isEqualTo(EvidenceChain.sha256(text("summary").getSalt() + "## What I did\nThe footer links."));
            assertThat(run.getEvidenceRoot()).isEqualTo(stored.getLast().getHash());
            assertThat(seals).hasSize(1);
            assertThat(seals.getFirst().getSeq()).isEqualTo(4);
            assertThat(seals.getFirst().getRoot()).isEqualTo(run.getEvidenceRoot());
            ArgumentCaptor<MissionSealed> sealed = ArgumentCaptor.forClass(MissionSealed.class);
            verify(publisher).publishEvent(sealed.capture());
            // Le témoin écrit aussi la clé qui a scellé la tête (R159, second tour, N6).
            assertThat(sealed.getValue()).extracting(MissionSealed::runId, MissionSealed::root, MissionSealed::seq)
                .containsExactly(100L, run.getEvidenceRoot(), 4);
            assertThat(sealed.getValue().keyId()).isEqualTo(seals.getFirst().getKeyId());
        }

        @Test
        @DisplayName("la fin garde ce que la mission a lu par le serveur MCP : chaque texte du dehors, lu en entier ou vu par son titre")
        void the_end_keeps_what_the_mission_read_from_outside() throws Exception {
            record Read(String getTool, Integer getCalls, String getOrigins) implements DeliveryRunRepository.RunRead {
            }
            StringBuilder many = new StringBuilder("[");
            for (int i = 0; i < MissionEvidenceService.MAX_READS + 2; i++) {
                many.append(i == 0 ? "" : ",").append("{\"key\":\"N-").append(i).append("\",\"from\":\"writtenByAgent\",\"level\":\"titles\"}");
            }
            lenient().when(runRepository.findReads(100L)).thenReturn(List.of(
                new Read("get_issue", 3, "[{\"key\":\"WEB-1\",\"from\":\"imported\",\"level\":\"text\"},"
                    + "{\"key\":\"WEB-2\",\"from\":\"writtenByAgent\",\"level\":\"people\"}]"),
                new Read("list_issues", 1, many.append("]").toString()),
                new Read("brain_search", 2, "not json")));
            startAndAct();

            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));

            JsonNode reads = data(2);
            assertThat(stored.get(2).getType()).isEqualTo("note");
            assertThat(stored.get(2).getActorKind()).isEqualTo("server");
            assertThat(reads.get("kind").asText()).isEqualTo("reads");
            JsonNode issue = reads.get("reads").get(0);
            assertThat(issue.get("tool").asText()).isEqualTo("get_issue");
            assertThat(issue.get("calls").asInt()).isEqualTo(3);
            assertThat(issue.get("outside").get(0).get("level").asText()).isEqualTo("text");
            // Un niveau que ce serveur ne connaît pas compte comme un texte lu en entier.
            assertThat(issue.get("outside").get(1).get("level").asText()).isEqualTo("text");
            JsonNode list = reads.get("reads").get(1);
            assertThat(list.get("outside")).hasSize(MissionEvidenceService.MAX_READS);
            assertThat(list.get("outside").get(0).get("level").asText()).isEqualTo("titles");
            assertThat(list.get("more").asInt()).isEqualTo(2);
            assertThat(reads.get("reads").get(2).get("outside")).isEmpty();
            assertThat(stored.getLast().getType()).isEqualTo("mission.ended");
        }

        @Test
        @DisplayName("un geste après la fin : à la suite de la chaîne, le sceau passe au dernier maillon, un sceau de plus, rien n'est réécrit (R139)")
        void a_gesture_after_the_end_moves_the_seal() {
            startAndAct();
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));
            String sealed = run.getEvidenceRoot();
            String firstHash = stored.getFirst().getHash();

            service.appendAfterEnd(run, "human.decision", new MissionEvidenceService.Actor("person", "ada@taskforce.dev"),
                Map.of("decision", "APPLY", "where", "taskforce"));

            assertThat(run.getEvidenceRoot()).isNotEqualTo(sealed).isEqualTo(stored.getLast().getHash());
            assertThat(stored.getLast().getPrev()).isEqualTo(sealed);
            assertThat(stored.getFirst().getHash()).isEqualTo(firstHash);
            assertThat(seals).extracting(MissionDossierSeal::getSeq).containsExactly(3, 4);
            // Seul le sceau de la fin s'écrit chez le témoin.
            verify(publisher).publishEvent(any(MissionSealed.class));
        }

        @Test
        @DisplayName("sans sceau, un geste s'ajoute sans en poser un (mission encore en cours)")
        void a_gesture_during_the_mission_seals_nothing() {
            startAndAct();

            service.appendAfterEnd(run, "action.result", MissionEvidenceService.Actor.SERVER, Map.of("kind", "correction"));

            assertThat(run.getEvidenceRoot()).isNull();
            assertThat(seals).isEmpty();
            verify(publisher, never()).publishEvent(any());
        }

        @Test
        @DisplayName("R159 troisième tour, c-f : sa mission supprimée, le sceau tardif verrouille le dossier avant de chercher un sceau, ne dit pas qu'elle a fini, et la ligne Seal du Markdown dit le retard")
        void a_late_seal_of_a_deleted_mission_says_only_what_is_known() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            lenient().when(runRepository.findByIdForUpdate(100L)).thenReturn(Optional.empty());
            run.setIssue(null);
            List<String> calls = new ArrayList<>();
            lenient().when(dossiers.findByIdForUpdate(100L)).thenAnswer(inv -> {
                calls.add("lock");
                return Optional.ofNullable(rows.get(100L));
            });
            lenient().when(sealRepository.findTopByRunIdOrderBySeqDesc(100L)).thenAnswer(inv -> {
                calls.add("sealed?");
                return seals.isEmpty() ? Optional.empty() : Optional.of(seals.getLast());
            });

            assertThat(service.sealLate(100L)).isTrue();

            // Deux serveurs qui démarrent ensemble : le second attend le verrou, puis trouve le sceau du premier.
            assertThat(calls).startsWith("lock", "sealed?");
            assertThat(data(stored.size() - 1).get("text").asText()).startsWith("TaskForce sealed this record late, on ")
                .contains(", after its mission was deleted: ").doesNotContain("had ended");
            assertThat(seals.getLast().isLate()).isTrue();
            assertThat(service.dossierMarkdown(100L).orElseThrow())
                .contains("- Seal: event " + seals.getLast().getSeq() + ", signed late by key `")
                .contains(": a late seal proves the chain as it was on that date, not what happened before.");
        }

        @Test
        @DisplayName("R159 de #551, quatrième tour, d-e : un dossier scellé tard sort du passage du témoin, et sa note dit qu'aucun commentaire n'est écrit pour lui")
        void a_late_seal_leaves_the_witness_pass() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            lenient().when(runRepository.findByIdForUpdate(100L)).thenReturn(Optional.of(run));
            lenient().when(dossiers.findByIdForUpdate(100L)).thenAnswer(inv -> Optional.ofNullable(rows.get(100L)));
            lenient().when(sealRepository.findTopByRunIdOrderBySeqDesc(100L))
                .thenAnswer(inv -> seals.isEmpty() ? Optional.empty() : Optional.of(seals.getLast()));

            assertThat(service.sealLate(100L)).isTrue();

            assertThat(data(stored.size() - 1).get("text").asText()).contains(", after its mission had ended: ")
                .endsWith(" No comment is written in a pull request for it.");
            assertThat(seals.getLast().isLate()).isTrue();
            // Aucun témoin par décision : le passage régulier ne le relit plus.
            verify(dossiers).markWitnessed(100L);
            verify(publisher, never()).publishEvent(any(MissionSealed.class));
        }
    }

    @Nested
    @DisplayName("l'export")
    class Export {

        @Test
        @DisplayName("l'en-tête vient de la chaîne ; le paquet de règles, les textes et le sceau partent avec le dossier")
        void the_file_carries_everything() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            service.runnerEvent(run, new RunnerEventsRequest.Event("agent", null, "Claude Code 2.1.300", null, null, 1, null, null,
                null, null, new RunnerEventsRequest.Agent("2.1.300", "claude-sonnet-5-20261001", null, "anthropic"), null));
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));

            JsonNode file = file();

            assertThat(file.get("format").asText()).isEqualTo("taskforce-evidence/1");
            assertThat(file.get("mission").get("id").asLong()).isEqualTo(100L);
            assertThat(file.get("mission").get("workspace").asText()).isEqualTo("acme");
            assertThat(file.get("mission").get("agent").get("model").asText()).isEqualTo("claude-sonnet-5-20261001");
            assertThat(file.get("mission").get("agent").get("version").asText()).isEqualTo("2.1.300");
            assertThat(file.get("rules").get("digest").asText()).isEqualTo(com.taskforce.tf_api.core.harness.rules.RulesDigest.of(file.get("rules")))
                .isEqualTo(file.get("mission").get("rules").get("digest").asText());
            assertThat(file.get("mission").get("requestedBy").asText()).matches(PERSON);
            assertThat(file.get("mission").get("runnerFacts").asText()).isEqualTo("agent-machine");
            // Chaque texte part avec son sel : l'empreinte que la chaîne porte est le SHA-256 du sel suivi du texte (R159, M6).
            String title = file.get("events").get(0).get("data").get("request").get("title").get("sha256").asText();
            JsonNode kept = file.get("texts").get(title);
            assertThat(kept.get("text").asText()).isEqualTo("Fix the footer");
            assertThat(EvidenceChain.sha256(kept.get("salt").asText() + kept.get("text").asText())).isEqualTo(title);
            List<ObjectNode> events = new ArrayList<>();
            file.get("events").forEach(e -> events.add((ObjectNode) e));
            assertThat(EvidenceChain.firstBrokenLink(events)).isEqualTo(-1);
            EvidenceSeal.Opened seal = EvidenceSeal.open(file.get("seal"));
            assertThat(seal.valid()).isTrue();
            assertThat(seal.statement().get("predicate").get("root").asText()).isEqualTo(file.get("root").asText());
            assertThat(CanonicalJson.of(seal.statement().get("predicate").get("mission"))).isEqualTo(CanonicalJson.of(file.get("mission")));
            assertThat(service.envelope(100L).orElseThrow()).contains("\"payloadType\" : \"application/vnd.in-toto+json\"");
        }

        @Test
        @DisplayName("l'export ne lit ni la mission ni son issue : il se fait encore quand elles n'existent plus")
        void the_export_needs_neither_the_mission_nor_its_issue() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));
            lenient().when(runRepository.findByIdForUpdate(100L)).thenReturn(Optional.empty());
            run.setIssue(null);

            JsonNode file = file();

            assertThat(file.get("mission").get("issue").asText()).isEqualTo("WEB-12");
            assertThat(EvidenceSeal.open(file.get("seal")).valid()).isTrue();
            // Le départ, une note par personne (Ada qui délègue, Bob qui a écrit l'issue), la fin.
            assertThat(service.dossierMarkdown(100L).orElseThrow()).contains("# Evidence of mission 100: WEB-12")
                .contains("- Seal: event 4, signed by key `sha256:");
        }

        @Test
        @DisplayName("un dossier d'avant la 1.18 : ce que la chaîne ne couvre pas vient de sa ligne, sauf qui a délégué")
        void an_older_dossier_takes_the_rest_from_its_row() throws Exception {
            startAndAct();

            JsonNode mission = file().get("mission");

            assertThat(mission.get("id").asLong()).isEqualTo(100L);
            assertThat(mission.get("workspace").asText()).isEqualTo("acme");
            assertThat(mission.get("issue").asText()).isEqualTo("WEB-12");
            // R159, M6 : pas de courriel lu dans la ligne de la personne, qui changerait avec elle et casserait le sceau.
            assertThat(mission.get("requestedBy").isNull()).isTrue();
            assertThat(service.dossierMarkdown(100L).orElseThrow()).contains("- Requested by: not in the chain");
        }

        @Test
        @DisplayName("R159 de #551, troisième tour (v-j, relecture de #552) : le Markdown d'un dossier d'avant la 1.18 masque aussi un courriel aux lettres non ASCII")
        void the_markdown_hides_emails_beyond_ascii() throws Exception {
            startAndAct();
            service.append(run, "human.decision", new MissionEvidenceService.Actor("person", "zoé.müller@bücher.example"),
                Map.of("decision", "ALLOWED"));
            service.append(run, "human.decision", new MissionEvidenceService.Actor("person", "ada@taskforce.dev"),
                Map.of("decision", "ALLOWED"));

            assertThat(service.legacy(100L)).isTrue();
            String md = service.dossierMarkdown(100L).orElseThrow();
            assertThat(md).doesNotContain("zoé").doesNotContain("müller").doesNotContain("bücher").doesNotContain("ada@taskforce.dev");
            assertThat(md.split("\\(email hidden\\)", -1)).hasSizeGreaterThanOrEqualTo(3);
        }

        @Test
        @DisplayName("R159, M6 : un dossier d'avant la 1.18, scellé, se vérifie encore après la purge de la personne qui a délégué")
        void an_older_sealed_dossier_still_checks_after_the_delegator_is_purged() throws Exception {
            startAndAct();
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));
            rows.get(100L).setDelegatedBy(null);

            JsonNode file = file();

            EvidenceSeal.Opened seal = EvidenceSeal.open(file.get("seal"));
            assertThat(CanonicalJson.of(seal.statement().get("predicate").get("mission"))).isEqualTo(CanonicalJson.of(file.get("mission")));
        }

        @Test
        @DisplayName("un texte s'efface avec son sel : son empreinte reste, la chaîne tient, l'effacement entre au dossier, qui se scelle de nouveau")
        void a_text_is_erased_without_breaking_the_chain() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));
            String title = text("title").getHash();

            service.eraseText(100L, title, ada);

            JsonNode file = file();
            assertThat(file.get("texts").has(title)).isFalse();
            assertThat(text("title").getBody()).isNull();
            assertThat(text("title").getSalt()).isNull();
            assertThat(stored.getLast().getType()).isEqualTo("human.decision");
            assertThat(stored.getLast().getActorId()).isEqualTo(persons.get(7L).getPerson());
            assertThat(data(stored.size() - 1).get("kind").asText()).isEqualTo("erased");
            assertThat(data(stored.size() - 1).get("text").asText()).isEqualTo(title);
            List<ObjectNode> events = new ArrayList<>();
            file.get("events").forEach(e -> events.add((ObjectNode) e));
            assertThat(EvidenceChain.firstBrokenLink(events)).isEqualTo(-1);
            assertThat(EvidenceSeal.open(file.get("seal")).statement().get("predicate").get("seq").asInt()).isEqualTo(stored.size());
            assertThatThrownBy(() -> service.eraseText(100L, title, ada)).isInstanceOf(BusinessException.class);
        }

        @Test
        @DisplayName("l'export se vérifie par recalcul, et une donnée changée en base se voit, au bon endroit")
        void the_export_checks_and_a_change_shows() {
            startAndAct();
            assertThat(EvidenceChain.firstBrokenLink(service.events(100L))).isEqualTo(-1);

            DeliveryRunEvidence second = stored.get(1);
            stored.set(1, DeliveryRunEvidence.builder().runId(100L).seq(2).at(second.getAt()).type(second.getType())
                .actorKind(second.getActorKind()).actorId(second.getActorId())
                .data(second.getData().replace("allow", "deny")).prev(second.getPrev()).hash(second.getHash()).build());

            assertThat(EvidenceChain.firstBrokenLink(service.events(100L))).isEqualTo(1);
            assertThat(service.dossierMarkdown(100L).orElseThrow()).contains("BROKEN at event 2");
        }

        @Test
        @DisplayName("un run sans dossier (v1, autre fournisseur) n'a ni export ni clôture")
        void no_evidence_no_file() {
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));

            assertThat(stored).isEmpty();
            assertThat(run.getEvidenceRoot()).isNull();
            assertThat(service.dossierJson(100L)).isEmpty();
            assertThat(service.dossierMarkdown(100L)).isEmpty();
            assertThat(service.envelope(100L)).isEmpty();
        }
    }

    @Nested
    @DisplayName("les personnes, par un identifiant opaque (R159, M6)")
    class People {

        @Test
        @DisplayName("une personne qui agit entre par son identifiant ; la première fois dans un dossier, une note la présente")
        void a_person_who_acts_is_introduced_once() throws Exception {
            startAndAct();
            User linus = User.builder().id(8L).email("linus@taskforce.dev").displayName("Linus").build();

            MissionEvidenceService.Actor first = service.person(run, linus);
            MissionEvidenceService.Actor again = service.person(run, linus);

            assertThat(first.kind()).isEqualTo("person");
            assertThat(first.id()).matches(PERSON).isEqualTo(again.id());
            assertThat(stored).hasSize(3);
            assertThat(data(2).get("kind").asText()).isEqualTo("person");
            assertThat(data(2).get("person").asText()).isEqualTo(first.id());
            assertThat(stored.get(2).getData()).doesNotContain("linus").doesNotContain("Linus");
            assertThat(texts).extracting(MissionDossierText::getPerson).containsOnly(first.id());
            assertThat(service.person(run, null)).isEqualTo(new MissionEvidenceService.Actor("person", "unknown"));
        }

        @Test
        @DisplayName("deux personnes de même nom ne partagent pas leur texte : chacune s'efface seule")
        void two_people_with_the_same_name_keep_their_own_text() {
            startAndAct();

            service.person(run, User.builder().id(8L).email("linus@taskforce.dev").displayName("Linus").build());
            service.person(run, User.builder().id(9L).email("linus@example.com").displayName("Linus").build());

            assertThat(texts).filteredOn(t -> "name".equals(t.getKind())).extracting(MissionDossierText::getPerson)
                .containsExactly(persons.get(8L).getPerson(), persons.get(9L).getPerson());
        }

        @Test
        @DisplayName("le compte purgé : son courriel et son nom s'effacent de chaque dossier, la chaîne tient, le dossier se scelle de nouveau")
        void a_purged_account_is_forgotten() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));
            String adaId = persons.get(7L).getPerson();
            int sealsBefore = seals.size();
            assertThat(file().toString()).contains("ada@taskforce.dev");

            assertThat(service.forgetPerson(7L)).isEqualTo(1);

            JsonNode file = file();
            assertThat(file.toString()).doesNotContain("ada@taskforce.dev").doesNotContain("Ada Lovelace").contains("bob@taskforce.dev");
            assertThat(texts).filteredOn(t -> adaId.equals(t.getPerson())).hasSize(2)
                .allMatch(t -> t.getBody() == null && t.getSalt() == null && t.getErasedAt() != null);
            JsonNode erased = data(stored.size() - 1);
            assertThat(erased.get("kind").asText()).isEqualTo("erased");
            assertThat(erased.get("person").asText()).isEqualTo(adaId);
            assertThat(erased.get("reason").asText()).isEqualTo("account-deleted");
            assertThat(erased.get("texts")).hasSize(2);
            List<ObjectNode> events = new ArrayList<>();
            file.get("events").forEach(e -> events.add((ObjectNode) e));
            assertThat(EvidenceChain.firstBrokenLink(events)).isEqualTo(-1);
            assertThat(seals).hasSize(sealsBefore + 1);
            assertThat(EvidenceSeal.open(file.get("seal")).valid()).isTrue();
            // Plus rien ne relie la personne à son identifiant ; qui n'est pas connu n'a rien à oublier.
            assertThat(persons).doesNotContainKey(7L);
            assertThat(service.forgetPerson(7L)).isZero();
            assertThat(service.forgetPerson(null)).isZero();
        }

        @Test
        @DisplayName("le compte purgé : les mots de ses notes s'effacent aussi, la note reste, et celles des autres ne changent pas")
        void the_words_of_a_purged_account_are_erased() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));
            User ada = run.getStartedBy();
            User linus = User.builder().id(9L).email("linus@taskforce.dev").displayName("Linus").build();
            int mine = service.note(100L, ada, new java.util.LinkedHashMap<>(Map.of("kind", "remark", "on", Map.of("event", 1))), "My own words").orElseThrow();
            service.note(100L, linus, new java.util.LinkedHashMap<>(Map.of("kind", "remark", "on", Map.of("event", 1))), "Words of another").orElseThrow();

            assertThat(service.forgetPerson(7L)).isEqualTo(1);

            JsonNode file = file();
            assertThat(file.toString()).doesNotContain("My own words").contains("Words of another");
            JsonNode kept = file.get("events").get(mine - 1).get("data");
            assertThat(kept.get("kind").asText()).isEqualTo("remark");
            assertThat(data(stored.size() - 1).get("texts")).extracting(JsonNode::asText).contains(kept.get("text").get("sha256").asText());
        }

        @Test
        @DisplayName("R159 troisième tour, c-g : le login GitHub de qui a fusionné s'efface avec le compte dont TaskForce le connaît, quelle que soit la casse")
        void the_merge_login_is_erased_with_the_account() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));
            service.appendAfterEnd(run, "human.decision", new MissionEvidenceService.Actor("person", "github"),
                Map.of("decision", "MERGE", "where", "github", "by", service.text(run, "login", "Ada-GH")));
            lenient().when(textRepository.findByKindAndBodyIgnoreCase(anyString(), anyString()))
                .thenAnswer(inv -> texts.stream().filter(t -> t.getKind().equals(inv.getArgument(0)) && t.getBody() != null
                    && t.getBody().equalsIgnoreCase(inv.getArgument(1))).toList());
            MissionDossierText login = text("login");
            assertThat(file().toString()).contains("Ada-GH");

            assertThat(service.forgetPerson(7L, List.of(" ada-gh ", "ADA-GH"))).isEqualTo(1);

            assertThat(login.getBody()).isNull();
            assertThat(login.getSalt()).isNull();
            assertThat(login.getErasedAt()).isNotNull();
            assertThat(file().toString()).doesNotContain("Ada-GH");
            assertThat(data(stored.size() - 1).get("texts")).extracting(JsonNode::asText).contains(login.getHash());
        }

        @Test
        @DisplayName("R159 troisième tour, c-g : un dossier où la personne n'est que le login qui a fusionné : la note ne nomme aucun identifiant")
        void a_dossier_that_only_knows_the_login_names_no_id() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));
            service.appendAfterEnd(run, "human.decision", new MissionEvidenceService.Actor("person", "github"),
                Map.of("decision", "MERGE", "where", "github", "by", service.text(run, "login", "linus-gh")));
            lenient().when(textRepository.findByKindAndBodyIgnoreCase(anyString(), anyString()))
                .thenAnswer(inv -> texts.stream().filter(t -> t.getKind().equals(inv.getArgument(0)) && t.getBody() != null
                    && t.getBody().equalsIgnoreCase(inv.getArgument(1))).toList());

            // Linus n'a jamais été présenté dans ce dossier : seul son login y est.
            assertThat(service.forgetPerson(9L, List.of("linus-gh"))).isEqualTo(1);

            JsonNode erased = data(stored.size() - 1);
            assertThat(erased.get("kind").asText()).isEqualTo("erased");
            assertThat(erased.has("person")).isFalse();
            assertThat(erased.get("texts")).extracting(JsonNode::asText).containsExactly(text("login").getHash());
        }
    }

    @Test
    @DisplayName("chaque événement porte l'empreinte du précédent, la chaîne part de l'empreinte nulle")
    void events_are_chained() {
        startAndAct();

        assertThat(stored).extracting(DeliveryRunEvidence::getSeq).containsExactly(1, 2);
        assertThat(stored.get(0).getPrev()).isEqualTo(EvidenceChain.ZERO_HASH);
        assertThat(stored.get(1).getPrev()).isEqualTo(stored.get(0).getHash());
        assertThat(stored.get(1).getData()).isEqualTo("{\"effect\":\"allow\",\"text\":\"src/app.ts\",\"tool\":\"Read\"}");
        assertThat(rows).containsKey(100L);
    }

    @Test
    @DisplayName("l'agent qui coche une ligne de la liste le déclare, au dossier de sa mission")
    void the_agent_declares_what_it_checks() throws Exception {
        startAndAct();

        service.checked(run, IssueChecklistItem.builder().id(1L).issueId(55L).content("Update the links").done(true).build());

        assertThat(stored.getLast().getActorKind()).isEqualTo("agent");
        assertThat(data(2).get("kind").asText()).isEqualTo("checklist.checked");
        assertThat(data(2).get("done").asBoolean()).isTrue();
    }

    @Test
    @DisplayName("le temps de cycle se lit dans la chaîne : la mission, et l'attente d'une personne demande par demande")
    void cycle_time_comes_from_the_chain() {
        List<ObjectNode> events = List.of(
            event("2026-10-28T10:00:00.000Z", "mission.started", Map.of()),
            event("2026-10-28T10:01:00.000Z", "action.decided", Map.of("approval", 9, "effect", "ask")),
            event("2026-10-28T10:03:30.000Z", "human.decision", Map.of("approval", 9, "decision", "ALLOWED")),
            event("2026-10-28T10:04:00.000Z", "action.decided", Map.of("approval", 10, "effect", "ask")),
            event("2026-10-28T10:14:00.000Z", "action.decided", Map.of("approval", 10, "effect", "deny")),
            event("2026-10-28T10:20:05.000Z", "mission.ended", Map.of("status", "DONE")));

        assertThat(MissionEvidenceService.durations(events))
            .isEqualTo("mission 20 min 5 s; waiting for a person 12 min 30 s (2 requests)");
    }

    private static ObjectNode event(String at, String type, Map<String, ?> data) {
        ObjectNode e = JSON.createObjectNode();
        e.put("at", at);
        e.put("type", type);
        e.set("data", JSON.valueToTree(data));
        return e;
    }

    @Test
    @DisplayName("plein, le dossier le dit par un dernier événement, puis ne garde plus rien")
    void a_full_file_says_so() {
        rows.put(100L, MissionDossier.builder().runId(100L).build());
        stored.add(DeliveryRunEvidence.builder().runId(100L).seq(MissionEvidenceService.MAX_EVENTS - 1).at("2026-10-28T10:00:00.000Z")
            .type("note").actorKind("agent").actorId("claude-code").data("{}").prev(EvidenceChain.ZERO_HASH)
            .hash("sha256:" + "b".repeat(64)).build());

        Optional<String> limit = service.append(run, "note", new MissionEvidenceService.Actor("agent", "claude-code"), Map.of("text", "x"));
        Optional<String> after = service.append(run, "note", new MissionEvidenceService.Actor("agent", "claude-code"), Map.of("text", "y"));

        assertThat(limit).isPresent();
        assertThat(stored.getLast().getType()).isEqualTo(MissionEvidenceService.LIMIT_REACHED);
        assertThat(stored.getLast().getActorKind()).isEqualTo("server");
        assertThat(after).isEmpty();
        assertThat(stored).hasSize(2);
    }

    @Test
    @DisplayName("R159 de #552, relecture du neuvième tour, B : sous le verrou du dossier, rien après une note écrite du témoin")
    void nothing_after_a_written_witness_note() {
        startAndAct();
        lenient().when(repository.existsWrittenWitnessNote(100L)).thenAnswer(inv -> stored.stream().anyMatch(e -> "note".equals(e.getType())
            && e.getData().contains("\"kind\":\"witness\"") && e.getData().contains("\"written\":true")));
        Map<String, Object> retry = Map.of("kind", "witness", "written", false, "retrying", true, "reason", "GitHub can't be reached.");
        Map<String, Object> written = Map.of("kind", "witness", "written", true, "comment", "https://github.com/acme/website/pull/212#issuecomment-1");

        assertThat(service.appendWitness(100L, retry)).isPresent();
        assertThat(service.appendWitness(100L, written)).isPresent();
        // La tâche de fin retardée retrouve le commentaire du passage : ni une seconde note écrite, ni rien après elle.
        assertThat(service.appendWitness(100L, written)).isEmpty();
        assertThat(service.appendWitness(100L, retry)).isEmpty();

        // Deux témoins à la fois s'attendent sous ces verrous : MissionWitnessIntegrationTest, contre Postgres.
        assertThat(stored.stream().filter(e -> e.getData().contains("\"kind\":\"witness\""))).hasSize(2);
    }

    @Nested
    @DisplayName("le web et les sources (ADR-032)")
    class TheWeb {

        private RulesBundle floor2() {
            return new RulesBundle("taskforce-rules/1", "acme", 12L, 3, DIGEST, null, List.of(), null,
                List.of(new RulesBundle.Layer("project", "12", 3, "sha256:" + "b".repeat(64))), 2);
        }

        @Test
        @DisplayName("mission.started garde les sources fournies : une adresse de la tâche telle quelle, une source de l'espace avec qui l'a donnée et quand")
        void the_start_keeps_the_provided_sources() throws Exception {
            User bob = User.builder().id(8L).email("bob@taskforce.dev").build();
            service.open(run, rules(), "tf-runner-ada", Map.of(), List.of(
                new MissionSources.Source("https://github.com/acme/lib/issues/42", MissionSources.TASK, null, null),
                new MissionSources.Source("https://docs.spring.io/spring-boot/", MissionSources.WORKSPACE, bob,
                    LocalDateTime.of(2026, 12, 6, 9, 0))));

            JsonNode sources = data(0).get("sources");
            assertThat(sources).hasSize(2);
            // Une adresse de la tâche : elle seule, d'où elle vient, et personne.
            assertThat(sources.get(0).get("url").asText()).isEqualTo("https://github.com/acme/lib/issues/42");
            assertThat(sources.get(0).get("from").asText()).isEqualTo("task");
            assertThat(sources.get(0).size()).isEqualTo(2);
            assertThat(sources.get(1).get("from").asText()).isEqualTo("workspace");
            // Qui l'a donnée, par son identifiant opaque, comme toute personne du dossier ; son courriel n'y entre pas.
            assertThat(sources.get(1).get("by").asText()).isEqualTo(persons.get(8L).getPerson());
            assertThat(sources.get(1).get("at").asText()).isEqualTo("2026-12-06T09:00:00.000Z");
            assertThat(stored.getFirst().getData()).doesNotContain("@taskforce.dev");
        }

        @Test
        @DisplayName("une mission que TaskForce n'a pas donnée avec ses sources n'en porte pas")
        void without_sources_the_start_has_none() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of());

            assertThat(data(0).has("sources")).isFalse();
        }

        @Test
        @DisplayName("une lecture entre au dossier à son résultat : ce qui est parti, sa source, ce que l'outil en dit, l'empreinte de ce que l'agent a reçu")
        void a_read_keeps_what_left_and_what_came_back() throws Exception {
            String input = "sha256:" + "e".repeat(64);
            String got = "sha256:" + "c".repeat(64);
            boolean kept = service.runnerEvent(run, new RunnerEventsRequest.Event("read", "WebFetch",
                "https://docs.spring.io/spring-boot/x", null, null, 1, null, input, null, null, null, null,
                new RunnerEventsRequest.WebRead("web.fetch", "https://docs.spring.io/spring-boot/x", null, "provided", true, 200, "OK",
                    "text/html; charset=utf-8", 12345L, 34567L, "https://docs.spring.io/spring-boot/x/", 812L, null,
                    new RunnerEventsRequest.WebReadReceived(got, 12400, 12800), "2026-12-06T10:43:00.000Z")));

            assertThat(kept).isTrue();
            assertThat(stored.getFirst().getType()).isEqualTo("action.result");
            assertThat(stored.getFirst().getActorKind()).isEqualTo("agent");
            JsonNode read = data(0);
            assertThat(read.get("kind").asText()).isEqualTo("read");
            assertThat(read.get("tool").asText()).isEqualTo("WebFetch");
            assertThat(read.get("input").asText()).isEqualTo(input);
            assertThat(read.get("action").asText()).isEqualTo("web.fetch");
            assertThat(read.get("url").asText()).isEqualTo("https://docs.spring.io/spring-boot/x");
            assertThat(read.get("source").asText()).isEqualTo("provided");
            assertThat(read.get("ok").asBoolean()).isTrue();
            assertThat(read.get("status").asInt()).isEqualTo(200);
            assertThat(read.get("contentType").asText()).isEqualTo("text/html; charset=utf-8");
            assertThat(read.get("pageChars").asLong()).isEqualTo(12345L);
            assertThat(read.get("bytes").asLong()).isEqualTo(34567L);
            assertThat(read.get("finalUrl").asText()).isEqualTo("https://docs.spring.io/spring-boot/x/");
            assertThat(read.get("durationMs").asLong()).isEqualTo(812L);
            assertThat(read.get("received").get("sha256").asText()).isEqualTo(got);
            assertThat(read.get("received").get("chars").asLong()).isEqualTo(12400L);
            assertThat(read.get("readAt").asText()).isEqualTo("2026-12-06T10:43:00.000Z");
        }

        @Test
        @DisplayName("le résultat d'une commande sortie de la copie entre au seul dossier, avec l'empreinte de son entrée")
        void a_command_output_keeps_its_input() throws Exception {
            String input = "sha256:" + "4".repeat(64);
            boolean kept = service.runnerEvent(run, new RunnerEventsRequest.Event("output", "Bash",
                "The agent got the output of a command that left the copy.", null, null, 1, null, input, null, null, null, null, null));

            assertThat(kept).isTrue();
            assertThat(stored.getFirst().getType()).isEqualTo("action.result");
            assertThat(stored.getFirst().getActorKind()).isEqualTo("agent");
            JsonNode output = data(0);
            assertThat(output.get("kind").asText()).isEqualTo("output");
            assertThat(output.get("tool").asText()).isEqualTo("Bash");
            assertThat(output.get("input").asText()).isEqualTo(input);
            assertThat(output.get("text").asText()).isEqualTo("The agent got the output of a command that left the copy.");
        }

        @Test
        @DisplayName("une recherche garde sa requête et les adresses trouvées")
        void a_search_keeps_its_query_and_what_it_found() throws Exception {
            service.runnerEvent(run, new RunnerEventsRequest.Event("read", "WebSearch", "spring boot 4 jackson", null, null, 1, null,
                null, null, null, null, null,
                new RunnerEventsRequest.WebRead("web.search", null, "spring boot 4 jackson", null, true, null, null, null, null, null,
                    null, null, List.of("https://docs.spring.io/a", "https://github.com/b"),
                    new RunnerEventsRequest.WebReadReceived("sha256:" + "d".repeat(64), 900, 900), null)));

            JsonNode read = data(0);
            assertThat(read.get("query").asText()).isEqualTo("spring boot 4 jackson");
            assertThat(read.get("results")).extracting(JsonNode::asText).containsExactly("https://docs.spring.io/a", "https://github.com/b");
            assertThat(read.has("url")).isFalse();
            assertThat(read.has("readAt")).isFalse();
        }

        @Test
        @DisplayName("un dossier jugé par le socle 2 est au format 2 : l'export et le sceau le nomment, la tête et le témoin ne changent pas")
        void a_record_of_floor_2_is_of_the_second_format() throws Exception {
            service.open(run, floor2(), "tf-runner-ada", Map.of(), List.of());
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));

            JsonNode file = file();
            assertThat(file.get("format").asText()).isEqualTo("taskforce-evidence/2");
            assertThat(file.get("rules").get("floor").asInt()).isEqualTo(2);
            EvidenceSeal.Opened opened = EvidenceSeal.open(file.get("seal"));
            assertThat(opened.valid()).as(opened.reason()).isTrue();
            assertThat(opened.statement().get("predicateType").asText())
                .isEqualTo("https://taskforce-project.fr/contracts/taskforce-evidence/2");
            assertThat(opened.statement().get("predicate").get("format").asText()).isEqualTo("taskforce-evidence/2");
            // La tête de la chaîne ne dépend pas du format : le sujet du sceau, la racine de l'export, celle de la mission et ce
            // que le témoin écrit dans la pull request sont la même.
            String root = file.get("root").asText();
            assertThat(root).isEqualTo(stored.getLast().getHash()).isEqualTo(run.getEvidenceRoot());
            assertThat(opened.statement().get("subject").get(0).get("digest").get("sha256").asText())
                .isEqualTo(root.substring("sha256:".length()));
            assertThat(EvidenceChain.firstBrokenLink(service.events(100L))).isEqualTo(-1);
            ArgumentCaptor<MissionSealed> sealed = ArgumentCaptor.forClass(MissionSealed.class);
            verify(publisher).publishEvent(sealed.capture());
            assertThat(sealed.getValue().root()).isEqualTo(root);
        }

        @Test
        @DisplayName("un dossier d'un paquet qui ne nomme pas son socle reste au premier format, et son sceau aussi")
        void a_record_without_a_floor_stays_of_the_first_format() throws Exception {
            service.open(run, rules(), "tf-runner-ada", Map.of(), List.of());
            service.end(run, new DeliveryPoll(DeliveryRunStatus.DONE, "done", null, null));

            JsonNode file = file();
            assertThat(file.get("format").asText()).isEqualTo("taskforce-evidence/1");
            assertThat(EvidenceSeal.open(file.get("seal")).statement().get("predicateType").asText())
                .isEqualTo(EvidenceSeal.PREDICATE_TYPE);
        }
    }
}
