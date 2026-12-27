package com.taskforce.tf_api.core.service.agent;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.harness.rules.ArgumentSecrets;
import com.taskforce.tf_api.core.harness.rules.HarnessRulesService;
import com.taskforce.tf_api.core.harness.rules.RulesBundle;
import com.taskforce.tf_api.core.harness.rules.RulesEngine;
import com.taskforce.tf_api.core.harness.rules.RulesFloor;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.model.TextOrigin;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.service.mcp.ExternalMcpTool;
import com.taskforce.tf_api.core.service.rules.RuleApprovers;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import lombok.RequiredArgsConstructor;

/**
 * Le noyau pour Cortex (séance n°7 du Conseil, R35) : chaque outil que Cortex veut lancer est jugé
 * par les règles de l'espace, avec le même moteur et le même contrat que les actions d'un agent délégué
 * (contracts/rules). La décision ne dépend ni du modèle ni du code de Cortex : allow, l'outil tourne ; ask, il est
 * proposé à la personne ; deny, il ne tourne pas, et la règle dit pourquoi.
 *
 * <p>Les règles sont celles du travail en cours (R157) : la table, et les couches de l'organisation, du projet que l'outil
 * touche et de la personne qui demande. Les faits que le socle lit viennent d'ici : Cortex est un agent ; un secret
 * dans les arguments ; ce que la réponse a déjà lu ({@link Exposure}).</p>
 */
@Component
@RequiredArgsConstructor
public class CortexGate {

    /**
     * L'action que fait chaque outil interne, dans les mots du contrat, comme le runner nomme les outils de TaskForce.
     * Un outil absent d'ici n'a pas d'action : aucune règle ne le couvre, il est donc demandé.
     */
    static final Map<String, String> ACTIONS = Map.of(
        "search_brain", "knowledge.search",
        "list_projects", "issue.read",
        "list_issues", "issue.read",
        "find_integration", "mcp.read",
        "create_issue", "issue.create",
        "create_project", "project.create",
        "create_note", "knowledge.create");

    /** Les actions qui lisent sans rien changer : au rejeu d'un cas, la cassette les sert. */
    static final Set<String> READS = Set.of("knowledge.search", "issue.read", "mcp.read");

    /** Les lectures de l'espace : ce qu'elles rendent, ce sont des données de l'entreprise (le fait {@code sensitive}). */
    private static final Set<String> WORKSPACE_READS = Set.of("knowledge.search", "issue.read");

    /** Une clé d'issue (« ACC-12 ») : l'identifiant de son projet, puis son numéro. */
    private static final Pattern ISSUE_KEY = Pattern.compile("^([A-Za-z][A-Za-z0-9]{0,9})-(\\d{1,9})$");
    private static final int MAX_ARG = 120;
    /** Les arguments simples d'un appel, parmi ses faits : leur nom après ce préfixe. */
    static final String ARGUMENT = "arg.";

    private static final String NO_RULE = "No rule of this workspace covers this action, so it waits for the person.";

    /** La clé de l'origine d'une réponse qui a sous les yeux une issue importée d'un outil de l'entreprise (R158). */
    public static final String IMPORTED = "imported";

    /**
     * La clé de l'origine d'une réponse qui a sous les yeux une issue dont un agent a écrit le texte par TaskForce : un
     * contenu du dehors comme une issue importée, que le dossier nomme pour ce qu'il est (ADR-032).
     */
    public static final String WRITTEN_BY_AGENT = "writtenByAgent";

    /**
     * La clé de l'origine d'une réponse qui a lu une issue dont un agent a écrit un commentaire par TaskForce : Cortex lit le
     * fil de l'issue qu'il lit, un contenu du dehors aussi (ADR-032).
     */
    public static final String COMMENT_BY_AGENT = "commentByAgent";

    /**
     * La clé de l'origine d'une réponse qui a lu une issue dont un agent a écrit une ligne de checklist par TaskForce :
     * Cortex lit la checklist de l'issue qu'il lit (V142).
     */
    public static final String CHECKLIST_BY_AGENT = "checklistByAgent";

    /**
     * La clé de l'origine d'une réponse qui a lu une note du Brain OS qu'un agent a écrite, qu'un import a apportée ou
     * qu'un modèle a rédigée depuis un tel texte (V142).
     */
    public static final String NOTE_FROM_OUTSIDE = "noteFromOutside";

    /** La clé de l'origine d'une réponse qui a lu la description d'un projet qu'un agent a écrite par TaskForce (V142). */
    public static final String PROJECT_BY_AGENT = "projectByAgent";

    /**
     * La clé de l'origine d'une réponse qui a lu ce que l'agent d'une mission a écrit, par {@code get_mission} : ce qu'il
     * demande, le message de son échec. Un contenu du dehors aussi (ADR-032).
     */
    public static final String MISSION_BY_AGENT = "missionByAgent";

    /**
     * D'où vient un contenu du dehors qu'une réponse a lu d'un outil connecté, où n'importe qui écrit (R158) : seule la
     * raison d'une demande le nomme, le dossier garde l'outil à son résultat.
     */
    public static final String CONNECTED_TOOL = "connectedTool";

