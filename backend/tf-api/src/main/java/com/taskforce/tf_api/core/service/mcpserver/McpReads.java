package com.taskforce.tf_api.core.service.mcpserver;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.dto.response.ChecklistItemResponse;
import com.taskforce.tf_api.core.dto.response.IssueCommentResponse;
import com.taskforce.tf_api.core.dto.response.IssueResponse;
import com.taskforce.tf_api.core.dto.response.IssueSummaryResponse;
import com.taskforce.tf_api.core.dto.response.KnowledgeNodeResponse;
import com.taskforce.tf_api.core.dto.response.KnowledgeSearchHit;
import com.taskforce.tf_api.core.dto.response.ProjectResponse;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.TextOrigin;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.security.DelegatedAgent;
import com.taskforce.tf_api.core.service.agent.CortexGate;
import com.taskforce.tf_api.shared.util.LogSafe;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Ce qu'une réponse du serveur MCP rend du dehors (V142, ADR-032) : chaque texte qu'un agent a écrit, qu'un import a
 * apporté ou qu'un modèle a rédigé depuis eux, avec sa clé, son origine, et ce qui en a été lu : le texte entier
 * ({@link #TEXT}), ou son titre, son nom seul ({@link #TITLES}). La réponse le porte au premier niveau de son JSON
 * ({@code outside}), dans le texte que le runner lit ; chaque marque se lit pour le run de la session, et une mission ne
 * compte pas ce que son run a écrit seul. Le dossier de la mission garde chaque lecture, une ligne par outil.
 *
 * <p>Chaque outil du serveur est rangé ici, par ce qu'il rend du dehors, ou parce qu'il n'en rend pas ({@link #NOTHING}) :
 * un essai parcourt {@link TaskforceMcpTools#all()} et tombe pour un outil qui ne l'est pas. Un outil qui ne l'est pas
 * rend, dans le doute, un texte du dehors.</p>
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class McpReads {

    /** Le texte entier a été lu. */
    public static final String TEXT = "text";
    /** Seuls des titres ou des noms ont été lus. */
    public static final String TITLES = "titles";
    /** La réponse de Cortex, qu'un modèle a rédigée depuis ce qu'il a lu. */
    public static final String CORTEX_ANSWER = "cortexAnswer";
    /** Ce que rend un outil qui n'est pas rangé : un texte du dehors, dans le doute. */
    public static final String UNKNOWN = "unknown";

    /** Les outils dont la réponse ne rend rien du dehors, et pourquoi. */
    static final Map<String, String> NOTHING = Map.of(
        "workspace_kpis", "des nombres seulement",
        "create_project", "le projet que l'appel vient de créer, de ce que l'appel lui a donné");

    /** Les outils dont la réponse est lue ici, chacun par ce qu'il rend. */
    static final Set<String> READ = Set.of("list_projects", "list_issues", "list_my_issues", "list_issue_statuses",
        "get_issue", "brain_search",
        "create_issue", "update_issue", "check_checklist_item", "add_comment", "delegate_issue", "delete_issue",
        "get_mission", "smart_assign", "ask_cortex");

    private final IssueRepository issues;
    private final DeliveryRunRepository runs;
    private final ProjectRepository projects;
    private final ObjectMapper mapper;

    /** Un texte du dehors qu'une réponse rend : la clé de son issue ou de sa note (nulle quand il n'en a pas), son origine. */
    public record Read(String key, String from, String level) {
    }

    /** Ce qu'une réponse rend du dehors, dans l'ordre où elle le rend, sans doublon. */
    public static final class Outside {
        private final Set<Read> reads = new LinkedHashSet<>();

        public List<Read> reads() {
            return List.copyOf(reads);
        }

        public boolean isEmpty() {
            return reads.isEmpty();
        }

        /** {@link #TEXT} dès qu'un texte entier vient du dehors, {@link #TITLES} quand seuls des titres en viennent. */
        public String level() {
            if (reads.isEmpty()) return null;
            return reads.stream().anyMatch(read -> TEXT.equals(read.level())) ? TEXT : TITLES;
        }

        /** Un texte de ce niveau : rien pour celui d'une personne ; un niveau inconnu, un texte du dehors. */
        void add(String key, String from, TextOrigin level) {
            TextOrigin read = level == null ? TextOrigin.TEXT : level;
            if (read.marked()) reads.add(new Read(key, from, read == TextOrigin.TEXT ? TEXT : TITLES));
        }

        /** Une issue : importée d'un outil de l'entreprise, ou d'un texte qu'un agent ou un modèle a marqué. */
        void issue(String key, boolean imported, TextOrigin level) {
            add(key, imported ? CortexGate.IMPORTED : CortexGate.WRITTEN_BY_AGENT, level);
        }
    }

    /**
     * Ce que la réponse de l'outil {@code tool}, appelé avec {@code args}, rend du dehors, lu pour le run de la session
     * ({@link DelegatedAgent#writingRun}).
     */
    @Transactional(readOnly = true)
    public Outside of(String tool, JsonNode args, Object value) {
        Long run = DelegatedAgent.writingRun().orElse(null);
        Outside out = new Outside();
        if (NOTHING.containsKey(tool)) return out;
        switch (tool) {
            case "list_projects" -> items(out, value, "projects", ProjectResponse.class)
                .forEach(project -> out.add(project.getIdentifier(), CortexGate.PROJECT_BY_AGENT, project.getOrigin()));
            // Une liste ne rend que des titres (TaskforceMcpTools.ListedIssue), et les noms du projet de chaque issue : celui de
            // son statut, que le projet nomme.
            case "list_issues", "list_my_issues" -> items(out, value, "issues", TaskforceMcpTools.ListedIssue.class)
                .forEach(issue -> {
                    out.issue(issue.key(), issue.imported(), titles(issue.origin()));
                    out.add(projectKey(issue.key()), CortexGate.PROJECT_BY_AGENT, titles(issue.projectOrigin()));
                });
            case "list_issue_statuses" -> statuses(out, args, value);
            case "get_issue" -> read(out, value);
            case "brain_search" -> notes(out, value);
            case "create_issue" -> {
                if (value instanceof IssueResponse issue) {
                    out.issue(issue.getIdentifier(), issue.isImported(), issue.getOrigin());
                    names(out, issue);
                } else {
                    out.add(null, UNKNOWN, TextOrigin.TEXT);
                }
            }
            case "check_checklist_item" -> {
                if (value instanceof ChecklistItemResponse item) {
                    out.add(keyOf(args.path("issueId").asLong()), CortexGate.CHECKLIST_BY_AGENT, item.getOrigin());
                }
            }
            case "update_issue", "add_comment", "delegate_issue", "delete_issue", "get_mission" -> gesture(out, value, run);
            case "smart_assign" -> assigned(out, args.path("issueId").asLong(), run);
            case "ask_cortex" -> {
                TextOrigin answered = value instanceof TaskforceMcpTools.CortexReply reply ? reply.origin() : null;
                out.add(null, CORTEX_ANSWER, answered);
            }
            default -> out.add(null, UNKNOWN, TextOrigin.TEXT);
        }
        return out;
    }

    /** {@code outside}, tel que la réponse le porte : son niveau, et chaque texte du dehors. */
    public ObjectNode json(Outside outside) {
        ObjectNode node = mapper.createObjectNode().put("level", outside.level());
        node.set("reads", reads(outside));
        return node;
    }

    /**
     * Ce qu'une réponse rend quand on ne sait pas lire ce qu'elle rend : dans le doute, un texte du dehors.
     */
    public static Outside doubt() {
        Outside out = new Outside();
        out.add(null, UNKNOWN, TextOrigin.TEXT);
        return out;
    }

    /**
     * Le dossier de la mission {@code run} garde cette lecture : une ligne par outil, qui compte ses appels et garde,
     * sans doublon, les textes du dehors que ses réponses ont rendus. Un dossier qui ne s'écrit pas n'arrête pas la réponse.
     */
    public void record(Long run, String tool, Outside outside) {
        try {
            runs.recordRead(run, tool, mapper.writeValueAsString(reads(outside)), LocalDateTime.now(ZoneOffset.UTC));
        } catch (JsonProcessingException | RuntimeException e) {
            log.warn("MCP read of {} not kept for run {}: {}", LogSafe.of(tool), run, LogSafe.of(e.getMessage()));
        }
    }

    private ArrayNode reads(Outside outside) {
        ArrayNode list = mapper.createArrayNode();
        for (Read read : outside.reads()) {
            ObjectNode entry = list.addObject();
            if (read.key() != null) entry.put("key", read.key());
            entry.put("from", read.from()).put("level", read.level());
        }
        return list;
    }

    /**
     * Les notes d'une recherche : chacune à son niveau, une note vue par son titre seul à l'état léger
     * ({@link TaskforceMcpTools.NoteSeen}) ; une note ouverte, entière, à son niveau.
     */
    private void notes(Outside out, Object value) {
        if (value instanceof Map<?, ?> map && map.get("note") instanceof KnowledgeNodeResponse note) {
            out.add("note-" + note.getId(), CortexGate.NOTE_FROM_OUTSIDE, note.getOrigin());
            return;
        }
        if (!(value instanceof Map<?, ?> map) || !(map.get("hits") instanceof List<?> hits)) {
            out.add(null, UNKNOWN, TextOrigin.TEXT);
            return;
        }
        for (Object hit : hits) {
            if (hit instanceof KnowledgeSearchHit full && full.getNode() != null) {
                out.add("note-" + full.getNode().getId(), CortexGate.NOTE_FROM_OUTSIDE, full.getNode().getOrigin());
            } else if (hit instanceof TaskforceMcpTools.NoteSeen seen) {
                out.add("note-" + seen.node().id(), CortexGate.NOTE_FROM_OUTSIDE, titles(seen.origin()));
            } else {
                out.add(null, UNKNOWN, TextOrigin.TEXT);
            }
        }
    }

    /**
     * Les colonnes d'un projet : des noms que le projet donne, au niveau du projet, à l'état léger (un projet d'un fichier
     * de quelqu'un d'autre les apporte avec lui).
     */
    private void statuses(Outside out, JsonNode args, Object value) {
        items(out, value, "statuses", Object.class);
        var project = args.path("projectId").canConvertToLong() ? projects.findById(args.path("projectId").asLong()) : null;
        if (project == null || project.isEmpty()) {
            out.add(null, UNKNOWN, TextOrigin.TEXT);
            return;
        }
        out.add(project.get().getIdentifier(), CortexGate.PROJECT_BY_AGENT, titles(project.get().getOrigin()));
    }

    /** L'issue lue, sa checklist et son fil : chacun en entier ; le nom de son projet et le titre de son parent. */
    private void read(Outside out, Object value) {
        if (!(value instanceof Map<?, ?> map) || !(map.get("issue") instanceof IssueResponse issue)) {
            out.add(null, UNKNOWN, TextOrigin.TEXT);
            return;
        }
        String key = issue.getIdentifier();
        out.issue(key, issue.isImported(), issue.getOrigin());
        names(out, issue);
        items(out, value, "checklist", ChecklistItemResponse.class)
            .forEach(item -> out.add(key, CortexGate.CHECKLIST_BY_AGENT, item.getOrigin()));
        items(out, value, "comments", IssueCommentResponse.class)
            .forEach(comment -> out.add(key, CortexGate.COMMENT_BY_AGENT, comment.getOrigin()));
    }

    /**
     * Ce qu'une issue rend encore par leur nom seul : le nom de son projet, ceux que le projet donne (son statut, ses
     * étiquettes), et le titre de son parent, chacun à l'état léger quand il vient du dehors
     * ({@link TaskforceMcpTools#named}).
     */
    private static void names(Outside out, IssueResponse issue) {
        out.add(projectKey(issue.getIdentifier()), CortexGate.PROJECT_BY_AGENT, titles(issue.getProjectOrigin()));
        IssueSummaryResponse parent = issue.getParent();
        if (parent != null) out.issue(parent.getIdentifier(), parent.isImported(), titles(parent.getOrigin()));
    }

    /** La clé du projet d'une issue, depuis la sienne ({@code WEB-12} : {@code WEB}). */
    private static String projectKey(String issueKey) {
        int dash = issueKey == null ? -1 : issueKey.lastIndexOf('-');
        return dash > 0 ? issueKey.substring(0, dash) : null;
    }

    /**
     * Un geste rend sa phrase, qui redit le titre de l'issue, et ses changements, qui peuvent redire son texte : l'issue
     * compte en entier. Une issue qui n'est plus (supprimée) compte par ce que le geste en a lu avant.
     */
    private void gesture(Outside out, Object value, Long run) {
        if (!(value instanceof IssueGestures.Gesture gesture)) {
            out.add(null, UNKNOWN, TextOrigin.TEXT);
            return;
        }
        Object id = gesture.issue() == null ? null : gesture.issue().get("issueId");
        Object named = gesture.issue() == null ? null : gesture.issue().get("key");
        String key = named instanceof String text ? text : null;
        Issue found = id instanceof Number number ? issues.findById(number.longValue()).orElse(null) : null;
        if (found != null) {
            key = keyOf(found);
            out.issue(key, found.getImportedFrom() != null, found.textOriginFor(run));
        } else {
            for (String origin : gesture.outside()) {
                if (!CortexGate.MISSION_BY_AGENT.equals(origin)) out.add(key, origin, TextOrigin.TEXT);
            }
        }
        if (gesture.outside().contains(CortexGate.MISSION_BY_AGENT)) out.add(key, CortexGate.MISSION_BY_AGENT, TextOrigin.TEXT);
    }

    /** Les raisons d'une recommandation : un modèle les a rédigées depuis le texte de l'issue et son projet. */
    private void assigned(Outside out, long issueId, Long run) {
        Issue found = issues.findById(issueId).orElse(null);
        if (found == null) {
            out.add(null, UNKNOWN, TextOrigin.TEXT);
            return;
        }
        String key = keyOf(found);
        out.issue(key, found.getImportedFrom() != null, found.textOriginFor(run));
        out.add(found.getProject().getIdentifier(), CortexGate.PROJECT_BY_AGENT, found.getProject().getOrigin());
    }

    private String keyOf(long issueId) {
        return issues.findById(issueId).map(McpReads::keyOf).orElse(null);
    }

    private static String keyOf(Issue issue) {
        return issue.getProject().getIdentifier() + "-" + issue.getSequenceNumber();
    }

    /** Un texte entier lu dans une liste qui n'en rend que le titre. */
    private static TextOrigin titles(TextOrigin level) {
        return (level == null ? TextOrigin.TEXT : level).titleOnly();
    }

    /**
     * Les éléments de ce type sous {@code field} d'une réponse en carte. Une autre forme, un champ qui manque ou un élément
     * d'un autre type, compte dans le doute comme un texte du dehors, comme une note qui ne se lit pas.
     */
    private static <T> List<T> items(Outside out, Object value, String field, Class<T> type) {
        List<T> found = new ArrayList<>();
        if (!(value instanceof Map<?, ?> map) || !(map.get(field) instanceof List<?> list)) {
            out.add(null, UNKNOWN, TextOrigin.TEXT);
            return found;
        }
        for (Object item : list) {
            if (type.isInstance(item)) found.add(type.cast(item));
            else out.add(null, UNKNOWN, TextOrigin.TEXT);
        }
        return found;
    }
}
