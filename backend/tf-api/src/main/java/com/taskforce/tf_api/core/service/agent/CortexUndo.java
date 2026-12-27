package com.taskforce.tf_api.core.service.agent;

import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.stereotype.Component;

import com.fasterxml.jackson.databind.JsonNode;
import com.taskforce.tf_api.core.enums.NodeRefType;
import com.taskforce.tf_api.core.model.Issue;
import com.taskforce.tf_api.core.model.KnowledgeNode;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.repository.IssueCommentRepository;
import com.taskforce.tf_api.core.repository.IssueRepository;
import com.taskforce.tf_api.core.repository.KnowledgeEdgeRepository;
import com.taskforce.tf_api.core.repository.KnowledgeNodeRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.service.IssueService;
import com.taskforce.tf_api.core.service.KnowledgeService;
import com.taskforce.tf_api.core.service.ProjectService;
import com.taskforce.tf_api.core.service.mcpserver.IssueGestures;
import com.taskforce.tf_api.shared.exception.BusinessException;

import lombok.RequiredArgsConstructor;

/**
 * Défaire d'un geste ce que Cortex a créé (R77, séance n°13) : un projet resté vide, avec les pages que le Brain OS lui
 * a données, une issue que personne n'a commentée, ou une note sur laquelle rien ne s'appuie (ni page rangée dessous, ni
 * lien d'une autre note). Au-delà, la création ne se défait plus d'ici. La sortie de l'outil, gardée au dossier de la
 * réponse, dit ce qui a été créé ; pour une note, ce que l'outil a gardé à côté ({@link ToolUndo}), jamais sa phrase, où
 * passent le titre et le domaine que le modèle écrit.
 *
 * <p>Les gestes du MCP TaskForce aussi (ADR-024, TF-J1-5) : une issue changée revient à ses anciennes valeurs, un
 * commentaire part, tant que personne n'a rien changé depuis. Ce qui ne se défait pas d'ici (confier l'issue à un agent)
 * n'est pas fait d'emblée : Cortex le demande à la personne.</p>
 */
@Component
@RequiredArgsConstructor
public class CortexUndo {

    /** Les outils dont le résultat se défait : ceux-là seulement, Cortex les fait sans demander quand les règles le permettent. */
    static final Set<String> TOOLS = Set.of("create_project", "create_issue", "create_note", "update_issue", "add_comment");

    private static final Pattern PROJECT = Pattern.compile("^Project created in TaskForce: (\\S+) \"(.*)\" \\(id (\\d+)\\)\\.$",
        Pattern.DOTALL);
    /** La clé d'un projet peut porter des tirets (« HR-1372 ») : le numéro de l'issue suit le dernier. */
    private static final Pattern ISSUE = Pattern.compile("^Created ([A-Za-z0-9][A-Za-z0-9-]*)-(\\d+) \"(.*?)\" in the project ",
        Pattern.DOTALL);
    static final String NO_NOTE_KEPT = "This answer kept no note to undo: delete the note from the Brain OS if you want it gone.";
    static final String NOT_THAT_NOTE = "This note is not the one this answer created, so Undo leaves it.";

    private final ProjectService projectService;
    private final ProjectRepository projects;
    private final IssueService issueService;
    private final IssueRepository issues;
    private final IssueCommentRepository comments;
    private final KnowledgeNodeRepository nodes;
    private final KnowledgeEdgeRepository edges;
    private final KnowledgeService knowledge;
    private final IssueGestures gestures;

    public boolean handles(String tool) {
        return TOOLS.contains(tool);
    }

    /**
     * Défait un résultat tel que le dossier le garde : un geste par ce qu'il a gardé pour se défaire, une création par
     * ce que dit sa sortie.
     */
    public String undo(String tool, JsonNode result, AgentContext ctx) {
        return switch (tool) {
            case "update_issue" -> gestures.restore(ctx.slug(), ctx.userId(), result.get("undo"));
            case "add_comment" -> gestures.removeComment(ctx.slug(), ctx.userId(), result.get("undo"));
            // Une note se retrouve par ce que l'outil a gardé, jamais par sa phrase ; un dossier d'avant n'en garde rien.
            case "create_note" -> removeNote(result.path("undo"), ctx);
            // Le geste du MCP (R115) garde le projet créé ; un dossier d'avant ne garde que la phrase de l'outil.
            case "create_project" -> result.path("undo").hasNonNull("projectId")
                ? removeProject(result.path("undo").path("projectId").asLong(),
                    result.path("undo").path("createdRepository").asText(null), ctx)
                : undo(tool, result.path("output").asText(""), ctx);
            default -> undo(tool, result.path("output").asText(""), ctx);
        };
    }