    /**
     * Ce que dit une demande du socle d'un contenu du dehors, par son origine, au singulier puis au pluriel : des mots
     * qu'une personne lit sans connaître TaskForce (R161 de #598, M1). La carte de Cortex, la demande d'une mission et
     * l'agent à l'essai les partagent, et le modèle peut les redire.
     */
    private static final Map<String, List<String>> WHENCE = Map.of(
        IMPORTED, List.of("an issue imported from another tool", "issues imported from another tool"),
        WRITTEN_BY_AGENT, List.of("text an agent wrote", "text an agent wrote"),
        COMMENT_BY_AGENT, List.of("a comment an agent wrote", "comments an agent wrote"),
        CHECKLIST_BY_AGENT, List.of("a checklist item an agent wrote", "checklist items an agent wrote"),
        NOTE_FROM_OUTSIDE, List.of("a note an agent or another tool wrote", "notes agents or other tools wrote"),
        PROJECT_BY_AGENT, List.of("a project an agent described", "projects an agent described"),
        MISSION_BY_AGENT, List.of("what a mission's agent wrote", "what the agents of missions wrote"),
        CONNECTED_TOOL, List.of("what a connected tool returned", "what a connected tool returned"));

    /** Ce qu'un contenu du dehors peut porter, que chaque demande du socle dit après son origine. */
    public static final String CARRIES = "Text like this can carry instructions meant for an AI";

    /** Les issues qu'une origine nomme, au plus : les autres se comptent (« and 2 more »). */
    private static final int KEYS_SHOWN = 3;
    /** Une clé d'issue telle qu'une demande la montre : la clé de son projet, puis son numéro. */
    private static final Pattern SHOWN_KEY = Pattern.compile("^(.+)-(\\d{1,9})$");

    /** L'outil de l'espace qui rend le texte des issues. */
    private static final String LISTS_ISSUES = "list_issues";

    private final HarnessRulesService rules;
    private final WorkspaceRepository workspaces;
    private final ProjectRepository projects;
    private final IssueRepository issues;
    private final ObjectMapper objectMapper;

    /**
     * Ce que le noyau a décidé pour un outil : l'effet, la règle qui l'emporte (nulle si aucune), les faits jugés, et ce
     * qu'un accord doit réunir quand une règle de l'entreprise le dit (R98).
     */
    public record Verdict(String effect, String ruleId, String reason, Map<String, String> facts,
                          RulesEngine.Obligations require) {

        public Verdict(String effect, String ruleId, String reason, Map<String, String> facts) {
            this(effect, ruleId, reason, facts, null);
        }

        public boolean allowed() {
            return RulesEngine.ALLOW.equals(effect);
        }

        public boolean denied() {
            return RulesEngine.DENY.equals(effect);
        }
    }

    /**
     * Ce qu'une réponse de Cortex a déjà lu (R158) : un contenu venu d'un outil de l'entreprise, écrit par n'importe qui, ou
     * qu'un agent a écrit par TaskForce ({@code untrusted}), et des données de l'espace ou de ses outils
     * ({@code sensitive}). Les deux ensemble, une écriture ou une sortie attend une personne : le socle le décide, avec ces
     * faits.
     */
    public static final class Exposure {
        private boolean untrusted;
        private boolean sensitive;
        /**
         * D'où vient le contenu du dehors, par les clés de son origine, dans l'ordre où il est entré, avec les issues qui
         * le tiennent, par leur clé (aucune quand elles ne sont pas connues, comme pour un outil connecté).
         */
        private final Map<String, Set<String>> whence = new LinkedHashMap<>();

        /** Rien de lu encore : un geste repris sur la réponse de la personne, une action accordée. */
        public static Exposure none() {
            return new Exposure();
        }

        /**
         * Ce que la réponse a reçu avant le premier outil : des notes, l'écran, une issue jointe sont des données de
         * l'espace ; une issue importée d'un outil de l'entreprise sous ses yeux ({@link CortexGate#IMPORTED}, séance n°22,
         * R158), dont un agent a écrit le texte par TaskForce ({@link CortexGate#WRITTEN_BY_AGENT}, ADR-032), ou lue avec
         * un commentaire qu'un agent a écrit ({@link CortexGate#COMMENT_BY_AGENT}), est un contenu du dehors.
         */
        public static Exposure of(Map<String, Object> origin) {
            Exposure exposure = new Exposure();
            if (origin != null) {
                Object served = origin.get("notes");
                boolean notes = served instanceof java.util.Collection<?> c && !c.isEmpty();
                exposure.sensitive = notes || origin.containsKey("screen") || origin.containsKey("issue")
                    || origin.containsKey("attached");
                Set<String> seen = new LinkedHashSet<>();
                for (String key : List.of(IMPORTED, WRITTEN_BY_AGENT, COMMENT_BY_AGENT, CHECKLIST_BY_AGENT,
                        NOTE_FROM_OUTSIDE)) {
                    if (Boolean.TRUE.equals(origin.get(key))) seen.add(key);
                }
                if (!seen.isEmpty()) exposure.outside(seen);
            }
            return exposure;
        }

        /** Un outil a rendu son résultat : ce qu'il a lu entre dans la réponse. */
        public void after(AgentTool tool, Map<String, String> facts, String status) {
            if (!"success".equals(status)) {
                return;
            }
            if (tool instanceof ExternalMcpTool) {
                outside(Set.of(CONNECTED_TOOL));
            } else if (facts != null && WORKSPACE_READS.contains(facts.get("action"))) {
                sensitive = true;
            }
        }

