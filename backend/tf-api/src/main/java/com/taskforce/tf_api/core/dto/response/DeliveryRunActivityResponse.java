package com.taskforce.tf_api.core.dto.response;

import java.time.LocalDateTime;
import java.util.List;

/**
 * Activité d'un run du runner local, telle que la fiche d'issue la montre : la chronologie depuis {@code after} et
 * toutes les demandes de validation du run (OSS-5.3, OSS-5.4).
 */
public record DeliveryRunActivityResponse(List<Event> events, List<Approval> approvals) {

    public record Event(int seq, String kind, String tool, String text, LocalDateTime at) {}

    /**
     * Une pull request telle qu'elle partira (B2) : le titre et le corps que la personne lit en entier, puis ce que le runner
     * déclare, le commit qu'elle aura pour tête, sa base, le dépôt et sa visibilité ; et ses commits, chacun avec son message
     * entier, que la pull request montre aussi ; nuls pour un runner qui ne les dit pas. {@code branch} : la branche de la
     * mission, celle que la poussée envoie, telle que les faits de la poussée la disent ; nulle quand ils ne la disent pas.
     */
    public record Delivery(String title, String body, String head, String base, String repo, List<Commit> commits,
                           String visibility, Integer files, String branch, Boolean filesUnknown) {

        /** Sans dire que le runner n'a pas pu compter ses fichiers. */
        public Delivery(String title, String body, String head, String base, String repo, List<Commit> commits, String visibility,
                        Integer files, String branch) {
            this(title, body, head, base, repo, commits, visibility, files, branch, null);
        }

        /** Sans le nombre de ses fichiers ni sa branche (un runner d'avant V145, un test). */
        public Delivery(String title, String body, String head, String base, String repo, List<Commit> commits, String visibility) {
            this(title, body, head, base, repo, commits, visibility, null, null, null);
        }
    }

    /**
     * Pourquoi une pull request se demande alors que la personne l'avait accordée avec sa poussée : la raison
     * ({@code late}, {@code changed}, {@code visibility}, {@code rules}, {@code used}, {@code other}), l'heure de cet accord, et
     * la visibilité que la personne avait vue. La carte le dit en une phrase.
     */
    public record NotCovered(String reason, LocalDateTime allowedAt, String allowedVisibility) {}

    /** Un commit de la pull request : son SHA et son message entier. */
    public record Commit(String sha, String message) {}

