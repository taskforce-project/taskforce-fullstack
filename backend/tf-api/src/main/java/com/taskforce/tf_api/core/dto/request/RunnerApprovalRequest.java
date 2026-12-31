package com.taskforce.tf_api.core.dto.request;

import java.util.List;
import java.util.Map;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;

/**
 * Demande de validation ouverte par le runner local (OSS-5.4).
 *
 * @param tool    outil (« Bash », « WebFetch ») ou geste du runner (« git push »)
 * @param summary ce que l'action ferait (commande, fichier, adresse), en entier : la demande le garde et le montre tel
 *                quel, jusqu'à 4000 caractères ; au-delà, la demande est refusée
 * @param askedBy {@code agent} (défaut) pour une action de l'agent, {@code runner} quand TaskForce demande lui-même
 *                (décision J4 : chaque demande dit qui la pose)
 * @param action  l'action que les règles ont jugée ({@code web.search}, {@code shell}...), pour la dire en mots (R78)
 * @param rule    la règle qui demande, vide quand aucune ne couvre l'action
 * @param reason  la raison de cette règle, telle qu'elle s'écrit pour la personne
 * @param facts   les faits que le runner a jugés (un jeu par morceau de l'appel) : le serveur les rejuge avec les mêmes
 *                règles pour savoir qui peut accorder (R98) ; vide pour un runner plus ancien
 * @param covers  ce que la poussée couvre aussi, quand la personne le choisit : {@code ["pr.open"]} (B2)
 * @param delivery la pull request que la poussée couvre, ou que la demande ouvre, telle qu'elle partira
 * @param coveredBy l'accord de la poussée qui couvre cette pull request : le serveur le vérifie et répond sans carte
 */