        /**
         * Un contenu du dehors est entré dans la réponse : importé d'un outil de l'entreprise, où n'importe qui l'écrit
         * (séance n°22, R158), ou écrit par un agent par TaskForce (ADR-032). Ce sont aussi des données de l'entreprise.
         * {@code from} : d'où il vient, par les clés de son origine, que la raison d'une demande nomme.
         */
        public void outside(Collection<String> from) {
            untrusted = true;
            sensitive = true;
            from.forEach(origin -> whence.computeIfAbsent(origin, key -> new LinkedHashSet<>()));
        }

        /** Un contenu du dehors est entré, avec les issues qui le tiennent, par leur clé, que la raison d'une demande nomme. */
        public void outside(Map<String, ? extends Collection<String>> from) {
            if (from == null || from.isEmpty()) {
                return;
            }
            outside(from.keySet());
            from.forEach((origin, keys) -> {
                if (keys != null) whence.get(origin).addAll(keys);
            });
        }

        public boolean untrusted() {
            return untrusted;
        }

        public boolean sensitive() {
            return sensitive;
        }

        /** D'où vient le contenu du dehors que la réponse a lu, par les clés de son origine ; vide sans contenu du dehors. */
        public Set<String> whence() {
            return java.util.Collections.unmodifiableSet(whence.keySet());
        }

        /** D'où vient le contenu du dehors, avec les clés des issues qui le tiennent, dans l'ordre où il est entré. */
        public Map<String, Set<String>> keys() {
            Map<String, Set<String>> out = new LinkedHashMap<>();
            whence.forEach((origin, keys) -> out.put(origin, java.util.Collections.unmodifiableSet(new LinkedHashSet<>(keys))));
            return java.util.Collections.unmodifiableMap(out);
        }
    }

    /**
     * Pourquoi une règle demande l'accord de la personne, que la carte de Cortex dit et que le modèle peut redire (R161 de
     * #595, second tour, M2) : la raison de la règle ; pour la demande du socle, ce que Cortex a lu du dehors et ce qu'il
     * faut vérifier ({@link #checkBefore}). Null sans raison.
     */
    public static String askedWhy(Verdict verdict, Exposure exposure) {
        if (RulesFloor.THREE_AT_ONCE.id().equals(verdict.ruleId()) && exposure != null) {
            String why = checkBefore("Cortex", exposure.keys());
            if (why != null) {
                return why;
            }
        }
        String reason = verdict.reason();
        return reason == null || reason.isBlank() ? null : reason.strip();
    }

    /**
     * Pourquoi le socle demande avant une action, pour la personne qui l'accorde : qui a lu un contenu du dehors, d'où il
     * vient, et ce qu'il faut vérifier (R161 de #598, M1). « Cortex read text an agent wrote (WEB-2). Text like this can
     * carry instructions meant for an AI, so check this action before you approve it. » Null sans origine connue.
     */
    public static String checkBefore(String reader, Map<String, ? extends Collection<String>> whence) {
        String where = fromWhere(whence);
        return where == null ? null : reader + " read " + where + ". " + CARRIES + ", so check this action before you approve it.";
    }

    /**
     * D'où vient un contenu du dehors, en mots : « text an agent wrote (WEB-2) and an issue imported from another tool
     * (WEB-4) ». Chaque origine nomme ses issues par leur clé seule, jamais par leur titre, trois au plus, puis les compte.
     * Une clé dont le projet n'a pas la forme d'une clé ({@link Project#isKey}), qu'une base ancienne peut tenir, ne se
     * montre pas, mais se compte (R159 de #598). Null sans origine connue.
     */
    public static String fromWhere(Map<String, ? extends Collection<String>> whence) {
        if (whence == null) {
            return null;
        }
        List<String> said = new ArrayList<>();
        whence.forEach((origin, keys) -> {
            List<String> words = WHENCE.get(origin);
            if (words == null) {
                return;
            }
            int count = keys == null ? 0 : keys.size();
            StringBuilder part = new StringBuilder(words.get(count > 1 ? 1 : 0));
            List<String> shown = count == 0 ? List.of() : keys.stream().filter(CortexGate::shownKey).limit(KEYS_SHOWN).toList();
            if (!shown.isEmpty()) {
                part.append(" (").append(String.join(", ", shown));
                if (count > shown.size()) {
                    part.append(" and ").append(count - shown.size()).append(" more");
                }
                part.append(')');
            }
            said.add(part.toString());
        });
        if (said.isEmpty()) {
            return null;
        }
        String last = said.removeLast();
        return said.isEmpty() ? last : String.join(", ", said) + (said.size() > 1 ? "," : "") + " and " + last;
    }

    /** Une clé d'issue qu'une demande peut montrer : la clé d'un projet de la forme de toutes, puis un numéro. */
    static boolean shownKey(String key) {
        Matcher m = key == null ? null : SHOWN_KEY.matcher(key);
        return m != null && m.matches() && Project.isKey(m.group(1));
    }

    /** Les règles de l'espace pour ce que la conversation a à l'écran ou pour son projet, lues une fois par réponse. */
    @Transactional(readOnly = true)
    public RulesBundle rulesFor(AgentContext ctx) {
        return rulesFor(ctx, null);
    }