    /** Défait ce que la sortie de l'outil dit créé, avec les droits de la personne, et dit ce qui est défait. */
    public String undo(String tool, String output, AgentContext ctx) {
        String text = output == null ? "" : output.strip();
        return switch (tool) {
            case "create_project" -> undoProject(text, ctx);
            case "create_issue" -> undoIssue(text, ctx);
            case "create_note" -> throw new BusinessException(NO_NOTE_KEPT);
            default -> throw new BusinessException("This action can't be undone.");
        };
    }

    private String undoProject(String output, AgentContext ctx) {
        Matcher created = PROJECT.matcher(output);
        if (!created.matches()) throw new BusinessException("This answer created no project to undo.");
        return removeProject(Long.valueOf(created.group(3)), null, ctx);
    }

    /**
     * Retire le projet resté vide. Un dépôt GitHub créé avec lui ne se défait pas d'ici : il reste, et la phrase le dit
     * (R115 : c'est pourquoi sa création se demande).
     */
    private String removeProject(Long projectId, String createdRepository, AgentContext ctx) {
        Project project = projects.findByIdAndWorkspaceId(projectId, ctx.workspaceId())
            .orElseThrow(() -> new BusinessException("This project no longer exists."));
        if (issues.countByProjectId(projectId) > 0) {
            throw new BusinessException(project.getIdentifier() + " has issues now: delete it from its settings if you want "
                + "it gone.");
        }
        // Le dossier du projet au Brain OS et les notes que l'ingestion y a mises ; une page ajoutée depuis le garde.
        KnowledgeNode folder = nodes.findFirstByWorkspaceIdAndRefTypeAndRefId(ctx.workspaceId(), NodeRefType.PROJECT, projectId)
            .orElse(null);
        List<KnowledgeNode> pages = folder == null ? List.of()
            : nodes.findByWorkspaceIdAndParentNodeId(ctx.workspaceId(), folder.getId());
        if (pages.stream().anyMatch(page -> !projectId.equals(page.getRefId()))) {
            throw new BusinessException("Pages were added to " + project.getIdentifier() + ": delete it from its settings if "
                + "you want it gone.");
        }
        for (KnowledgeNode page : pages) knowledge.deleteNode(ctx.slug(), page.getId(), ctx.userId());
        if (folder != null) knowledge.deleteNode(ctx.slug(), folder.getId(), ctx.userId());
        projectService.deleteProject(ctx.slug(), projectId, ctx.userId());
        return "Removed the project " + project.getIdentifier() + " \"" + project.getName() + "\""
            + (pages.isEmpty() ? "." : " and its " + pages.size() + " knowledge pages.")
            + (createdRepository == null || createdRepository.isBlank() ? ""
                : " Its repository " + createdRepository + " stays on GitHub: delete it there if you want it gone.");
    }

    private String undoIssue(String output, AgentContext ctx) {
        Matcher created = ISSUE.matcher(output);
        if (!created.find()) throw new BusinessException("This answer created no issue to undo.");
        String key = created.group(1) + "-" + created.group(2);
        Project project = projects.findByWorkspaceIdAndIdentifier(ctx.workspaceId(), created.group(1))
            .orElseThrow(() -> new BusinessException(key + " no longer exists."));
        Issue issue = issues.findByProjectIdAndSequenceNumber(project.getId(), Integer.valueOf(created.group(2)))
            .orElseThrow(() -> new BusinessException(key + " no longer exists."));
        if (comments.countByIssueId(issue.getId()) > 0) {
            throw new BusinessException(key + " has comments now: delete it from the issue if you want it gone.");
        }
        issueService.deleteIssue(ctx.slug(), project.getId(), issue.getId(), ctx.userId());
        return "Removed " + key + " \"" + issue.getTitle() + "\".";
    }

    /**
     * Retire la note que l'outil a créée, par l'identifiant et l'uuid qu'il a gardés : sans eux, ou pour une note qui
     * n'a plus cet uuid, rien ne part.
     */
    private String removeNote(JsonNode kept, AgentContext ctx) {
        if (!kept.path("noteId").canConvertToLong() || !kept.path("uuid").isTextual()) {
            throw new BusinessException(NO_NOTE_KEPT);
        }
        Long noteId = kept.path("noteId").asLong();
        KnowledgeNode note = nodes.findByIdAndWorkspaceId(noteId, ctx.workspaceId())
            .orElseThrow(() -> new BusinessException("This note no longer exists."));
        if (note.getUuid() == null || !kept.path("uuid").asText().equals(note.getUuid().toString())) {
            throw new BusinessException(NOT_THAT_NOTE);
        }
        String title = "\"" + note.getTitle() + "\"";
        if (!nodes.findByWorkspaceIdAndParentNodeId(ctx.workspaceId(), noteId).isEmpty()) {
            throw new BusinessException(title + " has pages under it now, so Undo would leave them behind.");
        }
        if (edges.existsByToNodeId(noteId)) {
            throw new BusinessException("Other notes link to " + title + " now, so Undo would break their links.");
        }
        knowledge.deleteNode(ctx.slug(), noteId, ctx.userId());
        return "Removed the note " + title + ".";
    }
}
