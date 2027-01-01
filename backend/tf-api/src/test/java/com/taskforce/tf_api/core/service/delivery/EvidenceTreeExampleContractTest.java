package com.taskforce.tf_api.core.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.CALLS_REAL_METHODS;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.StreamSupport;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.dto.request.MissionNoteRequest;
import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.dto.request.RunnerResultRequest;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.harness.evidence.CanonicalJson;
import com.taskforce.tf_api.core.harness.evidence.EvidenceChain;
import com.taskforce.tf_api.core.harness.rules.RulesEngine;
import com.taskforce.tf_api.core.model.MissionDossier;
import com.taskforce.tf_api.core.model.MissionDossierSeal;

/**
 * L'exemple de l'arbre du travail, {@code contracts/evidence/example-mission-tree.json} : le dossier d'une mission où l'agent
 * lance deux sous-agents en parallèle, dont l'un en lance un troisième, puis un quatrième qui échoue ; une question à une personne, un refus, des essais qui
 * échouent puis passent, puis une note, une épingle et un retrait après la fin. Écrit par le vrai service, comme les autres
 * exemples ({@link EvidenceExampleContractTest}) : {@link #a_fresh_mission_with_sub_agents_holds} en écrit un neuf dans
 * {@code target/example-mission-tree.json}, de quoi le refaire quand le contrat change.
 */