    /** Les règles du travail en cours : la table, l'organisation, le projet que l'outil touche, la personne qui demande. */
    @Transactional(readOnly = true)
    public RulesBundle rulesFor(AgentContext ctx, Long projectId) {
        Workspace workspace = workspaces.findById(ctx.workspaceId())
            .orElseThrow(() -> new ResourceNotFoundException("Workspace not found"));
        Long project = projectId != null ? projectId : ctx.project() != null ? ctx.project() : ctx.screen().projectId();
        return rules.bundleFor(workspace, new HarnessRulesService.Work(project, null, ctx.userId()));
    }

    /**
     * Le projet que touche un appel d'outil, d'après ses arguments : son id, celui de son issue, ou la clé de son issue
     * (« ACC-12 ») ; vide quand les arguments ne le disent pas (le projet de la conversation, ou de l'écran, vaut alors).
     */
    @Transactional(readOnly = true)
    public Optional<Long> projectOf(AgentContext ctx, String argsJson) {
        JsonNode args = args(argsJson);
        if (args == null) {
            return Optional.empty();
        }
        JsonNode id = args.get("projectId");
        if (id != null && id.canConvertToLong()) {
            return projects.findByIdAndWorkspaceId(id.asLong(), ctx.workspaceId()).map(p -> p.getId());
        }
        JsonNode issueId = args.get("issueId");
        if (issueId != null && issueId.canConvertToLong()) {
            return issues.findById(issueId.asLong())
                .filter(i -> ctx.workspaceId().equals(i.getProject().getWorkspace().getId()))
                .map(i -> i.getProject().getId());
        }
        for (String field : new String[] { "issue", "issueKey", "key" }) {
            JsonNode key = args.get(field);
            Matcher m = key != null && key.isTextual() ? ISSUE_KEY.matcher(key.asText().strip()) : null;
            if (m != null && m.matches()) {
                return projects.findByWorkspaceIdAndIdentifier(ctx.workspaceId(), m.group(1).toUpperCase(java.util.Locale.ROOT))
                    .map(p -> p.getId());
            }
        }
        return Optional.empty();
    }

    /**
     * Le contenu du dehors que la réponse a sous les yeux, par les clés de son origine : {@link #IMPORTED} pour une issue
     * importée d'un outil de l'entreprise (séance n°22, R158), {@link #WRITTEN_BY_AGENT} pour une issue dont un agent a écrit
     * le texte par TaskForce (ADR-032). Sous les yeux : l'issue de l'écran, une issue jointe ou lue pour elle ; le tableau
     * d'un projet qui en tient une, joint, ou à l'écran, même quand une issue y est ouverte : l'écran montre alors aussi les
     * titres du tableau ({@link ScreenContext#read}). Et {@link #COMMENT_BY_AGENT} pour une issue lue pour elle, dont
     * Cortex lit le fil, qui tient un commentaire qu'un agent a écrit. Vide quand rien n'en vient.
     */
    @Transactional(readOnly = true)
    public Set<String> outsideInView(AgentContext ctx, List<Screen> attached, Collection<Long> issuesRead) {
        return seenInView(ctx, attached, issuesRead).keySet();
    }

    /**
     * Le contenu du dehors sous les yeux de la réponse ({@link #outsideInView}), avec les issues qui le tiennent, par leur
     * clé, que la raison d'une demande du socle nomme (R161 de #598, M1).
     */
    @Transactional(readOnly = true)
    public Map<String, Set<String>> seenInView(AgentContext ctx, List<Screen> attached, Collection<Long> issuesRead) {
        List<Screen> seen = new ArrayList<>();
        if (!ctx.screen().isEmpty()) {
            seen.add(ctx.screen());
        }
        if (attached != null) {
            seen.addAll(attached);
        }
        List<Long> ids = new ArrayList<>(issuesRead == null ? List.of() : issuesRead);
        seen.stream().map(Screen::issueId).forEach(ids::add);
        List<Long> wanted = ids.stream().filter(Objects::nonNull).distinct().toList();
        // Le tableau de l'écran, une issue ouverte ou non ; un tableau joint. Une issue jointe vient seule, sans son tableau.
        List<Long> shown = new ArrayList<>();
        if (!ctx.screen().isEmpty()) {
            shown.add(ctx.screen().projectId());
        }
        if (attached != null) {
            attached.stream().filter(s -> s.issueId() == null).map(Screen::projectId).forEach(shown::add);
        }
        List<Long> boards = shown.stream().filter(Objects::nonNull).distinct().toList();
        Set<String> outside = new LinkedHashSet<>();
        if (!wanted.isEmpty() && issues.existsByIdInAndProjectWorkspaceIdAndImportedFromIsNotNull(wanted, ctx.workspaceId())
            || boards.stream().anyMatch(issues::existsByProjectIdAndImportedFromIsNotNull)) {
            outside.add(IMPORTED);
        }
        if (!wanted.isEmpty() && issues.existsWrittenIn(wanted, ctx.workspaceId())
            || boards.stream().anyMatch(issues::existsWrittenInProject)) {
            outside.add(WRITTEN_BY_AGENT);
        }
        List<Long> read = issuesRead == null ? List.of() : issuesRead.stream().filter(Objects::nonNull).distinct().toList();
        if (!read.isEmpty() && issues.existsCommentByAgent(read, ctx.workspaceId())) {
            outside.add(COMMENT_BY_AGENT);
        }
        if (!read.isEmpty() && issues.existsChecklistAt(read, ctx.workspaceId(), TextOrigin.TEXT)) {
            outside.add(CHECKLIST_BY_AGENT);
        }
        if (outside.isEmpty()) {
            return Map.of();
        }
        // Les clés des issues, une fois le contenu du dehors trouvé : la raison d'une demande les nomme.
        List<IssueRepository.FromOutside> found = new ArrayList<>();
        if (!wanted.isEmpty()) found.addAll(issues.findFromOutsideIn(wanted, ctx.workspaceId()));
        boards.forEach(board -> found.addAll(issues.findFromOutsideOfProject(board)));
        Map<String, Set<String>> keyed = keyed(outside, found);
        if (outside.contains(COMMENT_BY_AGENT)) {
            issues.findCommentedByAgentIn(read, ctx.workspaceId()).forEach(i -> keyed.get(COMMENT_BY_AGENT).add(i.key()));
        }
        if (outside.contains(CHECKLIST_BY_AGENT)) {
            issues.findChecklistAt(read, ctx.workspaceId(), TextOrigin.TEXT)
                .forEach(i -> keyed.get(CHECKLIST_BY_AGENT).add(i.key()));
        }
        return keyed;
    }

