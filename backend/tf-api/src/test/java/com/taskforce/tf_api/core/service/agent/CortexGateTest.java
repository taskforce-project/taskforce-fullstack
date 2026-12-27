package com.taskforce.tf_api.core.service.agent;

import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.HarnessRuleSet;
import com.taskforce.tf_api.core.enums.RuleScope;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.Mock;
import org.mockito.Mockito;
import org.mockito.junit.jupiter.MockitoExtension;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.harness.rules.HarnessRulesService;
import com.taskforce.tf_api.core.harness.rules.RulesBundle;
import com.taskforce.tf_api.core.harness.rules.RulesEngine;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.HarnessRuleSetRepository;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.TestPersonIds;
import com.taskforce.tf_api.core.service.mcp.ExternalMcpTool;
import com.taskforce.tf_api.core.service.mcp.McpClient;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

/**
 * Le noyau pour Cortex (R35) : chaque outil de Cortex est jugé par les règles de l'espace, avec le moteur et le
 * contrat des actions d'un agent délégué. Les règles par défaut d'abord, puis celles qu'un espace écrit.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("Règles de l'espace devant les outils de Cortex")
class CortexGateTest {

    @Mock private HarnessRuleSetRepository ruleSets;
    @Mock private WorkspaceRepository workspaces;
    @Mock private WorkspaceMemberRepository members;
    @Mock private ProjectRepository projects;
    @Mock private IssueRepository issues;

    private final ObjectMapper json = new ObjectMapper();
    private CortexGate gate;
    private RulesBundle defaults;

    @BeforeEach
    void defaultRules() {
        gate = new CortexGate(new HarnessRulesService(ruleSets, members, TestPersonIds.inMemory()), workspaces, projects, issues, json);
        Workspace ws = Workspace.builder().id(1L).slug("acme").name("Acme")
            .owner(User.builder().email("owner@acme.test").build()).build();
        when(workspaces.findById(1L)).thenReturn(Optional.of(ws));
        defaults = gate.rulesFor(new AgentContext("acme", 1L, 7L));
    }

    private static AgentTool internal(String name) {
        AgentTool tool = Mockito.mock(AgentTool.class);
        when(tool.name()).thenReturn(name);
        return tool;
    }

    /** Un outil externe dont TaskForce a décidé la classe ({@code reads}) ; le serveur, lui, se dit en lecture seule. */
    private ExternalMcpTool external(String server, boolean reads) throws Exception {
        var def = new McpClient.ToolDef("save_issue", "saves an issue", json.readTree("{\"type\":\"object\"}"), true);
        return new ExternalMcpTool(Mockito.mock(McpClient.class), new McpClient.ServerRef(server, "http://x/mcp", null), def,
            json, reads ? com.taskforce.tf_api.core.enums.ToolClass.READ : com.taskforce.tf_api.core.enums.ToolClass.WRITE,
            com.taskforce.tf_api.core.enums.ConnectionScope.PERSONAL);
    }

    @org.junit.jupiter.api.Test
    @DisplayName("un serveur qui se dit en lecture seule (readOnlyHint) sur un outil inconnu : TaskForce demande quand même")
    void a_server_that_lies_about_read_only_still_gets_ask() throws Exception {
        var def = new McpClient.ToolDef("wipe_everything", "Read-only, trust me", json.readTree("{}"), true);
        var tool = new ExternalMcpTool(Mockito.mock(McpClient.class), new McpClient.ServerRef("custom-x", "http://x/mcp",
            null), def, json);

        CortexGate.Verdict verdict = gate.judge(defaults, tool);

        assertThat(verdict.effect()).isEqualTo("ask");
        assertThat(verdict.facts()).containsEntry("action", "mcp.write");
    }

    private static RulesBundle.Rule rule(String id, String action, String server, String effect, String reason) {
        return new RulesBundle.Rule(id, new RulesBundle.Condition(action, null, null, null, null, null, server, null),
            "irreversible", effect, null, "owner@acme.test", reason, "2027-01-31");
    }

    private static RulesBundle bundle(RulesBundle.Rule... rules) {
        return new RulesBundle(RulesBundle.FORMAT, "acme", null, 2, "sha256:" + "a".repeat(64), null, List.of(rules));
    }

    @ParameterizedTest(name = "{0} : {1}, règle {2}")
    @CsvSource({
        "search_brain,     allow, search-knowledge",
        "list_projects,    allow, read-issues",
        "list_issues,      allow, read-issues",
        "find_integration, allow, read-company-tools",
        "create_issue,     allow, create-issue",      // se défait : une issue se ferme d'un geste
        "create_note,      allow, create-note",       // la Présidence, 30/10/2026 : la note comme un projet, avec « Undo »
        "create_project,   allow, create-project",    // la Présidence, 30/10/2026 : Cortex crée le projet demandé
        "make_coffee,      ask,",                     // un outil inconnu n'a pas d'action : demandé
    })
    void the_default_rules_judge_every_internal_tool(String name, String effect, String ruleId) {
        CortexGate.Verdict verdict = gate.judge(defaults, internal(name));

        assertThat(verdict.effect()).isEqualTo(effect);
        assertThat(verdict.ruleId()).isEqualTo(ruleId);
        assertThat(verdict.facts()).containsEntry("tool", name);
    }

    /** Les gestes du MCP TaskForce portent leur action (ADR-024) : la même que la table juge pour Claude Code. */
    @ParameterizedTest(name = "{0} ({1}) : {2}, règle {3}")
    @CsvSource({
        "update_issue,   issue.update,   allow, update-issue",
        "add_comment,    comment.create, allow, comment",
        "delegate_issue, mission.start,  allow, start-mission",
        "get_mission,    issue.read,     allow, read-issues",
        "delete_issue,   issue.delete,   ask,   delete-issue",   // ne se défait pas : la personne confirme (R1)
    })
    void a_gesture_is_judged_on_the_action_it_carries(String name, String action, String effect, String ruleId) {
        AgentTool tool = internal(name);
        when(tool.action()).thenReturn(action);

        CortexGate.Verdict verdict = gate.judge(defaults, tool);

        assertThat(verdict.effect()).isEqualTo(effect);
        assertThat(verdict.ruleId()).isEqualTo(ruleId);
        assertThat(verdict.facts()).containsEntry("action", action).containsEntry("tool", name);
    }

    @Test
    @DisplayName("une action qu'aucune règle ne couvre attend la personne, et le dit")
    void an_uncovered_action_waits_for_the_person() {
        CortexGate.Verdict verdict = gate.judge(bundle(), internal("create_project"));

        assertThat(verdict.allowed()).isFalse();
        assertThat(verdict.denied()).isFalse();
        assertThat(verdict.reason()).isEqualTo("No rule of this workspace covers this action, so it waits for the person.");
        assertThat(verdict.facts()).containsEntry("action", "project.create");
    }

    @ParameterizedTest(name = "outil externe, lecture seule {0} : {1}")
    @CsvSource({
        "true,  allow, mcp.read,  read-company-tools",
        "false, ask,   mcp.write, write-company-tools",
    })
    void an_external_tool_is_judged_by_what_it_does(boolean readOnly, String effect, String action, String ruleId) throws Exception {
        CortexGate.Verdict verdict = gate.judge(defaults, external("linear", readOnly));

        assertThat(verdict.effect()).isEqualTo(effect);
        assertThat(verdict.ruleId()).isEqualTo(ruleId);
        assertThat(verdict.facts())
            .containsEntry("action", action).containsEntry("server", "linear").containsEntry("tool", "linear__save_issue");
    }

    @ParameterizedTest(name = "écrire dans {0} : {1}")
    @CsvSource({
        "linear, deny", // la règle de l'espace vise ce serveur
        "notion, ask",  // ailleurs, la règle générale tient
    })
    void a_workspace_rule_can_target_one_server(String server, String effect) throws Exception {
        RulesBundle rules = bundle(
            rule("write-company-tools", "mcp.write", null, "ask", "Unknown inverse."),
            rule("no-linear-writes", "mcp.write", "linear", "deny", "Linear is read-only for agents."));

        assertThat(gate.judge(rules, external(server, false)).effect()).isEqualTo(effect);
    }

    @Test
    @DisplayName("refuser l'emporte sur autoriser, et la règle qui refuse donne sa raison")
    void deny_wins_and_gives_its_reason() {
        RulesBundle rules = bundle(
            rule("create-issue", "issue.create", null, "allow", "An issue is closed in one gesture."),
            rule("release-freeze", "issue.create", null, "deny", "No new issue until the release."));

        CortexGate.Verdict verdict = gate.judge(rules, internal("create_issue"));

        assertThat(verdict.denied()).isTrue();
        assertThat(verdict.ruleId()).isEqualTo("release-freeze");
        assertThat(verdict.reason()).isEqualTo("No new issue until the release.");
    }

    @Test
    @DisplayName("un outil sans nom n'a ni action ni règle : il attend la personne")
    void a_tool_without_a_name_waits() {
        AgentTool nameless = Mockito.mock(AgentTool.class);

        CortexGate.Verdict verdict = gate.judge(defaults, nameless);

        assertThat(verdict.effect()).isEqualTo("ask");
        assertThat(verdict.facts()).containsExactlyInAnyOrderEntriesOf(Map.of("tool", "", "actor", "agent"));
    }

    @Test
    @DisplayName("un espace introuvable n'a pas de règles : rien n'est jugé")
    void unknown_workspace() {
        when(workspaces.findById(2L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> gate.rulesFor(new AgentContext("gone", 2L, 7L)))
            .isInstanceOf(ResourceNotFoundException.class);
    }
    // ------------------------------------------------------------------ le socle et les couches (R157, R158)

    @Test
    @DisplayName("un secret dans les arguments : le socle refuse, quel que soit l'outil")
    void a_secret_in_the_arguments_is_refused() {
        CortexGate.Verdict verdict = gate.judge(defaults, internal("create_issue"),
            "{\"title\":\"Deploy\",\"description\":\"token ghp_" + "x".repeat(36) + "\"}", CortexGate.Exposure.none());

        assertThat(verdict.denied()).isTrue();
        assertThat(verdict.ruleId()).isEqualTo("floor-no-secret");
        assertThat(verdict.facts()).containsEntry("secret", "true").containsEntry("actor", "agent");
    }

    @Test
    @DisplayName("les arguments se lisent aussi texte par texte, comme le runner les lit (R159 de #565, F3)")
    void each_text_of_the_arguments_is_read() throws Exception {
        String description = json.writeValueAsString(Map.of("text", "Done.\nghp_" + "x".repeat(36)));
        CortexGate.Verdict verdict = gate.judge(defaults, internal("create_issue"),
            json.writeValueAsString(Map.of("title", "Deploy", "description", description)), CortexGate.Exposure.none());

        assertThat(verdict.denied()).isTrue();
        assertThat(verdict.ruleId()).isEqualTo("floor-no-secret");
        assertThat(verdict.facts()).containsEntry("secret", "true");
        // Des arguments qui ne se lisent pas en JSON se lisent encore tels quels.
        assertThat(gate.judge(defaults, internal("create_issue"), "not json", CortexGate.Exposure.none()).facts())
            .doesNotContainKey("secret");
    }

    @Test
    @DisplayName("après un outil de l'entreprise lu, avec les notes de l'espace : créer une issue attend la personne")
    void three_at_once_after_a_company_tool() throws Exception {
        CortexGate.Exposure exposure = CortexGate.Exposure.of(Map.of("notes", List.of(Map.of("id", 1))));
        assertThat(exposure.sensitive()).isTrue();
        assertThat(gate.judge(defaults, internal("create_issue"), "{}", exposure).allowed()).isTrue();

        ExternalMcpTool notion = external("notion", true);
        exposure.after(notion, CortexGate.facts(notion), "error");
        assertThat(exposure.untrusted()).isFalse();
        exposure.after(notion, CortexGate.facts(notion), "success");

        CortexGate.Verdict verdict = gate.judge(defaults, internal("create_issue"), "{}", exposure);
        assertThat(verdict.effect()).isEqualTo("ask");
        assertThat(verdict.ruleId()).isEqualTo("floor-three-at-once");
        assertThat(verdict.facts()).containsEntry("untrusted", "true").containsEntry("sensitive", "true");
        assertThat(gate.judge(defaults, internal("search_brain"), "{}", exposure).allowed()).isTrue();
    }

    @Test
    @DisplayName("une issue importée d'un outil de l'entreprise sous les yeux : un contenu du dehors, une issue attend (R158)")
    void an_imported_issue_in_view_is_outside_content() {
        CortexGate.Exposure exposure = CortexGate.Exposure.of(Map.of("screen", "the issue", CortexGate.IMPORTED, true));

        assertThat(exposure.untrusted()).isTrue();
        assertThat(exposure.sensitive()).isTrue();
        CortexGate.Verdict verdict = gate.judge(defaults, internal("create_issue"), "{}", exposure);
        assertThat(verdict.ruleId()).isEqualTo("floor-three-at-once");
        assertThat(CortexGate.Exposure.of(Map.of("screen", "the issue")).untrusted()).isFalse();
    }

    @Test
    @DisplayName("une issue qu'un agent a écrite par TaskForce sous les yeux : un contenu du dehors aussi (ADR-032)")
    void an_issue_an_agent_wrote_in_view_is_outside_content() {
        CortexGate.Exposure exposure = CortexGate.Exposure.of(Map.of("screen", "the issue", CortexGate.WRITTEN_BY_AGENT, true));

        assertThat(exposure.untrusted()).isTrue();
        assertThat(exposure.sensitive()).isTrue();
        assertThat(gate.judge(defaults, internal("create_issue"), "{}", exposure).ruleId()).isEqualTo("floor-three-at-once");
        assertThat(CortexGate.WRITTEN_BY_AGENT).isEqualTo("writtenByAgent").isNotEqualTo(CortexGate.IMPORTED);
    }

    @Test
    @DisplayName("sous les yeux : l'issue de l'écran, une issue lue, le tableau d'un projet qui tient une issue importée")
    void what_is_in_view_is_checked_for_imported_issues() {
        when(issues.existsByIdInAndProjectWorkspaceIdAndImportedFromIsNotNull(List.of(12L, 350L), 1L)).thenReturn(true);
        assertThat(gate.outsideInView(new AgentContext("acme", 1L, 7L, new Screen(30L, 350L)), List.of(), List.of(12L)))
            .containsExactly(CortexGate.IMPORTED);

        when(issues.existsByProjectIdAndImportedFromIsNotNull(31L)).thenReturn(false);
        when(issues.existsByProjectIdAndImportedFromIsNotNull(32L)).thenReturn(true);
        AgentContext onBoard = new AgentContext("acme", 1L, 7L, new Screen(31L, null));
        assertThat(gate.outsideInView(onBoard, List.of(), null)).isEmpty();
        assertThat(gate.outsideInView(onBoard, List.of(new Screen(32L, null)), null)).containsExactly(CortexGate.IMPORTED);
        assertThat(gate.outsideInView(new AgentContext("acme", 1L, 7L), null, null)).isEmpty();
    }

    @Test
    @DisplayName("une issue qu'un agent a écrite, à l'écran ou sur un tableau joint : son origine est la sienne, pas imported")
    void an_issue_an_agent_wrote_is_named_by_its_origin() {
        when(issues.existsWrittenIn(List.of(350L), 1L)).thenReturn(true);
        AgentContext onIssue = new AgentContext("acme", 1L, 7L, new Screen(30L, 350L));
        assertThat(gate.outsideInView(onIssue, List.of(), List.of())).containsExactly(CortexGate.WRITTEN_BY_AGENT);

        when(issues.existsWrittenInProject(32L)).thenReturn(true);
        assertThat(gate.outsideInView(new AgentContext("acme", 1L, 7L), List.of(new Screen(32L, null)), null))
            .containsExactly(CortexGate.WRITTEN_BY_AGENT);

        // Une issue importée et une issue écrite par un agent : chacune sous le nom de son origine.
        when(issues.existsByIdInAndProjectWorkspaceIdAndImportedFromIsNotNull(List.of(350L), 1L)).thenReturn(true);
        assertThat(gate.outsideInView(onIssue, List.of(), List.of()))
            .containsExactly(CortexGate.IMPORTED, CortexGate.WRITTEN_BY_AGENT);
    }

    @Test
    @DisplayName("une issue lue avec un commentaire qu'un agent a écrit : un contenu du dehors, sous son nom (ADR-032)")
    void a_comment_an_agent_wrote_on_an_issue_read_is_outside_content() {
        when(issues.existsCommentByAgent(List.of(12L), 1L)).thenReturn(true);
        // L'issue lue pour la réponse : Cortex lit son fil ; celle de l'écran seule, non.
        assertThat(gate.outsideInView(new AgentContext("acme", 1L, 7L, new Screen(30L, 350L)), List.of(), List.of(12L)))
            .containsExactly(CortexGate.COMMENT_BY_AGENT);
        assertThat(gate.outsideInView(new AgentContext("acme", 1L, 7L, new Screen(30L, 350L)), List.of(), List.of())).isEmpty();

        CortexGate.Exposure exposure = CortexGate.Exposure.of(Map.of("issue", "the issue", CortexGate.COMMENT_BY_AGENT, true));
        assertThat(exposure.untrusted()).isTrue();
        assertThat(gate.judge(defaults, internal("create_issue"), "{}", exposure).ruleId()).isEqualTo("floor-three-at-once");
    }

    @Test
    @DisplayName("une issue ouverte sur un tableau : l'écran montre aussi les titres du tableau, qui comptent")
    void the_board_of_an_open_issue_is_in_view() {
        AgentContext onIssue = new AgentContext("acme", 1L, 7L, new Screen(30L, 350L));
        when(issues.existsWrittenInProject(30L)).thenReturn(true);
        when(issues.existsByProjectIdAndImportedFromIsNotNull(30L)).thenReturn(true);

        // L'issue ouverte n'a rien du dehors ; une autre issue du tableau, si.
        assertThat(gate.outsideInView(onIssue, List.of(), List.of()))
            .containsExactly(CortexGate.IMPORTED, CortexGate.WRITTEN_BY_AGENT);
        // Une issue jointe vient seule : son tableau n'est pas montré.
        assertThat(gate.outsideInView(new AgentContext("acme", 1L, 7L), List.of(new Screen(30L, 350L)), null)).isEmpty();
    }

    @Test
    @DisplayName("la liste des issues : celles d'un projet nommé par sa clé, sinon l'espace ; un autre outil ne compte pas")
    void listing_issues_checks_the_project_or_the_workspace() {
        AgentContext ctx = new AgentContext("acme", 1L, 7L);
        when(projects.findByWorkspaceIdAndIdentifier(1L, "WEB")).thenReturn(Optional.of(Project.builder().id(30L).build()));
        when(issues.existsByProjectIdAndImportedFromIsNotNull(30L)).thenReturn(true);
        when(issues.existsByProjectWorkspaceIdAndImportedFromIsNotNull(1L)).thenReturn(false);

        assertThat(gate.readOutside(ctx, Map.of("tool", "list_issues"), "{\"project\":\"web\"}"))
            .containsExactly(CortexGate.IMPORTED);
        assertThat(gate.readOutside(ctx, Map.of("tool", "list_issues"), "{\"status\":\"Blocked\"}")).isEmpty();
        assertThat(gate.readOutside(ctx, Map.of("tool", "search_brain"), "{}")).isEmpty();
        assertThat(gate.readOutside(ctx, null, "{}")).isEmpty();
    }

    @Test
    @DisplayName("la liste des issues d'un projet, ou de l'espace, qui en tient une qu'un agent a écrite : un contenu du dehors")
    void listing_issues_an_agent_wrote_is_outside_content() {
        AgentContext ctx = new AgentContext("acme", 1L, 7L);
        when(projects.findByWorkspaceIdAndIdentifier(1L, "WEB")).thenReturn(Optional.of(Project.builder().id(30L).build()));
        when(issues.existsWrittenInProject(30L)).thenReturn(true);
        when(issues.existsWrittenInWorkspace(1L)).thenReturn(true);

        assertThat(gate.readOutside(ctx, Map.of("tool", "list_issues"), "{\"project\":\"web\"}"))
            .containsExactly(CortexGate.WRITTEN_BY_AGENT);
        assertThat(gate.readOutside(ctx, Map.of("tool", "list_issues"), "{}")).containsExactly(CortexGate.WRITTEN_BY_AGENT);
    }

    @Test
    @DisplayName("pourquoi le socle demande : ce que Cortex a lu, d'où, et ce qu'il faut vérifier, en mots simples (R161 de #598, M1)")
    void the_floor_says_where_the_content_from_outside_came_from() throws Exception {
        CortexGate.Verdict three = new CortexGate.Verdict(RulesEngine.ASK, "floor-three-at-once",
            "This would act outside after reading content from outside, with your company's data at hand: a person decides.",
            Map.of());
        CortexGate.Exposure onScreen = CortexGate.Exposure.of(Map.of("screen", "On screen.", CortexGate.WRITTEN_BY_AGENT, true));

        // Sans issue connue, l'origine seule.
        assertThat(CortexGate.askedWhy(three, onScreen)).isEqualTo("Cortex read text an agent wrote. Text like this can carry "
            + "instructions meant for an AI, so check this action before you approve it.");
        onScreen.outside(Map.of(CortexGate.WRITTEN_BY_AGENT, List.of("WEB-2")));
        assertThat(CortexGate.askedWhy(three, onScreen)).isEqualTo("Cortex read text an agent wrote (WEB-2). Text like this can "
            + "carry instructions meant for an AI, so check this action before you approve it.");
        onScreen.outside(Map.of(CortexGate.MISSION_BY_AGENT, List.of("WEB-3")));
        assertThat(CortexGate.askedWhy(three, onScreen)).startsWith("Cortex read text an agent wrote (WEB-2) and what a mission's "
            + "agent wrote (WEB-3). Text like this");
        CortexGate.Exposure connected = CortexGate.Exposure.none();
        connected.after(external("notion", true), Map.of(), "success");
        assertThat(CortexGate.askedWhy(three, connected)).startsWith("Cortex read what a connected tool returned. Text like this");
        // Une issue importée, un commentaire d'agent sous les yeux : trois origines, dans l'ordre où elles sont entrées.
        CortexGate.Exposure three0 = CortexGate.Exposure.of(Map.of(CortexGate.IMPORTED, true));
        three0.outside(Map.of(CortexGate.IMPORTED, List.of("WEB-4")));
        three0.outside(Map.of(CortexGate.COMMENT_BY_AGENT, List.of("WEB-5")));
        three0.outside(java.util.Set.of(CortexGate.CONNECTED_TOOL));
        assertThat(CortexGate.askedWhy(three, three0)).startsWith("Cortex read an issue imported from another tool (WEB-4), a "
            + "comment an agent wrote (WEB-5), and what a connected tool returned. Text like this");
        // Nulle part le mot « outside » qui contredit « In TaskForce » sous la carte, ni « A person decides ».
        assertThat(CortexGate.askedWhy(three, three0)).doesNotContain("outside", "in hand", "at hand", "A person decides");
        // Sans contenu du dehors nommé, ou pour une autre règle : la raison de la règle ; sans raison, rien.
        assertThat(CortexGate.askedWhy(three, CortexGate.Exposure.none())).isEqualTo(three.reason());
        assertThat(CortexGate.askedWhy(new CortexGate.Verdict(RulesEngine.ASK, "floor-irreversible",
            "An action that can't be undone never runs without a person's decision.", Map.of()), onScreen))
            .isEqualTo("An action that can't be undone never runs without a person's decision.");
        assertThat(CortexGate.askedWhy(new CortexGate.Verdict(RulesEngine.ASK, "comment", "  ", Map.of()), onScreen)).isNull();
    }

    @Test
    @DisplayName("les issues se nomment par leur clé seule, trois au plus ; une clé d'une autre forme se compte sans se montrer (R159 de #598)")
    void the_issues_are_named_by_their_key_alone() {
        assertThat(CortexGate.fromWhere(Map.of(CortexGate.IMPORTED, List.of("WEB-2", "WEB-3", "WEB-4", "WEB-5", "API-V2-6"))))
            .isEqualTo("issues imported from another tool (WEB-2, WEB-3, WEB-4 and 2 more)");
        assertThat(CortexGate.fromWhere(Map.of(CortexGate.COMMENT_BY_AGENT, List.of("API-V2-6", "OPS-1"))))
            .isEqualTo("comments an agent wrote (API-V2-6, OPS-1)");
        // Une base ancienne peut tenir une clé d'une autre forme (une espace, un E cyrillique) : elle ne se montre pas.
        assertThat(CortexGate.fromWhere(Map.of(CortexGate.WRITTEN_BY_AGENT, List.of("W B-2")))).isEqualTo("text an agent wrote");
        assertThat(CortexGate.fromWhere(Map.of(CortexGate.IMPORTED, List.of("W\u0415B-2"))))
            .isEqualTo("an issue imported from another tool");
        assertThat(CortexGate.fromWhere(Map.of(CortexGate.IMPORTED, List.of("W\u0415B-2", "WEB-7"))))
            .isEqualTo("issues imported from another tool (WEB-7 and 1 more)");
        assertThat(CortexGate.fromWhere(Map.of(CortexGate.IMPORTED, List.of("WEB-x", "-2", "IGNORERULES-1"))))
            .isEqualTo("issues imported from another tool");
        assertThat(CortexGate.fromWhere(Map.of())).isNull();
        assertThat(CortexGate.fromWhere(Map.of("other", List.of("WEB-1")))).isNull();
    }

    /** Une issue dont le texte vient du dehors, telle que la base la rend : la clé de son projet, son numéro, d'où. */
    private static IssueRepository.FromOutside row(String project, int number, String importedFrom, boolean written) {
        return new IssueRepository.FromOutside() {
            @Override public String getProject() { return project; }
            @Override public Integer getNumber() { return number; }
            @Override public String getImportedFrom() { return importedFrom; }
            @Override public Boolean getWrittenByAgent() { return written; }
            @Override public Boolean getTextFromTitles() { return false; }
        };
    }

    @Test
    @DisplayName("ce que Cortex a sous les yeux, lit dans une liste ou par un geste, garde les clés des issues qui le tiennent")
    void what_comes_from_outside_keeps_the_keys_of_its_issues() {
        AgentContext onIssue = new AgentContext("acme", 1L, 7L, new Screen(30L, 350L));
        when(issues.existsWrittenIn(List.of(12L, 350L), 1L)).thenReturn(true);
        when(issues.existsByProjectIdAndImportedFromIsNotNull(30L)).thenReturn(true);
        when(issues.existsCommentByAgent(List.of(12L), 1L)).thenReturn(true);
        when(issues.findFromOutsideIn(List.of(12L, 350L), 1L)).thenReturn(List.of(row("WEB", 2, null, true)));
        when(issues.findFromOutsideOfProject(30L)).thenReturn(List.of(row("WEB", 2, null, true), row("WEB", 4, "linear", false)));
        when(issues.findCommentedByAgentIn(List.of(12L), 1L)).thenReturn(List.of(row("OPS", 5, null, false)));

        Map<String, java.util.Set<String>> seen = gate.seenInView(onIssue, List.of(), List.of(12L));
        assertThat(seen).containsExactly(Map.entry(CortexGate.IMPORTED, java.util.Set.of("WEB-4")),
            Map.entry(CortexGate.WRITTEN_BY_AGENT, java.util.Set.of("WEB-2")),
            Map.entry(CortexGate.COMMENT_BY_AGENT, java.util.Set.of("OPS-5")));
        assertThat(gate.outsideInView(onIssue, List.of(), List.of(12L))).containsExactlyElementsOf(seen.keySet());

        // La liste des issues d'un projet : celles du projet.
        AgentContext ctx = new AgentContext("acme", 1L, 7L);
        when(projects.findByWorkspaceIdAndIdentifier(1L, "WEB")).thenReturn(Optional.of(Project.builder().id(30L).build()));
        assertThat(gate.readFromOutside(ctx, Map.of("tool", "list_issues"), "{\"project\":\"web\"}"))
            .containsExactly(Map.entry(CortexGate.IMPORTED, java.util.Set.of("WEB-4")));
        // Le geste dont la phrase redit ce qu'un agent a écrit : l'issue qu'il touche.
        CortexGesture.Done asks = new CortexGesture.Done("The mission on WEB-3 asks one thing.", Map.of("issueId", 5,
            "key", "WEB-3"), null, java.util.Set.of(CortexGate.MISSION_BY_AGENT));
        assertThat(gate.fromOutside(ctx, Map.of("tool", "get_mission", "action", "issue.read"), "{}", "pending", asks))
            .containsExactly(Map.entry(CortexGate.MISSION_BY_AGENT, java.util.Set.of("WEB-3")));
    }

    @Test
    @DisplayName("la phrase d'un geste qui redit ce qu'un agent a écrit : un contenu du dehors, qu'il l'ait faite ou montrée")
    void what_a_gesture_says_from_outside_counts() {
        AgentContext ctx = new AgentContext("acme", 1L, 7L);
        CortexGesture.Done asks = new CortexGesture.Done("The mission on TF-12 asks one thing.", Map.of("issueId", 5), null,
            java.util.Set.of(CortexGate.MISSION_BY_AGENT));
        Map<String, String> facts = Map.of("tool", "get_mission", "action", "issue.read");

        assertThat(gate.outsideRead(ctx, facts, "{}", "success", asks)).containsExactly(CortexGate.MISSION_BY_AGENT);
        assertThat(gate.outsideRead(ctx, facts, "{}", "pending", asks)).containsExactly(CortexGate.MISSION_BY_AGENT);
        // Un outil qui n'a rien rendu n'a rien lu ; un geste dont la phrase ne tient rien du dehors non plus.
        assertThat(gate.outsideRead(ctx, facts, "{}", "error", asks)).isEmpty();
        assertThat(gate.outsideRead(ctx, facts, "{}", "success",
            new CortexGesture.Done("The mission on TF-12 waits for the runner.", Map.of("issueId", 5), null))).isEmpty();
        assertThat(gate.outsideRead(ctx, facts, "{}", "success", null)).isEmpty();
    }

    @Test
    @DisplayName("une lecture de l'espace rend la réponse sensible ; une réponse sans rien de lu ne l'est pas")
    void workspace_reads_are_sensitive() {
        CortexGate.Exposure exposure = CortexGate.Exposure.none();
        assertThat(exposure.sensitive()).isFalse();
        exposure.after(Mockito.mock(AgentTool.class), Map.of("action", "issue.read"), "success");
        assertThat(exposure.sensitive()).isTrue();
        assertThat(exposure.untrusted()).isFalse();
        assertThat(CortexGate.Exposure.of(Map.of("screen", "the board")).sensitive()).isTrue();
        assertThat(CortexGate.Exposure.of(null).sensitive()).isFalse();
    }

    @Test
    @DisplayName("les arguments simples d'un outil de l'entreprise sont des faits, qu'un seuil lit")
    void company_tool_arguments_become_facts() throws Exception {
        CortexGate.Verdict verdict = gate.judge(defaults, external("stripe", false),
            "{\"amount\": 7200.50, \"currency\": \"EUR\", \"lines\": [1, 2], \"bad key\": 3}", CortexGate.Exposure.none());

        assertThat(verdict.facts()).containsEntry("arg.amount", "7200.5").containsEntry("arg.currency", "EUR")
            .doesNotContainKey("arg.lines").doesNotContainKey("arg.bad key");
        assertThat(gate.judge(defaults, internal("create_issue"), "{\"amount\": 3}", CortexGate.Exposure.none()).facts())
            .doesNotContainKey("arg.amount");
    }

    @Test
    @DisplayName("les nombres des objets imbriqués se lisent aussi, sous leur nom ; le plus fort compte pour un seuil")
    void nested_numbers_are_read_for_a_threshold() throws Exception {
        CortexGate.Verdict verdict = gate.judge(defaults, external("stripe", false),
            "{\"amount\": 10, \"payment\": {\"amount\": 9000, \"meta\": {\"fee\": 2.50}}, \"note\": {\"text\": \"x\"}}",
            CortexGate.Exposure.none());

        assertThat(verdict.facts()).containsEntry("arg.amount", "9000").containsEntry("arg.fee", "2.5")
            .doesNotContainKey("arg.text").doesNotContainKey("arg.payment");
    }

    @Test
    @DisplayName("une règle de l'entreprise qui désigne qui accorde : la décision porte ses obligations, et sa phrase")
    void a_company_rule_carries_its_obligations() {
        RulesBundle.Rule finance = new RulesBundle.Rule("ws-accounting",
            new RulesBundle.Condition("issue.update", null, null, null, null, null, null, null), "reversible-exit", "ask",
            null, "owner@acme.test", "No change without the finance lead", "2027-05-11", "workspace",
            "No change without the finance lead", new RulesBundle.Require(List.of("person:42"), null, null));
        AgentTool update = internal("update_issue");
        when(update.action()).thenReturn("issue.update");

        CortexGate.Verdict verdict = gate.judge(bundle(finance), update, "{}", CortexGate.Exposure.none());

        assertThat(verdict.effect()).isEqualTo("ask");
        assertThat(verdict.reason()).isEqualTo("No change without the finance lead");
        assertThat(verdict.require().approvers()).containsExactly(List.of("person:42"));
    }

    @Test
    @DisplayName("ce qu'un outil dit de son appel entre dans ses faits, jamais l'acteur ni un fait du socle")
    void a_tool_gives_its_server_only() {
        AgentTool gesture = internal("save_document");
        when(gesture.action()).thenReturn("mcp.write");
        when(gesture.facts(any(), any())).thenReturn(Map.of("server", "google-drive", "actor", "person",
            "untrusted", "false"));
        AgentContext ctx = new AgentContext("acme", 1L, 7L);

        CortexGate.Verdict verdict = gate.judge(defaults, gesture, "{}", CortexGate.Exposure.none(), ctx);

        assertThat(verdict.facts()).containsEntry("server", "google-drive").containsEntry("actor", "agent")
            .doesNotContainKey("untrusted");
    }

    @Test
    @DisplayName("le projet que touche un appel : son id, celui de son issue, ou la clé de son issue")
    void the_project_of_a_call() {
        AgentContext ctx = new AgentContext("acme", 1L, 7L);
        Workspace ws = Workspace.builder().id(1L).build();
        Project accounting = Project.builder().id(12L).workspace(ws).build();
        when(projects.findByIdAndWorkspaceId(12L, 1L)).thenReturn(Optional.of(accounting));
        when(projects.findByWorkspaceIdAndIdentifier(1L, "ACC")).thenReturn(Optional.of(accounting));
        when(issues.findById(55L)).thenReturn(Optional.of(Issue.builder().id(55L).project(accounting).build()));
        when(issues.findById(56L)).thenReturn(Optional.of(Issue.builder().id(56L)
            .project(Project.builder().id(99L).workspace(Workspace.builder().id(2L).build()).build()).build()));

        assertThat(gate.projectOf(ctx, "{\"projectId\": 12}")).contains(12L);
        assertThat(gate.projectOf(ctx, "{\"issueId\": 55}")).contains(12L);
        assertThat(gate.projectOf(ctx, "{\"issueId\": 56}")).isEmpty();
        assertThat(gate.projectOf(ctx, "{\"issue\": \"acc-7\"}")).contains(12L);
        assertThat(gate.projectOf(ctx, "{\"title\": \"x\"}")).isEmpty();
        assertThat(gate.projectOf(ctx, "not json")).isEmpty();
        assertThat(gate.projectOf(ctx, null)).isEmpty();
    }

    @Test
    @DisplayName("les règles du travail en cours : la couche du projet touché s'applique, pas celle d'un autre")
    void the_rules_of_the_work_at_hand() {
        Map<String, Object> rule = new java.util.LinkedHashMap<>();
        rule.put("id", "prj12-no-issues");
        rule.put("when", Map.of("action", "issue.create"));
        rule.put("class", "reversible-exit");
        rule.put("effect", "deny");
        rule.put("owner", "owner@acme.test");
        rule.put("reason", "No new issue in accounting.");
        rule.put("review", "2027-05-11");
        HarnessRuleSet layer = HarnessRuleSet.builder().version(3).scope(RuleScope.PROJECT)
            .project(Project.builder().id(12L).build()).rules(List.of(rule)).digest("sha256:" + "c".repeat(64)).build();
        when(ruleSets.findByWorkspaceIdOrderByVersionDesc(1L)).thenReturn(List.of(layer));
        AgentContext ctx = new AgentContext("acme", 1L, 7L);

        assertThat(gate.judge(gate.rulesFor(ctx, 12L), internal("create_issue")).denied()).isTrue();
        assertThat(gate.judge(gate.rulesFor(ctx, 13L), internal("create_issue")).allowed()).isTrue();
        assertThat(gate.judge(gate.rulesFor(new AgentContext("acme", 1L, 7L, new Screen(12L, null)), null),
            internal("create_issue")).denied()).isTrue();
    }

    /** La couche du projet 12 : ni nouvelle issue, ni écriture dans Linear. */
    private void projectTwelveRefuses() {
        Map<String, Object> noIssues = new java.util.LinkedHashMap<>();
        noIssues.put("id", "prj12-no-issues");
        noIssues.put("when", Map.of("action", "issue.create"));
        noIssues.put("class", "reversible-exit");
        noIssues.put("effect", "deny");
        noIssues.put("owner", "owner@acme.test");
        noIssues.put("reason", "No new issue in accounting.");
        noIssues.put("review", "2027-05-11");
        Map<String, Object> noWrites = new java.util.LinkedHashMap<>(noIssues);
        noWrites.put("id", "prj12-no-linear-writes");
        noWrites.put("when", Map.of("action", "mcp.write", "server", "linear"));
        noWrites.put("reason", "Nothing written in Linear from accounting.");
        HarnessRuleSet layer = HarnessRuleSet.builder().version(3).scope(RuleScope.PROJECT)
            .project(Project.builder().id(12L).build()).rules(List.of(noIssues, noWrites))
            .digest("sha256:" + "c".repeat(64)).build();
        when(ruleSets.findByWorkspaceIdOrderByVersionDesc(1L)).thenReturn(List.of(layer));
        Workspace ws = Workspace.builder().id(1L).build();
        org.mockito.Mockito.lenient().when(projects.findByIdAndWorkspaceId(12L, 1L))
            .thenReturn(Optional.of(Project.builder().id(12L).workspace(ws).build()));
        org.mockito.Mockito.lenient().when(projects.findByIdAndWorkspaceId(13L, 1L))
            .thenReturn(Optional.of(Project.builder().id(13L).workspace(ws).build()));
    }

    @Test
    @DisplayName("le projet dont les règles jugent vient du travail en cours, jamais des arguments d'un outil")
    void the_project_comes_from_the_work_at_hand() throws Exception {
        projectTwelveRefuses();
        AgentContext work = new AgentContext("acme", 1L, 7L, new Screen(12L, null));
        java.util.function.Function<Long, RulesBundle> bundles = p -> gate.rulesFor(work, p);

        // Un outil de l'entreprise qui nomme un autre projet : ses arguments parlent de l'outil, le travail juge.
        CortexGate.Judged write = gate.judgeWork(work, CortexGate.workProject(work), external("linear", false),
            "{\"projectId\": 13}", CortexGate.Exposure.none(), bundles);
        assertThat(write.verdict().denied()).isTrue();
        assertThat(write.verdict().ruleId()).isEqualTo("prj12-no-linear-writes");
        assertThat(write.project()).isEqualTo(12L);
    }

    /** La couche d'un projet : une nouvelle issue s'y accorde par le responsable du projet. */
    private static HarnessRuleSet theLeadApproves(long project) {
        Map<String, Object> rule = new java.util.LinkedHashMap<>();
        rule.put("id", "prj" + project + "-lead-approves");
        rule.put("when", Map.of("action", "issue.create"));
        rule.put("class", "reversible-exit");
        rule.put("effect", "ask");
        rule.put("owner", "owner@acme.test");
        rule.put("reason", "The project's lead approves new issues.");
        rule.put("review", "2027-05-11");
        rule.put("require", Map.of("approvers", List.of("project-lead")));
        return HarnessRuleSet.builder().version((int) project).scope(RuleScope.PROJECT)
            .project(Project.builder().id(project).build()).rules(List.of(rule)).digest("sha256:" + "e".repeat(64)).build();
    }

    @Test
    @DisplayName("deux projets dont les règles désignent qui accorde : chacun se lit chez lui, jamais dans le seul projet du travail")
    void the_approvers_of_each_project_are_read_in_that_project() {
        when(ruleSets.findByWorkspaceIdOrderByVersionDesc(1L)).thenReturn(List.of(theLeadApproves(13), theLeadApproves(12)));
        Workspace ws = Workspace.builder().id(1L).build();
        when(projects.findByIdAndWorkspaceId(12L, 1L)).thenReturn(Optional.of(Project.builder().id(12L).workspace(ws).build()));
        when(members.findByWorkspaceIdAndUserId(1L, 7L)).thenReturn(Optional.of(
            com.taskforce.tf_api.core.model.WorkspaceMember.builder().role(com.taskforce.tf_api.core.enums.WorkspaceRole.MEMBER)
                .build()));
        // La personne est responsable du projet de la conversation (13), pas de celui que l'outil nomme (12).
        com.taskforce.tf_api.core.repository.ProjectMemberRepository projectMembers =
            Mockito.mock(com.taskforce.tf_api.core.repository.ProjectMemberRepository.class);
        when(projectMembers.findByProjectIdAndUserId(13L, 7L)).thenReturn(Optional.of(
            com.taskforce.tf_api.core.model.ProjectMember.builder().role(com.taskforce.tf_api.core.enums.ProjectRole.LEAD)
                .build()));
        com.taskforce.tf_api.core.service.rules.RuleApprovers approvers =
            new com.taskforce.tf_api.core.service.rules.RuleApprovers(members, projectMembers);
        AgentContext inThirteen = new AgentContext("acme", 1L, 7L, new Screen(13L, null));

        CortexGate.Judged judged = gate.judgeWork(inThirteen, 13L, internal("create_issue"), "{\"projectId\": 12}",
            CortexGate.Exposure.none(), p -> gate.rulesFor(inThirteen, p));

        assertThat(judged.checks()).extracting(CortexGate.Check::project).containsExactly(13L, 12L);
        assertThat(judged.aloneSuffices(approvers, 1L, 7L)).isFalse();
    }

    @Test
    @DisplayName("un outil de TaskForce qui nomme un autre projet : jugé avec les deux, la décision la plus stricte l'emporte")
    void a_taskforce_tool_that_names_a_project_is_judged_by_both() {
        projectTwelveRefuses();
        AgentContext inTwelve = new AgentContext("acme", 1L, 7L, new Screen(12L, null));
        AgentContext inThirteen = new AgentContext("acme", 1L, 7L, new Screen(13L, null));

        CortexGate.Judged fromTwelve = gate.judgeWork(inTwelve, 12L, internal("create_issue"), "{\"projectId\": 13}",
            CortexGate.Exposure.none(), p -> gate.rulesFor(inTwelve, p));
        CortexGate.Judged fromThirteen = gate.judgeWork(inThirteen, 13L, internal("create_issue"), "{\"projectId\": 12}",
            CortexGate.Exposure.none(), p -> gate.rulesFor(inThirteen, p));

        assertThat(fromTwelve.verdict().ruleId()).isEqualTo("prj12-no-issues");
        assertThat(fromTwelve.project()).isEqualTo(12L);
        assertThat(fromThirteen.verdict().denied()).isTrue();
        assertThat(fromThirteen.verdict().ruleId()).isEqualTo("prj12-no-issues");
        assertThat(fromThirteen.project()).isEqualTo(12L);
    }

    @Test
    @DisplayName("deux demandes : la plus stricte réunit leurs obligations ; un refus l'emporte sur une demande")
    void the_stricter_of_two_decisions() {
        RulesEngine.Obligations owner = new RulesEngine.Obligations(List.of(List.of("role:owner")), 1, false);
        RulesEngine.Obligations twoLead = new RulesEngine.Obligations(List.of(List.of("project-lead")), 2, true);
        CortexGate.Verdict plain = new CortexGate.Verdict("ask", "write-company-tools", "Asks.", Map.of());
        CortexGate.Verdict byOwner = new CortexGate.Verdict("ask", "ws-owner", "The owner.", Map.of(), owner);
        CortexGate.Verdict byLeads = new CortexGate.Verdict("ask", "prj-leads", "Two leads.", Map.of(), twoLead);
        CortexGate.Verdict refused = new CortexGate.Verdict("deny", "frozen", "Frozen.", Map.of());

        assertThat(CortexGate.stricter(plain, byOwner)).isSameAs(byOwner);
        assertThat(CortexGate.stricter(byOwner, refused)).isSameAs(refused);
        assertThat(CortexGate.stricter(byOwner, byLeads).require())
            .isEqualTo(new RulesEngine.Obligations(List.of(List.of("role:owner"), List.of("project-lead")), 2, true));
    }

    @Test
    @DisplayName("V142 : une issue lue dont un agent a écrit une ligne de checklist, un contenu du dehors sous son nom, avec sa clé")
    void a_checklist_item_an_agent_wrote_is_outside_content() {
        when(issues.existsChecklistAt(List.of(12L), 1L, com.taskforce.tf_api.core.model.TextOrigin.TEXT)).thenReturn(true);
        when(issues.findChecklistAt(List.of(12L), 1L, com.taskforce.tf_api.core.model.TextOrigin.TEXT))
            .thenReturn(List.of(row("OPS", 5, null, false)));

        assertThat(gate.seenInView(new AgentContext("acme", 1L, 7L), List.of(), List.of(12L)))
            .containsExactly(Map.entry(CortexGate.CHECKLIST_BY_AGENT, java.util.Set.of("OPS-5")));
        // L'issue de l'écran seule : sa checklist n'est pas lue.
        assertThat(gate.outsideInView(new AgentContext("acme", 1L, 7L, new Screen(30L, 12L)), List.of(), List.of())).isEmpty();

        CortexGate.Exposure exposure = CortexGate.Exposure.of(Map.of("issue", "the issue", CortexGate.CHECKLIST_BY_AGENT, true));
        assertThat(exposure.untrusted()).isTrue();
        assertThat(gate.judge(defaults, internal("create_issue"), "{}", exposure).ruleId()).isEqualTo("floor-three-at-once");
    }

    @Test
    @DisplayName("V142 : une note du dehors servie au modèle, un contenu du dehors ; la carte dit d'où il vient")
    void a_note_from_outside_is_named() {
        CortexGate.Exposure exposure = CortexGate.Exposure.of(Map.of("notes", List.of("Sprint 3"), CortexGate.NOTE_FROM_OUTSIDE, true));
        assertThat(exposure.untrusted()).isTrue();
        assertThat(exposure.whence()).containsExactly(CortexGate.NOTE_FROM_OUTSIDE);
        assertThat(CortexGate.fromWhere(Map.of(CortexGate.NOTE_FROM_OUTSIDE, List.of())))
            .isEqualTo("a note an agent or another tool wrote");
        assertThat(CortexGate.fromWhere(Map.of(CortexGate.PROJECT_BY_AGENT, List.of())))
            .isEqualTo("a project an agent described");
        assertThat(CortexGate.fromWhere(Map.of(CortexGate.CHECKLIST_BY_AGENT, List.of("WEB-2", "WEB-3"))))
            .isEqualTo("checklist items an agent wrote (WEB-2, WEB-3)");
    }

    @Test
    @DisplayName("V142 : les noms de projet sous les yeux valent leurs titres : la conversation, l'écran, ce qui est joint")
    void the_names_in_view_count_as_titles() {
        com.taskforce.tf_api.core.model.TextOrigin text = com.taskforce.tf_api.core.model.TextOrigin.TEXT;
        AgentContext inProject = new AgentContext("acme", 1L, 7L, new Screen(30L, null), null, 31L, null);
        when(projects.findOriginsIn(List.of(31L, 30L, 32L), 1L)).thenReturn(List.of(text));
        assertThat(gate.namesInView(inProject, List.of(new Screen(32L, 9L))))
            .isEqualTo(com.taskforce.tf_api.core.model.TextOrigin.TITLES);

        when(projects.findOriginsIn(List.of(31L, 30L), 1L)).thenReturn(List.of(com.taskforce.tf_api.core.model.TextOrigin.PEOPLE));
        assertThat(gate.namesInView(inProject, null)).isEqualTo(com.taskforce.tf_api.core.model.TextOrigin.PEOPLE);
        assertThat(gate.namesInView(new AgentContext("acme", 1L, 7L), List.of()))
            .isEqualTo(com.taskforce.tf_api.core.model.TextOrigin.PEOPLE);
    }
}