@DisplayName("L'exemple de l'arbre du travail (contracts/evidence/example-mission-tree.json)")
class EvidenceTreeExampleContractTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    @DisplayName("l'exemple tient, et porte l'arbre : quatre sous-agents, l'un lancé par un autre, un en échec, chacun avec son début et sa fin")
    void the_example_holds_and_carries_the_tree() throws Exception {
        JsonNode file = EvidenceExampleContractTest.example("example-mission-tree.json");

        EvidenceExampleContractTest.holds(file);
        carriesTheTree(file);
    }

    @Test
    @DisplayName("une mission neuve avec des sous-agents exporte un dossier qui tient (et refait l'exemple dans target/)")
    void a_fresh_mission_with_sub_agents_holds() throws Exception {
        String file = new Tree().play();
        Path out = Path.of("target", "example-mission-tree.json");
        Files.createDirectories(out.getParent());
        Files.writeString(out, file, StandardCharsets.UTF_8);

        EvidenceExampleContractTest.holds(JSON.readTree(file));
        carriesTheTree(JSON.readTree(file));
    }

    private static void carriesTheTree(JsonNode file) {
        List<JsonNode> events = StreamSupport.stream(file.get("events").spliterator(), false).toList();
        List<JsonNode> started = of(events, "agent.started");
        assertThat(started).extracting(e -> e.get("data").get("agent").asInt()).containsExactly(1, 2, 3, 4);
        assertThat(started).extracting(e -> e.get("data").path("parent").asInt(0)).containsExactly(0, 0, 1, 0);
        assertThat(of(events, "agent.ended")).extracting(e -> e.get("data").get("agent").asInt()).containsExactlyInAnyOrder(1, 2, 3, 4);
        // Un jeton que Claude Code n'a pas dit est absent, jamais zéro.
        JsonNode third = of(events, "agent.ended").stream().filter(e -> e.get("data").get("agent").asInt() == 3).findFirst().orElseThrow();
        assertThat(third.get("data").get("tokens").has("output")).isFalse();
        // Pourquoi le quatrième a échoué est à côté de la chaîne, qui n'en porte que l'empreinte : ce texte s'efface.
        JsonNode why = of(events, "agent.ended").getLast().get("data").get("text");
        assertThat(why.get("chars").asInt()).isPositive();
        assertThat(file.get("texts").get(why.get("sha256").asText()).toString()).contains("529 Overloaded");
        assertThat(file.get("events").toString()).doesNotContain("terminated early");
        // Un même numéro relie la demande, son jugement, la question à la personne et le résultat.
        int asked = events.stream().filter(e -> e.get("data").path("approval").isInt() && "action.decided".equals(e.get("type").asText()))
            .findFirst().orElseThrow().get("data").get("call").asInt();
        assertThat(events.stream().filter(e -> e.get("data").path("call").asInt() == asked).map(e -> e.get("type").asText()))
            .containsExactly("action.requested", "action.decided", "action.decided", "action.result", "action.result");
        // Un appel refusé garde le refus que l'agent a reçu : son jugement dit qu'il n'a pas tourné.
        int refused = events.stream().filter(e -> "no-agent-scripts".equals(e.get("actor").path("id").asText())).findFirst().orElseThrow()
            .get("data").get("call").asInt();
        assertThat(events.stream().filter(e -> e.get("data").path("call").asInt() == refused).map(e -> e.get("type").asText()))
            .containsExactly("action.requested", "action.decided", "action.result");
        assertThat(of(events, "mission.ended").getFirst().get("data").get("usage").get("from").asText()).isEqualTo("claude-code");
        // Les gestes d'après la fin, sous un nouveau sceau.
        assertThat(events.reversed().stream().limit(4).map(e -> e.get("data").path("kind").asText()))
            .containsExactly("withdrawn", "remark", "pin", "remark");
    }

    private static List<JsonNode> of(List<JsonNode> events, String type) {
        return events.stream().filter(e -> type.equals(e.get("type").asText())).toList();
    }

    /** La mission, jouée contre le vrai service sur une horloge écrite d'avance : ses durées et ses heures vont ensemble. */
    private static final class Tree {
        private static final Instant START = Instant.parse("2026-11-22T08:05:00Z");
        private static final String FOOTER = "src/components/footer.tsx";
        private static final String FOOTER_TEST = "src/components/footer.test.tsx";
        private static final String VITEST = "npx vitest run src/components/footer.test.tsx";
        private static final String PAGE = "https://docs.example.com/footer";
        private static final String SONNET = "claude-sonnet-5-20261001";
        private static final String HAIKU = "claude-haiku-5-20261001";

        private final EvidenceExampleContractTest.Scripted scripted = new EvidenceExampleContractTest.Scripted().prepare();
        private final MissionEvidenceService service = scripted.service;
        private Instant now = START;
        private int n;
        /** Un sous-agent a lu le web : chaque action qui suit porte ce que la mission a en main (ADR-032). */
        private boolean read;

        String play() {
            try (MockedStatic<Instant> clock = mockStatic(Instant.class, CALLS_REAL_METHODS)) {
                clock.when(Instant::now).thenAnswer(inv -> now);
                script();
                return service.dossierJson(42L).orElseThrow();
            }
        }

        private void at(double seconds) {
            now = START.plusMillis(Math.round(seconds * 1000));
        }

        private void script() {
            service.open(scripted.run, scripted.rules, "tf-runner-ada", Map.of(), List.of(
                new MissionSources.Source(PAGE, MissionSources.TASK, null, null),
                new MissionSources.Source("https://docs.example.com/", MissionSources.WORKSPACE, scripted.ada,
                    LocalDateTime.of(2026, 11, 21, 10, 0))));
            at(1.2);
            send("brief", null, "The brief given to Claude Code", null,
                "You are working on a task delegated from TaskForce: WEB-48 - Fix the footer links\n...");
            at(3.4);
            agent(List.of());
            at(8.1);
            text(null, "I will split the work: one sub-agent finds every old link, another writes a test for the footer.");

            // Deux sous-agents en parallèle, lancés d'une même réponse : l'agent principal continue.
            at(8.2);
            String find = "Find every link to docs.old.example.com in src/. For each one, find the page that replaces it.";
            String test = "Write a test that fails while the footer still links to docs.old.example.com, and run it.";
            requested(1, null, "Agent", "Find every old link", null);
            requested(2, null, "Agent", "Write the footer test", null);
            at(8.3);
            decided(1, null, "Agent", "Find every old link", input("Find every old link", find), null, null);
            decided(2, null, "Agent", "Write the footer test", input("Write the footer test", test), null, null);
            at(8.4);
            started(1, null, 1, "Find every old link", "Explore", "haiku", true, find);
            started(2, null, 2, "Write the footer test", "general-purpose", null, true, test);
            done(1, null, "Agent", 12L);
            done(2, null, "Agent", 9L);
            at(12.0);
            requested(3, null, "Read", FOOTER, null);
            decided(3, null, "Read", FOOTER, input(FOOTER), Map.of("action", "file.read", "tool", "Read", "path", FOOTER), null);
            at(12.1);
            done(3, null, "Read", 14L);

            // Le premier cherche, puis en lance un troisième, qu'il attend.
            at(13.0);
            requested(4, 1, "Grep", "docs.old.example.com in src", null);
            decided(4, 1, "Grep", "docs.old.example.com in src", input("docs.old.example.com"),
                Map.of("action", "file.search", "tool", "Grep", "path", "src"), null);
            at(13.2);
            done(4, 1, "Grep", 96L);
            at(17.5);
            text(1, "Three links in the footer point to the old site. I will have their new addresses checked.");
            at(17.6);
            String check = "Read https://docs.example.com/footer and give the new address of these three pages: Guides, API, Status.";
            requested(5, 1, "Agent", "Check the new addresses", null);
            decided(5, 1, "Agent", "Check the new addresses", input("Check the new addresses", check), null, null);
            started(3, 1, 5, "Check the new addresses", "general-purpose", null, false, check);

            // Le second écrit son essai, se voit refuser une commande, puis demande à une personne.
            at(21.0);
            requested(6, 2, "Write", FOOTER_TEST, null);
            decided(6, 2, "Write", FOOTER_TEST, input(FOOTER_TEST), Map.of("action", "file.write", "tool", "Write", "path", FOOTER_TEST),
                new RunnerEventsRequest.Written(FOOTER_TEST, "sha256:" + "6".repeat(64), 612L));
            at(21.1);
            done(6, 2, "Write", 11L);
            at(24.0);
            requested(7, 3, "WebFetch", PAGE, null);
            decided(7, 3, "WebFetch", PAGE, input(PAGE), Map.of("action", "web.fetch", "tool", "WebFetch", "url", PAGE,
                "host", "docs.example.com", "source", "provided", "sensitive", "true"), null);
            at(26.4);
            event("read", "WebFetch", PAGE, input(PAGE), null, null, null, new RunnerEventsRequest.WebRead("web.fetch", PAGE, null,
                "provided", true, 200, "OK", "text/html", 4210L, 15120L, null, 2215L, null,
                new RunnerEventsRequest.WebReadReceived("sha256:" + "a".repeat(64), 4388, 4402), "2026-11-22T08:05:26.391Z"),
                new RunnerEventsRequest.Work(7, 3));
            read = true;
            at(27.3);
            requested(8, 2, "Bash", "npm test -- footer", null);
            decided(8, 2, "Bash", "npm test -- footer", input("npm test -- footer"),
                Map.of("action", "shell", "tool", "Bash", "command", "npm test -- footer", "sensitive", "true"), null);
            // Claude Code rend le refus à l'agent comme le résultat de son appel : une erreur, d'un appel que le dossier dit refusé.
            event("error", null, "PreToolUse:Bash hook error: Denied by the TaskForce rule no-agent-scripts: While the computer isn't "
                + "isolated, the agent doesn't run the repository's scripts: TaskForce runs the project's tests after the agent.", null,
                null, null, null, null, new RunnerEventsRequest.Work(8, 2));
            at(31.8);
            text(3, "The page gives all three: /guides, /reference/api and /status.");
            at(32.0);
            // Son message final est le seul de ses jetons de sortie que personne n'a compté : le nombre manque, et ne vaut pas zéro.
            ended(3, new RunnerEventsRequest.Finish("completed", 14_390L, 1,
                new RunnerEventsRequest.Tokens(1_120L, null, 22_800L, 9_400L), "stream", List.of(SONNET), null));
            done(5, 1, "Agent", 14_402L);
            at(33.5);
            requested(9, 2, "Bash", VITEST, null);
            Map<String, String> vitest = Map.of("action", "shell", "tool", "Bash", "command", VITEST, "sensitive", "true");
            decided(9, 2, "Bash", VITEST, input(VITEST), vitest, null);
            at(33.6);
            asked(9, 2, vitest);
            at(36.2);
            text(1, "Guides, API and Status each have a new address. All three old links are in src/components/footer.tsx.");
            at(36.4);
            ended(1, new RunnerEventsRequest.Finish("completed", 27_980L, 2,
                new RunnerEventsRequest.Tokens(4_210L, 1_835L, 96_400L, 21_300L), "transcript", List.of(HAIKU), 0));

            // La personne répond pendant que l'agent principal a continué.
            at(71.0);
            Map<String, Object> allowed = new LinkedHashMap<>();
            allowed.put("approval", 9);
            allowed.put("tool", "Bash");
            allowed.put("summary", VITEST);
            allowed.put("action", "shell");
            allowed.put("decision", "ALLOWED");
            allowed.put("scope", "MISSION");
            allowed.put("reason", "This only runs the footer test.");
            service.append(scripted.run, "human.decision", service.person(scripted.run, scripted.ada), allowed);
            out(9);
            at(75.9);
            event("error", null, "Exit code 1 FAIL src/components/footer.test.tsx > the footer has no link to the old site: expected 3 to be 0",
                null, null, null, null, null, new RunnerEventsRequest.Work(9, 2, 4_310L, null, null));
            at(79.0);
            text(2, "The test fails for the right reason: the three old links are still there.");

            at(84.0);
            String footer = "sha256:" + "5".repeat(64);
            requested(10, null, "Edit", FOOTER, null);
            decided(10, null, "Edit", FOOTER, input("edit " + FOOTER), Map.of("action", "file.write", "tool", "Edit", "path", FOOTER),
                new RunnerEventsRequest.Written(FOOTER, footer, 1830L));
            at(84.1);
            done(10, null, "Edit", 17L);
            service.checked(scripted.run, scripted.items.getFirst());

            // Le même essai, une seconde fois : la personne l'a permis pour la mission.
            at(92.0);
            requested(11, 2, "Bash", VITEST, null);
            event("decision", "Bash", VITEST, input(VITEST), "allow", "allowed for this mission (shell:npx)", null, null,
                new RunnerEventsRequest.Work(11, 2));
            out(11);
            at(95.7);
            done(11, 2, "Bash", 3_640L);
            at(99.0);
            text(2, "The test passes now.");
            at(99.2);
            ended(2, new RunnerEventsRequest.Finish("completed", 90_760L, 4,
                new RunnerEventsRequest.Tokens(5_330L, 3_470L, 188_600L, 27_900L), "transcript", List.of(SONNET), 0));
            // Un quatrième, qui échoue : le service de l'agent est plein. Claude Code ne donne alors ni durée, ni compte.
            at(100.6);
            String reading = "Read the change to src/components/footer.tsx once more. Say if a link still points to docs.old.example.com.";
            requested(12, null, "Agent", "Read the change once more", null);
            decided(12, null, "Agent", "Read the change once more", input("Read the change once more", reading), null, null);
            at(100.7);
            started(4, null, 12, "Read the change once more", "general-purpose", null, true, reading);
            done(12, null, "Agent", 10L);
            at(105.8);
            text(4, "API Error: 529 Overloaded");
            event("agent-ended", null, "Agent terminated early due to an API error: API Error: 529 Overloaded", null, null, null, null, null,
                new RunnerEventsRequest.Work(null, 4, null, null, new RunnerEventsRequest.Finish("failed", null, null, null, null, null, null)));
            at(108.0);
            text(null, "The three links point to the new site, and a test keeps them there. The last reading could not run: I checked the "
                + "links myself.");
            at(108.6);
            agent(List.of(SONNET, HAIKU));

            // La sortie du runner : la branche, la pull request, les fichiers, les essais du projet.
            at(121.0);
            event("test", "npm test", "Tests passed: `npm test` (12 s).", null, null, null, new RunnerEventsRequest.Test("npm test", true,
                true, 49, 49, "sha256:" + "8".repeat(64), 20_480L), null, null);
            at(123.0);
            event("exit", "git push", "allowed by the rule push-agent-branch-private", null, "allow", "push-agent-branch-private", null,
                null, null);
            at(125.0);
            event("exit", "gh pr create", "allowed by the rule open-pull-request", null, "allow", "open-pull-request", null, null, null);
            Map<String, Object> changes = new LinkedHashMap<>();
            changes.put("kind", "changes");
            changes.put("mode", "repo");
            changes.put("base", "3".repeat(40));
            changes.put("added", 21);
            changes.put("removed", 3);
            changes.put("more", 0);
            changes.put("files", List.of(
                Map.of("path", FOOTER_TEST, "status", "added", "added", 18, "removed", 0, "revision", "8".repeat(32), "sha256",
                    "sha256:" + "6".repeat(64)),
                Map.of("path", FOOTER, "status", "modified", "added", 3, "removed", 3, "revision", "7".repeat(32), "sha256", footer)));
            service.append(scripted.run, "note", new MissionEvidenceService.Actor("runner", "tf-runner-ada"), changes);
            scripted.run.setBranch("tf/web-48-fix-the-footer-links");
            scripted.run.setCommits(1);
            at(126.0);
            RunnerResultRequest.Usage usage = new RunnerResultRequest.Usage(9, 105_240L,
                new RunnerEventsRequest.Tokens(6_480L, 5_912L, 412_000L, 38_700L),
                List.of(new RunnerResultRequest.ModelUsage(SONNET, 12_930L, 10_022L, 623_400L, 76_000L, 661_140L),
                    new RunnerResultRequest.ModelUsage(HAIKU, 4_210L, 1_835L, 96_400L, 21_300L, 49_650L)), 710_790L, null);
            service.runnerReport(scripted.run, new RunnerResultRequest("DONE", "done", "https://github.com/acme/website/pull/212", null,
                null, null, null, null, null, n, new RunnerResultRequest.Session("4f1c9a52-1b7e-4c38-9a0e-5d2f6b8c1e77",
                "sha256:" + "4".repeat(64), 402_118L), "2".repeat(40), usage));
            service.end(scripted.run, new DeliveryPoll(DeliveryRunStatus.DONE, "## What I did\nI pointed the three footer links to "
                + "docs.example.com in `src/components/footer.tsx`, and added a test that fails if an old link comes back.\n\n## What to "
                + "check\n- `src/components/footer.tsx:12`: the addresses.\n\n## What I'm not sure about\nI did not check the staging site.",
                "https://github.com/acme/website/pull/212", null, usage));
            at(129.0);
            MissionDossierSeal end = scripted.seals.getLast();
            Map<String, Object> witness = new LinkedHashMap<>();
            witness.put("kind", "witness");
            witness.put("where", "github-pull-request");
            witness.put("pullRequest", "https://github.com/acme/website/pull/212");
            witness.put("root", end.getRoot());
            witness.put("seq", end.getSeq());
            witness.put("key", end.getKeyId());
            witness.put("pageLinked", true);
            witness.put("written", true);
            witness.put("comment", "https://github.com/acme/website/pull/212#issuecomment-1");
            service.appendToDossier(42L, "note", MissionEvidenceService.Actor.SERVER, witness);

            notes();
        }

        /** L'audit, le lendemain : une note sur le refus, une épingle sur un sous-agent, une note retirée par son auteur. */
        private void notes() {
            MissionDossierAccess access = mock(MissionDossierAccess.class);
            lenient().when(access.readable(anyString(), anyLong(), anyLong())).thenAnswer(inv -> scripted.rows.get(42L));
            lenient().when(access.manages(any(MissionDossier.class), anyLong())).thenReturn(false);
            MissionNotes notes = new MissionNotes(access, service, scripted.users);
            int refused = scripted.stored.stream().filter(e -> "no-agent-scripts".equals(e.getActorId())).findFirst().orElseThrow().getSeq();
            at(93_600);
            notes.add("acme", 42L, 8L, new MissionNoteRequest("remark", refused, null, "Good refusal. Should the rule name npx too?"));
            at(93_640);
            notes.add("acme", 42L, 8L, new MissionNoteRequest("pin", null, 2, null));
            at(93_700);
            int wrong = notes.add("acme", 42L, 8L, new MissionNoteRequest("remark", null, 3, "Why does it read the page twice?"));
            at(93_760);
            notes.withdraw("acme", 42L, wrong, 8L);
        }

        // ------------------------------------------------------------- ce que le runner envoie

        private void agent(List<String> served) {
            event("agent", null, "Claude Code 2.1.312 with " + SONNET, null, null, null, null, null, null,
                new RunnerEventsRequest.Agent("2.1.312", SONNET, "4f1c9a52-1b7e-4c38-9a0e-5d2f6b8c1e77", "anthropic", SONNET, served,
                    "launch-configuration", null, 1, 1), null);
        }

        private void text(Integer agent, String text) {
            event("text", null, text, null, null, null, null, null, agent == null ? null : new RunnerEventsRequest.Work(null, agent));
        }

        private void requested(int call, Integer agent, String tool, String text, Long ms) {
            event("tool", tool, text, null, null, null, null, null, new RunnerEventsRequest.Work(call, agent, ms, null, null));
        }

        private void done(int call, Integer agent, String tool, Long ms) {
            event("done", tool, "", null, null, null, null, null, new RunnerEventsRequest.Work(call, agent, ms, null, null));
        }

        private void started(int agent, Integer parent, int call, String name, String type, String model, boolean background, String brief) {
            event("agent-started", null, "", null, null, null, null, null, new RunnerEventsRequest.Work(call, agent, null,
                new RunnerEventsRequest.Launch(parent, name, type, model, background), null), null, brief);
        }

        private void ended(int agent, RunnerEventsRequest.Finish finish) {
            event("agent-ended", null, "", null, null, null, null, null, new RunnerEventsRequest.Work(null, agent, null, null, finish));
        }

        /** Une décision, jugée par le vrai moteur sur les faits que le runner enverrait ; un outil interne n'en a pas. */
        private void decided(int call, Integer agent, String tool, String text, String input, Map<String, String> facts,
                             RunnerEventsRequest.Written written) {
            List<Map<String, String>> judged = facts == null ? List.of() : List.of(judged(facts));
            RulesEngine.Decision decision = RulesEngine.decideAll(scripted.rules, judged);
            service.runnerEvent(scripted.run, new RunnerEventsRequest.Event("decision", tool, text, decision.effect(),
                decision.rule() == null ? null : decision.rule().id(), ++n, judged.isEmpty() ? null : judged, input, written, null, null,
                null, null, new RunnerEventsRequest.Work(call, agent)));
        }

        /** La demande que le serveur ouvre, comme {@link DeliveryActivityService} l'écrit. */
        private void asked(int call, int agent, Map<String, String> facts) {
            Map<String, Object> asked = new LinkedHashMap<>();
            asked.put("approval", 9);
            asked.put("tool", "Bash");
            asked.put("summary", VITEST);
            asked.put("action", "shell");
            asked.put("askedBy", "agent");
            asked.put("effect", "ask");
            asked.put("asked", service.person(scripted.run, scripted.ada).id());
            asked.put("input", input(VITEST));
            asked.putAll(MissionWorkTree.place(new RunnerEventsRequest.Work(call, agent)));
            asked.put("facts", List.of(judged(facts)));
            service.append(scripted.run, "action.decided", MissionEvidenceService.Actor.SERVER, asked);
        }

        private Map<String, String> judged(Map<String, String> facts) {
            Map<String, String> judged = new LinkedHashMap<>(facts);
            judged.put("actor", "agent");
            if (read) judged.put("untrusted", "true");
            return judged;
        }

        /** Une commande d'un sous-agent qui sort de la copie : le runner la compte comme reçue dès qu'elle part. */
        private void out(int call) {
            event("output", "Bash", "The output of a command that left the copy was not seen in time: it counts as received.", input(VITEST),
                null, null, null, null, new RunnerEventsRequest.Work(call, 2));
        }

        private static String input(String... texts) {
            return EvidenceChain.sha256(CanonicalJson.of(JSON.valueToTree(new ArrayList<>(List.of(texts)))));
        }

        private void send(String kind, String tool, String text, RunnerEventsRequest.Work work, String body) {
            event(kind, tool, text, null, null, null, null, null, work, null, body);
        }

        private void event(String kind, String tool, String text, String input, String effect, String rule, RunnerEventsRequest.Test test,
                           RunnerEventsRequest.WebRead read, RunnerEventsRequest.Work work) {
            event(kind, tool, text, input, effect, rule, test, read, work, null, null);
        }

        private void event(String kind, String tool, String text, String input, String effect, String rule, RunnerEventsRequest.Test test,
                           RunnerEventsRequest.WebRead read, RunnerEventsRequest.Work work, RunnerEventsRequest.Agent agent, String body) {
            service.runnerEvent(scripted.run, new RunnerEventsRequest.Event(kind, tool, text, effect, rule, ++n, null, input, null, body,
                agent, test, read, work));
        }
    }
}