public record RunnerApprovalRequest(
    @NotBlank @Size(max = 120)
    String tool,
    @NotBlank @Size(max = 4000)
    String summary,
    @Pattern(regexp = "agent|runner", message = "askedBy must be agent or runner")
    String askedBy,
    @Size(max = 40) @Pattern(regexp = "[a-z]+(\\.[a-z]+)?", message = "action must look like web.search")
    String action,
    @Size(max = 120)
    String rule,
    @Size(max = 500)
    String reason,
    @Size(max = 20)
    List<@Size(max = 30) Map<@Size(max = 60) String, @Size(max = 4000) String>> facts,
    /** L'empreinte de l'entrée de l'outil (son JSON canonique) : l'action exacte que la personne accorde (TF-J2-7). */
    @Pattern(regexp = RunnerEventsRequest.SHA256, message = "input must be a sha256 digest")
    String input,
    /** Pour une écriture de fichier : le fichier et l'empreinte de ce qui s'y écrira si la personne accorde. */
    @Valid
    RunnerEventsRequest.Written written,
    @Size(max = 4)
    List<@Pattern(regexp = "pr\\.open", message = "a push covers only pr.open") String> covers,
    @Valid
    Delivery delivery,
    @Positive
    Long coveredBy,
    /**
     * Une poussée qu'une pull request suivra, dont les commits ne tiennent pas sur une carte : combien partent. La poussée
     * se demande seule, et la carte le dit.
     */
    @Positive @Max(1_000_000)
    Integer unshownCommits,
    /** L'appel d'outil que la personne accorde, et le sous-agent qui l'a fait ; absent quand TaskForce demande lui-même. */
    // Sans @Valid : une place qui ne tient pas dans ses bornes ne fait pas refuser l'action (MissionWorkTree.sound).
    RunnerEventsRequest.Work work
) {

    /** Une demande sans sa place dans l'arbre du travail : celle de TaskForce, ou d'un runner plus ancien. */
    public RunnerApprovalRequest(String tool, String summary, String askedBy, String action, String rule, String reason,
                                 List<Map<String, String>> facts, String input, RunnerEventsRequest.Written written,
                                 List<String> covers, Delivery delivery, Long coveredBy, Integer unshownCommits) {
        this(tool, summary, askedBy, action, rule, reason, facts, input, written, covers, delivery, coveredBy, unshownCommits, null);
    }

    /** Une demande sans les commits qu'une carte ne montre pas, comme les envoie un runner d'avant V145. */
    public RunnerApprovalRequest(String tool, String summary, String askedBy, String action, String rule, String reason,
                                 List<Map<String, String>> facts, String input, RunnerEventsRequest.Written written,
                                 List<String> covers, Delivery delivery, Long coveredBy) {
        this(tool, summary, askedBy, action, rule, reason, facts, input, written, covers, delivery, coveredBy, null, null);
    }

    /**
     * Une pull request telle qu'elle partira (B2) : son titre et son corps, que le runner a rendus inertes, puis ce qu'il
     * déclare, le commit qu'elle aura pour tête, sa base et le dépôt ; et ses commits, du plus ancien au plus récent, chacun
     * avec son message entier, que la pull request montre aussi. Sans eux, un runner d'avant : pas d'accord unique.
     */
    public record Delivery(
        @NotBlank @Size(max = 256)
        String title,
        @NotNull @Size(max = 60_000)
        String body,
        @NotBlank @Pattern(regexp = "[0-9a-f]{40}|[0-9a-f]{64}", message = "head must be a commit sha")
        String head,
        @NotBlank @Size(max = 255)
        String base,
        @NotBlank @Size(max = 140) @Pattern(regexp = "[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+", message = "repo must be owner/name")
        String repo,
        @Valid @Size(max = Delivery.MAX_COMMITS)
        List<@Valid @NotNull Commit> commits,
        /** Combien de fichiers la branche change, ce que le runner déclare : la carte le dit en tête. */
        @PositiveOrZero @Max(1_000_000)
        Integer files,
        /** Vrai : le runner n'a pas pu les compter, et la carte le dit plutôt que de se taire. */
        Boolean filesUnknown
    ) {

        /** Au-delà, la poussée se demande seule : la carte ne montrerait pas tout ce qui part. */
        public static final int MAX_COMMITS = 100;

        /** Une pull request d'un runner qui ne dit pas ses commits. */
        public Delivery(String title, String body, String head, String base, String repo) {
            this(title, body, head, base, repo, null);
        }

        /** Une pull request sans le nombre de ses fichiers, comme l'envoie un runner d'avant V145. */
        public Delivery(String title, String body, String head, String base, String repo, List<Commit> commits) {
            this(title, body, head, base, repo, commits, null);
        }

        /** Une pull request d'un runner qui ne dit pas quand il n'a pas pu compter ses fichiers. */
        public Delivery(String title, String body, String head, String base, String repo, List<Commit> commits, Integer files) {
            this(title, body, head, base, repo, commits, files, null);
        }
    }

    /** Un commit de la pull request : son SHA et son message entier, tel que le runner l'a rendu inerte. */
    public record Commit(
        @NotBlank @Pattern(regexp = "[0-9a-f]{40}|[0-9a-f]{64}", message = "sha must be a commit sha")
        String sha,
        @NotNull @Size(max = 60_000)
        String message
    ) {
    }

    /** Une demande sans l'accord d'une livraison, comme les envoie un runner d'avant B2. */
    public RunnerApprovalRequest(String tool, String summary, String askedBy, String action, String rule, String reason,
                                 List<Map<String, String>> facts, String input, RunnerEventsRequest.Written written) {
        this(tool, summary, askedBy, action, rule, reason, facts, input, written, null, null, null);
    }

    /** La poussée couvre la pull request, si la personne le choisit. */
    public boolean coversPullRequest() {
        return covers != null && covers.contains("pr.open") && delivery != null;
    }

    /** Une demande de l'agent. */
    public RunnerApprovalRequest(String tool, String summary) {
        this(tool, summary, null, null, null, null, null);
    }

    /** Une demande sans la règle, comme les envoie un runner plus ancien. */
    public RunnerApprovalRequest(String tool, String summary, String askedBy) {
        this(tool, summary, askedBy, null, null, null, null);
    }

    /** Une demande avec la règle, sans les faits, comme les envoie un runner d'avant les couches. */
    public RunnerApprovalRequest(String tool, String summary, String askedBy, String action, String rule, String reason) {
        this(tool, summary, askedBy, action, rule, reason, null);
    }

    /** Une demande avec les faits, sans l'empreinte de l'action, comme les envoie un runner d'avant la 1.18. */
    public RunnerApprovalRequest(String tool, String summary, String askedBy, String action, String rule, String reason,
                                 List<Map<String, String>> facts) {
        this(tool, summary, askedBy, action, rule, reason, facts, null, null);
    }

    public boolean byRunner() {
        return "runner".equals(askedBy);
    }
}