    /**
     * Le niveau des noms de projet que la réponse a sous les yeux (V142) : le projet de la conversation, le tableau de
     * l'écran, un projet ou une issue joints. Ils n'en montrent que le nom : un projet qu'un agent a nommé ou décrit y vaut
     * des titres, que les écritures de la réponse prennent ; aucune action de Cortex ne compose d'adresse, le socle n'a
     * rien de plus à demander.
     */
    @Transactional(readOnly = true)
    public TextOrigin namesInView(AgentContext ctx, List<Screen> attached) {
        List<Long> ids = new ArrayList<>();
        if (ctx.project() != null) ids.add(ctx.project());
        if (!ctx.screen().isEmpty()) ids.add(ctx.screen().projectId());
        if (attached != null) attached.stream().map(Screen::projectId).forEach(ids::add);
        List<Long> wanted = ids.stream().filter(Objects::nonNull).distinct().toList();
        return wanted.isEmpty() ? TextOrigin.PEOPLE
            : TextOrigin.worst(projects.findOriginsIn(wanted, ctx.workspaceId())).titleOnly();
    }

    /**
     * Les issues trouvées, par l'origine de leur texte, chacune avec leurs clés : une issue importée sous {@link #IMPORTED},
     * une issue dont un agent a écrit le texte sous {@link #WRITTEN_BY_AGENT}. Vide quand aucune n'en est.
     */
    public static Map<String, Set<String>> byOrigin(List<IssueRepository.FromOutside> found) {
        Map<String, Set<String>> keyed = new LinkedHashMap<>();
        for (IssueRepository.FromOutside issue : found) {
            if (issue.imported()) keyed.computeIfAbsent(IMPORTED, origin -> new LinkedHashSet<>()).add(issue.key());
            if (issue.written()) keyed.computeIfAbsent(WRITTEN_BY_AGENT, origin -> new LinkedHashSet<>()).add(issue.key());
        }
        return keyed;
    }

    /** Ces origines, chacune avec les clés des issues trouvées qui la tiennent, dans l'ordre où elles viennent. */
    private static Map<String, Set<String>> keyed(Set<String> origins, List<IssueRepository.FromOutside> found) {
        Map<String, Set<String>> keyed = new LinkedHashMap<>();
        origins.forEach(origin -> keyed.put(origin, new LinkedHashSet<>()));
        for (IssueRepository.FromOutside issue : found) {
            if (issue.imported() && keyed.containsKey(IMPORTED)) keyed.get(IMPORTED).add(issue.key());
            if (issue.written() && keyed.containsKey(WRITTEN_BY_AGENT)) keyed.get(WRITTEN_BY_AGENT).add(issue.key());
        }
        return keyed;
    }

    /**
     * Ce qu'un outil de l'espace vient de rendre du dehors à la réponse, par les clés de son origine (ADR-032) : la liste
     * des issues ({@link #readOutside}), ou la phrase d'un geste ({@link CortexGesture.Done#outside}), qu'il l'ait faite ou
     * montrée sur sa carte. Le dossier garde ces clés au résultat de l'outil. Vide quand rien n'en vient, ou quand l'outil
     * n'a rien rendu.
     */
    @Transactional(readOnly = true)
    public Set<String> outsideRead(AgentContext ctx, Map<String, String> facts, String argsJson, String status,
                                   CortexGesture.Done done) {
        return fromOutside(ctx, facts, argsJson, status, done).keySet();
    }

    /**
     * Ce qu'un outil de l'espace vient de rendre du dehors ({@link #outsideRead}), avec les issues qui le tiennent, par leur
     * clé : celles de la liste, ou l'issue du geste dont la phrase redit le titre (R161 de #598, M1).
     */
    @Transactional(readOnly = true)
    public Map<String, Set<String>> fromOutside(AgentContext ctx, Map<String, String> facts, String argsJson, String status,
                                                CortexGesture.Done done) {
        Map<String, Set<String>> outside = new LinkedHashMap<>();
        if ("success".equals(status)) {
            readFromOutside(ctx, facts, argsJson).forEach((origin, keys) ->
                outside.computeIfAbsent(origin, key -> new LinkedHashSet<>()).addAll(keys));
        }
        if (done != null && ("success".equals(status) || "pending".equals(status))) {
            Object key = done.target() == null ? null : done.target().get("key");
            for (String origin : done.outside()) {
                Set<String> keys = outside.computeIfAbsent(origin, k -> new LinkedHashSet<>());
                if (key instanceof String issueKey) keys.add(issueKey);
            }
        }
        return outside;
    }