    /**
     * @param canDecide la personne qui lit est celle qui a délégué, et la demande attend encore sa réponse
     * @param askedBy   {@code agent} ou {@code runner} : qui pose la demande, l'agent ou TaskForce (décision J4)
     * @param action    l'action que les règles ont jugée, pour la dire en mots (R78) ; vide pour un runner plus ancien
     * @param rule      la règle qui demande, et {@code reason} sa raison ; vides quand aucune ne couvre l'action
     * @param scope     la portée d'un accord : {@code ONCE}, ou {@code MISSION} pour le reste de la mission (R46)
     * @param waitingFor les personnes qu'une règle de l'entreprise désigne (R98), une liste par règle : le nom d'une
     *                   personne, ou la référence d'un rôle ({@code role:admin}...) ; vide pour un accord ordinaire
     * @param signatures le nombre de personnes distinctes qui accordent
     * @param separate   la personne qui a délégué ne signe pas
     * @param signedBy   qui a déjà accordé, quand l'accord en demande plusieurs
     * @param signedAt   l'heure de chaque signature, dans l'ordre de {@code signedBy}
     */
    public record Approval(
        Long id,
        String tool,
        String summary,
        String status,
        LocalDateTime createdAt,
        LocalDateTime expiresAt,
        LocalDateTime decidedAt,
        String decidedBy,
        boolean canDecide,
        String askedBy,
        String action,
        String rule,
        String reason,
        String scope,
        List<List<String>> waitingFor,
        int signatures,
        boolean separate,
        List<String> signedBy,
        /** La décision lie (une couche de l'entreprise, des obligations, le socle) : un accord n'y vaut qu'une fois. */
        boolean binding,
        List<LocalDateTime> signedAt,
        /** La poussée couvre aussi la pull request, si la personne le choisit (B2) : la carte offre trois choix. */
        boolean coversPullRequest,
        /** Ce que la personne a choisi : {@code PUSH_AND_OPEN}, {@code PUSH_ONLY}, ou nul. */
        String choice,
        /** La pull request que la demande montre, en entier ; nulle pour une autre demande. */
        Delivery delivery,
        /** L'accord de la poussée qui a couvert cette pull request : elle est passée sans carte. */
        Long coveredBy,
        /** Pourquoi cette pull request se demande alors que la personne l'avait accordée avec sa poussée ; nul sinon. */
        NotCovered notCovered,
        /** Une poussée dont les commits ne tiennent pas sur la carte : combien partent ; nul sinon. */
        Integer unshownCommits
    ) {

        /** Sans ce que V145 ajoute à la carte (un test). */
        public Approval(Long id, String tool, String summary, String status, LocalDateTime createdAt,
                        LocalDateTime expiresAt, LocalDateTime decidedAt, String decidedBy, boolean canDecide,
                        String askedBy, String action, String rule, String reason, String scope,
                        List<List<String>> waitingFor, int signatures, boolean separate, List<String> signedBy,
                        boolean binding, List<LocalDateTime> signedAt, boolean coversPullRequest, String choice,
                        Delivery delivery, Long coveredBy) {
            this(id, tool, summary, status, createdAt, expiresAt, decidedAt, decidedBy, canDecide, askedBy, action, rule,
                reason, scope, waitingFor, signatures, separate, signedBy, binding, signedAt, coversPullRequest, choice, delivery,
                coveredBy, null, null);
        }

        /** Une demande sans pull request (une autre action que la livraison, un test). */
        public Approval(Long id, String tool, String summary, String status, LocalDateTime createdAt,
                        LocalDateTime expiresAt, LocalDateTime decidedAt, String decidedBy, boolean canDecide,
                        String askedBy, String action, String rule, String reason, String scope,
                        List<List<String>> waitingFor, int signatures, boolean separate, List<String> signedBy,
                        boolean binding, List<LocalDateTime> signedAt) {
            this(id, tool, summary, status, createdAt, expiresAt, decidedAt, decidedBy, canDecide, askedBy, action, rule,
                reason, scope, waitingFor, signatures, separate, signedBy, binding, signedAt, false, null, null, null);
        }

        /** Sans l'heure des signatures (une demande ordinaire, un test). */
        public Approval(Long id, String tool, String summary, String status, LocalDateTime createdAt,
                        LocalDateTime expiresAt, LocalDateTime decidedAt, String decidedBy, boolean canDecide,
                        String askedBy, String action, String rule, String reason, String scope,
                        List<List<String>> waitingFor, int signatures, boolean separate, List<String> signedBy,
                        boolean binding) {
            this(id, tool, summary, status, createdAt, expiresAt, decidedAt, decidedBy, canDecide, askedBy, action, rule,
                reason, scope, waitingFor, signatures, separate, signedBy, binding, List.of());
        }

        /** Un accord sur une décision qui ne lie pas : il peut valoir pour le reste de la mission. */
        public Approval(Long id, String tool, String summary, String status, LocalDateTime createdAt,
                        LocalDateTime expiresAt, LocalDateTime decidedAt, String decidedBy, boolean canDecide,
                        String askedBy, String action, String rule, String reason, String scope,
                        List<List<String>> waitingFor, int signatures, boolean separate, List<String> signedBy) {
            this(id, tool, summary, status, createdAt, expiresAt, decidedAt, decidedBy, canDecide, askedBy, action, rule,
                reason, scope, waitingFor, signatures, separate, signedBy, false, List.of());
        }

        /** Un accord ordinaire, que la personne qui a délégué donne seule. */
        public Approval(Long id, String tool, String summary, String status, LocalDateTime createdAt,
                        LocalDateTime expiresAt, LocalDateTime decidedAt, String decidedBy, boolean canDecide,
                        String askedBy, String action, String rule, String reason, String scope) {
            this(id, tool, summary, status, createdAt, expiresAt, decidedAt, decidedBy, canDecide, askedBy, action, rule,
                reason, scope, List.of(), 1, false, List.of(), false, List.of());
        }
    }
}
