package com.taskforce.tf_api.core.service.delivery;

import java.util.List;
import java.util.UUID;

import org.springframework.stereotype.Component;

import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.model.IssueComment;
import com.taskforce.tf_api.core.model.Project;
import com.taskforce.tf_api.core.service.AiStatusService;
import com.taskforce.tf_api.core.service.ai.AiProvider;

/**
 * L'agent à l'essai de R51 (séance n°8), essayé en J1 sur la passerelle (R113, séance n°16) : la boucle minimale de
 * TaskForce ({@link TrialAgentLoop}) avec le modèle de l'instance, pour les tâches qui se rendent en commentaire. À
 * l'écran il s'appelle Cortex, suivi du modèle qui répond (R144, séance n°20) : rien ne dit qu'il est à l'essai, ce
 * n'est qu'un drapeau interne ({@link #trial()}, qui le garde hors des recommandations).
 *
 * <ul>
 *   <li>Il ne paraît dans le menu d'une issue que si son projet n'a pas de dépôt : le code reste à Claude Code.</li>
 *   <li>Provider « push » : le backend lance lui-même la mission, après le commit de son passage à {@code RUNNING} ;
 *       la boucle la clôt ({@link DeliveryRunner#complete}). Un run que ce backend ne connaît plus (redémarré pendant
 *       la mission) se clôt en échec à sa prochaine lecture, au lieu de rester « en cours ».</li>
 * </ul>
 */
@Component
public class TrialAgentProvider implements DeliveryAgentProvider {

    public static final String KEY = "taskforce-agent";
    static final String NAME = "Cortex";
    /** Le début du nom sous lequel il écrit : Cortex, puis le modèle (« Cortex · qwen3:8b »). */
    static final String VIA_PREFIX = NAME + " · ";
    /** La taille de {@code issue_activity.via} et de {@code issue_comments.via}. */
    static final int MAX_NAME = 60;

    private final AiStatusService aiStatus;
    private final TrialAgentLoop loop;

    public TrialAgentProvider(AiStatusService aiStatus, TrialAgentLoop loop) {
        this.aiStatus = aiStatus;
        this.loop = loop;
    }

    @Override public String key()        { return KEY; }
    @Override public boolean trial()     { return true; }

    /** Cortex, suivi du modèle qui répondra. */
    @Override
    public String displayName() {
        String model = model();
        return model == null ? NAME : named(model);
    }

    /** Le nom à l'écran d'une mission sur ce modèle : Cortex, puis le modèle. */
    static String named(String model) {
        String name = VIA_PREFIX + model;
        return name.length() <= MAX_NAME ? name : name.substring(0, MAX_NAME);
    }

    /**
     * Un commentaire que l'agent à l'essai a écrit lui-même, tel que la base le dit de son auteur, jamais d'après son texte
     * (R159 de #598, M2) : écrit par un agent, sous son nom à lui, que le serveur pose ({@link #named}), et jamais modifié
     * depuis. Aucun autre auteur n'écrit sous ce nom : le serveur MCP n'en pose aucun, Cortex dans la conversation écrit
     * « Cortex », la session d'une mission prend le nom de son agent, et un runner ne réclame que les missions de Claude
     * Code. Un commentaire modifié ensuite garde son nom, mais plus son texte : il compte comme celui d'un autre agent.
     */
    public static boolean wrote(IssueComment comment) {
        return comment.isWrittenByAgent() && !comment.isEdited() && comment.getVia() != null
            && comment.getVia().startsWith(VIA_PREFIX);
    }

    @Override
    public String logoKey() {
        return aiStatus.snapshot().settings().provider() == AiProvider.OLLAMA ? "ollama" : "taskforce";
    }

    @Override
    public boolean available() {
        return aiStatus.current().chatAvailable();
    }

    @Override
    public List<String> models() {
        String model = model();
        return model == null ? List.of() : List.of(model);
    }

    @Override
    public boolean hiddenFor(DeliveryContext context) {
        return context.project() != null && hasRepository(context.project());
    }

    @Override
    public String unavailableReason(DeliveryContext context) {
        if (!available()) {
            return "The AI of this instance isn't answering, so Cortex can't take a task. Check Settings > AI.";
        }
        if (context.project() != null && hasRepository(context.project())) {
            return "Cortex only takes tasks without a repository: delegate this one to Claude Code.";
        }
        return null;
    }

    /** Le run part après le commit de son passage à {@code RUNNING}, dans le fil de la boucle. */
    @Override
    public DeliveryDispatch dispatch(Long runId, AgentBrief brief) {
        String ref = "trial:" + UUID.randomUUID();
        loop.start(runId, ref);
        return new DeliveryDispatch(ref);
    }

    /** En cours tant que ce backend connaît le run ; sinon perdu, et la personne le relance. */
    @Override
    public DeliveryPoll poll(String externalRef, Long workspaceId) {
        if (loop.knows(externalRef)) {
            return new DeliveryPoll(DeliveryRunStatus.RUNNING, null, null, null);
        }
        return new DeliveryPoll(DeliveryRunStatus.FAILED, null, null,
            "Cortex stopped when TaskForce restarted. Delegate the task again.");
    }

    private String model() {
        String model = aiStatus.current().fastModel();
        return model == null || model.isBlank() ? null : model;
    }

    private static boolean hasRepository(Project project) {
        return project.getRepoFullName() != null && !project.getRepoFullName().isBlank();
    }
}