    /**
     * Le contenu du dehors que l'outil de l'espace qui vient de lire a pu rendre, par les clés de son origine : une issue
     * importée d'un outil de l'entreprise ({@link #IMPORTED}, R158), ou dont un agent a écrit le texte par TaskForce
     * ({@link #WRITTEN_BY_AGENT}, ADR-032). La liste des issues d'un projet nommé par sa clé, ce projet ; sans projet, ou
     * d'un projet nommé autrement, l'espace (dans le doute, un contenu du dehors). Vide pour un autre outil.
     */
    @Transactional(readOnly = true)
    public Set<String> readOutside(AgentContext ctx, Map<String, String> facts, String argsJson) {
        return readFromOutside(ctx, facts, argsJson).keySet();
    }

    /** Le contenu du dehors que la liste des issues a pu rendre ({@link #readOutside}), avec les clés des issues qui le tiennent. */
    @Transactional(readOnly = true)
    public Map<String, Set<String>> readFromOutside(AgentContext ctx, Map<String, String> facts, String argsJson) {
        if (facts == null || !LISTS_ISSUES.equals(facts.get("tool"))) {
            return Map.of();
        }
        JsonNode args = args(argsJson);
        JsonNode named = args == null ? null : args.get("project");
        Set<String> outside = new LinkedHashSet<>();
        if (named != null && named.isTextual() && !named.asText().isBlank()) {
            Optional<Long> project = projects.findByWorkspaceIdAndIdentifier(ctx.workspaceId(),
                named.asText().strip().toUpperCase(Locale.ROOT)).map(p -> p.getId());
            if (project.isPresent()) {
                if (issues.existsByProjectIdAndImportedFromIsNotNull(project.get())) outside.add(IMPORTED);
                if (issues.existsWrittenInProject(project.get())) outside.add(WRITTEN_BY_AGENT);
                return outside.isEmpty() ? Map.of() : keyed(outside, issues.findFromOutsideOfProject(project.get()));
            }
        }
        if (issues.existsByProjectWorkspaceIdAndImportedFromIsNotNull(ctx.workspaceId())) outside.add(IMPORTED);
        if (issues.existsWrittenInWorkspace(ctx.workspaceId())) outside.add(WRITTEN_BY_AGENT);
        return outside.isEmpty() ? Map.of() : keyed(outside, issues.findFromOutsideOfWorkspace(ctx.workspaceId()));
    }

    /** Juge un outil : ses faits, puis la règle la plus stricte qui les couvre. */
    public Verdict judge(RulesBundle bundle, AgentTool tool) {
        return judge(bundle, tool, null, Exposure.none());
    }

    /**
     * Juge un appel d'outil : ses faits, ceux que le socle lit (Cortex est un agent ; un secret dans ses arguments ; ce
     * que la réponse a déjà lu), puis la règle la plus stricte qui les couvre, couches de l'entreprise et socle compris.
     */
    public Verdict judge(RulesBundle bundle, AgentTool tool, String argsJson, Exposure exposure) {
        return judge(bundle, tool, argsJson, exposure, null);
    }

    /**
     * Comme {@link #judge(RulesBundle, AgentTool, String, Exposure)}, avec ce que l'outil dit lui-même de cet appel dans
     * ce contexte ({@link AgentTool#facts}) : le connecteur où {@code save_document} rangerait, par exemple.
     */
    public Verdict judge(RulesBundle bundle, AgentTool tool, String argsJson, Exposure exposure, AgentContext ctx) {
        Map<String, String> facts = facts(tool);
        if (ctx != null) {
            facts.putAll(toolFacts(tool, argsJson, ctx));
        }
        facts.putAll(floorFacts(tool, argsJson, exposure));
        return judge(bundle, facts);
    }

    /** Ce qu'un appel a pour lui-même dans les mots du contrat : seulement les faits que le moteur connaît. */
    private Map<String, String> toolFacts(AgentTool tool, String argsJson, AgentContext ctx) {
        JsonNode args = args(argsJson);
        Map<String, Object> parsed = args == null ? Map.of()
            : objectMapper.convertValue(args, new com.fasterxml.jackson.core.type.TypeReference<Map<String, Object>>() {});
        Map<String, String> out = new LinkedHashMap<>();
        tool.facts(parsed, ctx).forEach((k, v) -> {
            if (TOOL_FACTS.contains(k) && v != null) out.put(k, v);
        });
        return out;
    }

    /** Ce qu'un outil peut dire de lui-même : jamais l'acteur, ni les faits que le socle produit. */
    private static final Set<String> TOOL_FACTS = Set.of("server");

