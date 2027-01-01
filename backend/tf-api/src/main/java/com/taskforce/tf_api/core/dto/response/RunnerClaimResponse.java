package com.taskforce.tf_api.core.dto.response;

import java.time.LocalDateTime;
import java.util.List;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.taskforce.tf_api.core.harness.rules.RulesBundle;

/**
 * Tâche remise à un runner local qui vient de réclamer un run (ADR-013) : de quoi préparer le dépôt et
 * briefer l'agent. Le contexte riche (commentaires, Brain OS) se lit ensuite par le MCP TaskForce, dans
 * la session déléguée du run.
 *
 * @param runId            run réclamé (à renvoyer dans l'en-tête de session et au résultat)
 * @param issueId          issue déléguée
 * @param issueKey         clé lisible, ex. {@code WEB-12} (sert au nom de branche et au titre de PR)
 * @param title            titre de la tâche
 * @param description      description / spec (peut être null)
 * @param projectId        projet de l'issue : seul projet modifiable pendant la session
 * @param projectName      nom du projet
 * @param workspaceSlug    workspace de l'issue : seul workspace atteignable pendant la session
 * @param repoFullName     dépôt lié au projet ({@code owner/name}), ou null si aucun
 * @param model            modèle choisi à la délégation, ou null
 * @param sessionExpiresAt fin de validité de la session déléguée
 * @param rules            paquet de règles que le runner applique à chaque action, avec son empreinte
 * @param testCommand      commande de test du projet, lancée par le runner après l'agent (S1), ou null
 * @param followUp         une reprise : la personne a commenté des lignes, l'agent repart sur la même branche (R139), ou null
 * @param sources          les sources fournies de la mission (ADR-032) : les adresses de la tâche, puis les sources de
 *                         l'espace ; toujours là, vide s'il n'y en a pas. Leur présence dit aussi au runner que TaskForce
 *                         garde ce que l'agent lit sur le web : un serveur d'avant ne les donne pas
 * @param importedFrom     l'outil de l'entreprise d'où l'issue a été importée (la clé de son connecteur), ou null pour une
 *                         issue écrite dans TaskForce : son texte a été écrit par n'importe qui dans cet outil, et le runner
 *                         la tient pour un contenu du dehors dès le début (R158 ; R159 de #570, B2)
 * @param writtenByAgent   un agent a écrit le texte de la tâche par TaskForce (son serveur MCP, la session d'une
 *                         mission) : comme celui d'une issue importée, un contenu du dehors dès le début (ADR-032)
 * @param commentByAgent   un agent a écrit un commentaire de la tâche par TaskForce : la mission lit le fil avec elle
 *                         (get_issue), un contenu du dehors dès le début aussi (ADR-032)
 * @param textFromTitles   un modèle a rédigé le texte de la tâche depuis des titres seuls dont l'un était marqué, et une
 *                         personne l'a approuvé (la spec d'une issue, V142) : la mission part avec l'état léger, celui d'un
 *                         titre marqué. Faux quand {@code writtenByAgent} le dit déjà en entier
 * @param projectNameMarked le nom du projet vient du dehors (un agent l'a écrit, ou un import l'a apporté) : le brief le
 *                         cite, coupé comme un titre, et la mission part avec l'état léger, comme pour {@code textFromTitles}
 */
public record RunnerClaimResponse(
    Long runId,
    Long issueId,
    String issueKey,
    String title,
    String description,
    Long projectId,
    String projectName,
    String workspaceSlug,
    String repoFullName,
    String model,
    LocalDateTime sessionExpiresAt,
    RulesBundle rules,
    String testCommand,
    FollowUp followUp,
    List<ProvidedSource> sources,
    String importedFrom,
    boolean writtenByAgent,
    boolean commentByAgent,
    boolean textFromTitles,
    boolean projectNameMarked
) {

    /**
     * Ce serveur garde le résultat d'une commande sortie de la copie (l'événement {@code output}) : le runner compte ce
     * qu'elle rapporte quand l'agent le reçoit, et le dossier dit quand. Un runner face à un serveur qui ne le dit pas compte la
     * commande dès qu'elle part (ADR-032).
     */
    @JsonProperty("keepsCommandOutputs")
    public boolean keepsCommandOutputs() {
        return true;
    }

    /**
     * Ce serveur garde l'arbre du travail : les événements {@code agent-started}, {@code agent-ended} et {@code done}, la
     * place de chaque événement ({@code work}) et la consommation de la mission ({@code usage}). Un runner face à un serveur
     * qui ne le dit pas ne les envoie pas : il refuserait le lot entier.
     */
    @JsonProperty("keepsWorkTree")
    public boolean keepsWorkTree() {
        return true;
    }

    /** Une tâche neuve. */
    public RunnerClaimResponse(Long runId, Long issueId, String issueKey, String title, String description, Long projectId,
                               String projectName, String workspaceSlug, String repoFullName, String model,
                               LocalDateTime sessionExpiresAt, RulesBundle rules, String testCommand) {
        this(runId, issueId, issueKey, title, description, projectId, projectName, workspaceSlug, repoFullName, model,
            sessionExpiresAt, rules, testCommand, null, List.of(), null, false, false, false, false);
    }

    /** Une tâche, neuve ou reprise, sans source fournie. */
    public RunnerClaimResponse(Long runId, Long issueId, String issueKey, String title, String description, Long projectId,
                               String projectName, String workspaceSlug, String repoFullName, String model,
                               LocalDateTime sessionExpiresAt, RulesBundle rules, String testCommand, FollowUp followUp) {
        this(runId, issueId, issueKey, title, description, projectId, projectName, workspaceSlug, repoFullName, model,
            sessionExpiresAt, rules, testCommand, followUp, List.of(), null, false, false, false, false);
    }

    /**
     * @param parentRunId    la mission reprise
     * @param worktreeRun    le run qui a créé le dossier de travail : Claude Code range ses sessions par dossier
     * @param branch         la branche à reprendre
     * @param base           le commit d'où elle part
     * @param sessionId      la session de l'agent à continuer, ou null
     * @param pullRequestUrl la pull request déjà ouverte, ou null
     * @param comments       les commentaires de la personne
     * @param outside        le contenu du dehors que la reprise a déjà en main, comme son dossier le dit : {@code session},
     *                       la conversation de la mission d'avant, qu'elle reprend ; {@code web}, une lecture du web d'une
     *                       mission de sa chaîne. Non vide, le runner part avec {@code untrusted} (R158 ; R159 de #570, B3)
     */
    public record FollowUp(
        Long parentRunId,
        Long worktreeRun,
        String branch,
        String base,
        String sessionId,
        String pullRequestUrl,
        List<Comment> comments,
        List<String> outside
    ) {}

    /** Un commentaire sur une ligne : {@code side} vaut {@code new} ou {@code old}. */
    public record Comment(String path, int line, String side, String text) {}

    /**
     * Une source fournie : l'adresse, et d'où elle vient, {@code task} (écrite dans la tâche, qui ne vaut que lue à
     * l'identique) ou {@code workspace} (donnée dans les sources de l'espace, qui couvre aussi ce qui est sous elle quand
     * elle finit par « / »).
     */
    public record ProvidedSource(String url, String from) {}
}