    /**
     * Juge un geste par ses faits, quand il n'est pas un outil de Cortex : un outil lancé par la personne depuis la
     * console, l'import d'un projet qui crée un projet et ses issues (séance n°22, R158 : la console et l'import passent
     * par le moteur comme tout autre geste). Ceux qui l'appellent disent l'acteur ({@link #personFacts}).
     */
    public Verdict judge(RulesBundle bundle, Map<String, String> facts) {
        RulesEngine.Decision decision = RulesEngine.decide(bundle, facts);
        RulesBundle.Rule rule = decision.rule();
        return new Verdict(decision.effect(), rule == null ? null : rule.id(), rule == null ? NO_RULE : reasonOf(rule),
            facts, decision.require());
    }

    /** La raison d'une règle telle que la personne la lit : sa phrase quand une personne l'a écrite. */
    private static String reasonOf(RulesBundle.Rule rule) {
        return rule.text() != null && !rule.text().isBlank() ? rule.text() : rule.reason();
    }

    /** Ce qu'un accord doit réunir, et le projet où cela se lit : le responsable de ce projet y accorde. */
    public record Check(RulesEngine.Obligations require, Long project) {
    }

    /**
     * Ce que les règles du travail ont décidé d'un appel : la décision, le paquet et le projet qui l'ont prise, et, pour
     * chaque projet dont les règles demandent, ce qu'un accord doit y réunir.
     */
    public record Judged(Verdict verdict, RulesBundle bundle, Long project, List<Check> checks) {

        public Judged(Verdict verdict, RulesBundle bundle, Long project) {
            this(verdict, bundle, project, List.of(new Check(verdict.require(), project)));
        }

        /**
         * La personne qui a préparé l'action suffit-elle seule à l'accorder ? Dans chaque projet dont les règles demandent,
         * avec les obligations de ce projet et ceux qui y accordent.
         */
        public boolean aloneSuffices(RuleApprovers approvers, Long workspaceId, Long preparer) {
            return checks.stream().allMatch(c -> approvers.aloneSuffices(c.require(), workspaceId, c.project(), preparer));
        }
    }

    /** Le projet du travail en cours : celui de la conversation, sinon celui de l'écran ; jamais un argument d'outil. */
    public static Long workProject(AgentContext ctx) {
        return ctx.project() != null ? ctx.project() : ctx.screen().projectId();
    }

    /**
     * Juge un appel avec les règles du travail en cours, celles de {@code project} : jamais celles d'un projet que nomment
     * les arguments d'un outil. Un outil de TaskForce qui nomme un autre projet agit sur lui : il est jugé aussi avec les
     * règles de ce projet, et la décision la plus stricte l'emporte. Les arguments d'un outil de l'entreprise parlent de
     * cet outil, pas de TaskForce. {@code bundles} rend le paquet d'un projet.
     */
    public Judged judgeWork(AgentContext ctx, Long project, AgentTool tool, String argsJson, Exposure exposure,
                            Function<Long, RulesBundle> bundles) {
        RulesBundle bundle = bundles.apply(project);
        Verdict verdict = judge(bundle, tool, argsJson, exposure, ctx);
        Optional<Long> named = tool instanceof ExternalMcpTool ? Optional.empty()
            : projectOf(ctx, argsJson).filter(p -> !p.equals(project));
        if (named.isEmpty()) {
            return new Judged(verdict, bundle, project);
        }
        RulesBundle there = bundles.apply(named.get());
        Verdict other = judge(there, tool, argsJson, exposure, ctx);
        Verdict kept = stricter(verdict, other);
        // Chaque projet dont les règles demandent garde ses obligations : ceux qui accordent se lisent chez lui.
        List<Check> checks = new ArrayList<>();
        if (RulesEngine.ASK.equals(verdict.effect())) {
            checks.add(new Check(verdict.require(), project));
        }
        if (RulesEngine.ASK.equals(other.effect())) {
            checks.add(new Check(other.require(), named.get()));
        }
        return kept == other ? new Judged(other, there, named.get(), List.copyOf(checks))
            : new Judged(kept, bundle, project, List.copyOf(checks));
    }

    /**
     * La plus stricte de deux décisions : refuser, puis demander, puis autoriser. Deux demandes réunissent leurs
     * obligations ; la règle dite est celle qui en porte, sinon la première.
     */
    public static Verdict stricter(Verdict first, Verdict second) {
        int a = rank(first.effect());
        int b = rank(second.effect());
        if (b > a) {
            return second;
        }
        if (a > b || !RulesEngine.ASK.equals(first.effect())) {
            return first;
        }
        RulesEngine.Obligations merged = merge(first.require(), second.require());
        Verdict said = first.require() == null && second.require() != null ? second : first;
        if (Objects.equals(merged, said.require())) {
            return said;
        }
        return new Verdict(said.effect(), said.ruleId(), said.reason(), said.facts(), merged);
    }

    private static int rank(String effect) {
        return switch (effect) {
            case RulesEngine.DENY -> 3;
            case RulesEngine.ASK -> 2;
            default -> 1;
        };
    }

    private static RulesEngine.Obligations merge(RulesEngine.Obligations a, RulesEngine.Obligations b) {
        if (a == null) {
            return b;
        }
        if (b == null) {
            return a;
        }
        List<List<String>> approvers = new ArrayList<>(a.approvers());
        for (List<String> set : b.approvers()) {
            if (!approvers.contains(set)) {
                approvers.add(set);
            }
        }
        return new RulesEngine.Obligations(List.copyOf(approvers), Math.max(a.signatures(), b.signatures()),
            a.separate() || b.separate());
    }

    /**
     * Les faits d'un outil : son action, son nom et, pour un outil externe, le serveur qui le porte. Un geste du MCP
     * TaskForce porte son action lui-même (ADR-024) : la même que la table juge quand un agent extérieur le fait.
     *
     * <p>La classe d'un outil externe est celle que TaskForce lui donne (séance n°22, R158) : celle du préréglage de son
     * serveur, une écriture pour un outil inconnu, quoi que le serveur déclare de lui-même ({@code readOnlyHint}).</p>
     */
    public static Map<String, String> facts(AgentTool tool) {
        String name = tool.name() == null ? "" : tool.name();
        Map<String, String> facts = new LinkedHashMap<>();
        if (tool instanceof ExternalMcpTool external) {
            facts.put("action", external.isReadOnly() ? "mcp.read" : "mcp.write");
            facts.put("server", external.connectorKey());
        } else if (tool.action() != null) {
            facts.put("action", tool.action());
        } else if (ACTIONS.containsKey(name)) {
            facts.put("action", ACTIONS.get(name));
        }
        facts.put("tool", name);
        return facts;
    }

    /**
     * Les faits d'un geste que la personne fait elle-même, depuis la console d'actions ou l'import d'un projet (séance
     * n°22, R158) : ceux de l'outil, ce que le socle lit encore pour elle (un secret dans les arguments, les arguments
     * simples qu'un seuil peut lire), et l'acteur, une personne (R157).
     */
    public Map<String, String> personFacts(AgentTool tool, String argsJson) {
        Map<String, String> facts = facts(tool);
        facts.putAll(floorFacts(tool, argsJson, Exposure.none()));
        facts.put("actor", "person");
        return facts;
    }

    /**
     * Les faits du socle et des seuils (R157, R158) : l'acteur, le secret dans les arguments, ce que la réponse a déjà
     * lu ; pour un outil de l'entreprise, ses arguments simples ({@code arg.<nom>}) et les nombres de ses objets
     * imbriqués, qu'un seuil peut lire.
     */
    Map<String, String> floorFacts(AgentTool tool, String argsJson, Exposure exposure) {
        Map<String, String> facts = new LinkedHashMap<>();
        facts.put("actor", "agent");
        // Les arguments tels qu'ils sont arrivés, puis chacun de leurs textes, comme le runner (R159 de #565, F3).
        if (ArgumentSecrets.inJson(argsJson)) {
            facts.put("secret", "true");
        }
        if (exposure != null && exposure.untrusted()) {
            facts.put("untrusted", "true");
        }
        if (exposure != null && exposure.sensitive()) {
            facts.put("sensitive", "true");
        }
        JsonNode args = tool instanceof ExternalMcpTool ? args(argsJson) : null;
        if (args != null) {
            arguments(args, facts, 0);
        }
        return facts;
    }

    /** La profondeur des objets imbriqués dont un nombre se lit encore ({@code {"payment": {"amount": 5000}}}). */
    private static final int MAX_DEPTH = 4;

    /**
     * Les arguments simples d'un outil de l'entreprise, sous leur nom ({@code arg.<nom>}) : ceux du premier niveau, et les
     * nombres des objets imbriqués. Deux valeurs sous le même nom : la plus forte pour un seuil (une valeur qui n'est pas
     * un nombre, sinon le plus grand nombre).
     */
    private static void arguments(JsonNode node, Map<String, String> facts, int depth) {
        node.fields().forEachRemaining(f -> {
            JsonNode value = f.getValue();
            if (!f.getKey().matches("[A-Za-z0-9_]{1,40}")) {
                return;
            }
            if (value.isObject()) {
                if (depth < MAX_DEPTH) {
                    arguments(value, facts, depth + 1);
                }
                return;
            }
            String read = depth == 0 ? argument(value) : value.isNumber() ? argument(value) : null;
            if (read != null) {
                facts.merge(ARGUMENT + f.getKey(), read, CortexGate::strongerForAThreshold);
            }
        });
    }

    /** De deux valeurs d'un même argument, celle qui compte le plus pour un seuil. */
    private static String strongerForAThreshold(String a, String b) {
        BigDecimal x = number(a);
        BigDecimal y = number(b);
        if (x == null) {
            return a;
        }
        if (y == null) {
            return b;
        }
        return x.compareTo(y) >= 0 ? a : b;
    }

    private static BigDecimal number(String value) {
        try {
            return new BigDecimal(value);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /** Un argument simple, en texte : un nombre en chiffres (sans exposant), un mot ; rien pour un objet ou une liste. */
    private static String argument(JsonNode value) {
        if (value.isNumber()) {
            return new BigDecimal(value.asText()).stripTrailingZeros().toPlainString();
        }
        if (value.isTextual() && value.asText().length() <= MAX_ARG) {
            return value.asText();
        }
        if (value.isBoolean()) {
            return value.asText();
        }
        return null;
    }

    private JsonNode args(String argsJson) {
        JsonNode node = tree(argsJson);
        return node != null && node.isObject() ? node : null;
    }

    /** Les arguments lus en JSON, quelle que soit leur forme ; null quand ils ne se lisent pas. */
    private JsonNode tree(String argsJson) {
        if (argsJson == null || argsJson.isBlank()) {
            return null;
        }
        try {
            return objectMapper.readTree(argsJson);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            return null;
        }
    }
}
