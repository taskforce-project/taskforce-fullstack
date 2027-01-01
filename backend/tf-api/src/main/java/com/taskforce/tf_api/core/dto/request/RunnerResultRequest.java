package com.taskforce.tf_api.core.dto.request;

import java.util.List;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * Résultat posté par un runner local à la fin d'un run (ADR-013).
 *
 * @param status    {@code DONE} ou {@code FAILED}
 * @param summary   résumé du travail (attendu quand DONE)
 * @param resultUrl lien du résultat, typiquement la pull request ; http(s) uniquement, car il est rendu
 *                  cliquable dans l'interface
 * @param error     message d'échec (attendu quand FAILED)
 * @param refused   vrai quand une règle a refusé la mission au départ : ce n'est pas une panne (R38) ; un runner plus
 *                  ancien ne l'envoie pas
 */
public record RunnerResultRequest(
    @NotBlank @Pattern(regexp = "DONE|FAILED", message = "status must be DONE or FAILED")
    String status,

    @Size(max = 8000)
    String summary,

    @Size(max = 1000) @Pattern(regexp = "^https?://\\S+$", message = "resultUrl must be an http(s) URL")
    String resultUrl,

    @Size(max = 4000)
    String error,

    Boolean refused,

    /** La branche de l'agent et ses commits, pour la carte de résultat (R78) ; absents sans changement de code. */
    @Size(max = 255)
    String branch,

    @Min(0)
    Integer commits,

    /** Les tests du projet tels que le runner les a lancés (R32) ; absents quand aucun n'a tourné. */
    @Valid
    Tests tests,

    /** La session de l'agent, pour qu'une reprise la continue (R139) ; un runner plus ancien ne l'envoie pas. */
    @Pattern(regexp = "[0-9a-fA-F-]{8,64}", message = "agentSession must be a session id")
    String agentSession,

    /**
     * Combien d'événements le runner a numérotés pour ce run (TF-J2-7) : moins sont arrivés, le dossier marque le trou.
     * Absent d'un runner plus ancien.
     */
    @Min(0)
    Integer events,

    /** La session brute de l'agent, gardée à part sur le poste, et que le dossier référence par son empreinte (R212). */
    @Valid
    Session session,

    /** Le dernier commit de la branche de l'agent, quand il en a fait. */
    @Pattern(regexp = "[0-9a-f]{40,64}", message = "head must be a commit hash")
    String head,

    /** Ce que la mission a consommé, tel que Claude Code l'annonce ; absent quand il ne l'a pas dit, ou d'un runner plus ancien. */
    @Valid
    Usage usage
) {

    /** Un résultat comme l'envoie un runner d'avant l'arbre du travail : sans consommation. */
    public RunnerResultRequest(String status, String summary, String resultUrl, String error, Boolean refused,
                               String branch, Integer commits, Tests tests, String agentSession, Integer events, Session session,
                               String head) {
        this(status, summary, resultUrl, error, refused, branch, commits, tests, agentSession, events, session, head, null);
    }

    /** Un résultat sans les faits de la carte, comme les envoie un runner plus ancien. */
    public RunnerResultRequest(String status, String summary, String resultUrl, String error, Boolean refused) {
        this(status, summary, resultUrl, error, refused, null, null, null, null);
    }

    /** Un résultat avec les faits de la carte, sans session d'agent. */
    public RunnerResultRequest(String status, String summary, String resultUrl, String error, Boolean refused,
                               String branch, Integer commits, Tests tests) {
        this(status, summary, resultUrl, error, refused, branch, commits, tests, null);
    }

    /** Un résultat comme l'envoie un runner d'avant la 1.18 : sans compte d'événements, ni session brute, ni commit. */
    public RunnerResultRequest(String status, String summary, String resultUrl, String error, Boolean refused,
                               String branch, Integer commits, Tests tests, String agentSession) {
        this(status, summary, resultUrl, error, refused, branch, commits, tests, agentSession, null, null, null);
    }

    /**
     * La session brute de l'agent telle que le runner l'a lue (sa sortie {@code stream-json}), gardée sur le poste : son
     * identifiant, son empreinte, sa taille.
     */
    public record Session(
        @Pattern(regexp = "[0-9a-fA-F-]{8,64}", message = "session id must be a session id") String id,
        @NotBlank @Pattern(regexp = RunnerEventsRequest.SHA256, message = "sha256 must be a sha256 digest") String sha256,
        @Min(0) long bytes
    ) {}

    /**
     * La consommation d'une mission, telle que Claude Code l'annonce : ce n'est ni une mesure de TaskForce, ni une facture.
     *
     * @param turns            les tours de l'agent principal
     * @param durationMs       le temps que Claude Code a tourné, à l'horloge du runner
     * @param main             les jetons de l'agent principal, sans ses sous-agents
     * @param models           tout ce que la mission a consommé, sous-agents compris, un modèle par ligne
     * @param apiPriceMicroUsd ce que ces jetons coûteraient au prix de l'API, en millionièmes de dollar : une équivalence, que la
     *                         personne paie un abonnement ou à l'usage
     * @param includesEarlier  vrai quand la session reprise recompte la mission d'avant et que la part de celle-ci n'est pas dite
     * @param unread           vrai quand TaskForce a refusé ces nombres et que le résultat est revenu sans eux
     */
    public record Usage(
        @Min(0) @Max(1_000_000) Integer turns,
        @Min(0) @Max(MAX_COUNT) Long durationMs,
        @Valid RunnerEventsRequest.Tokens main,
        @Size(max = 20) List<@Valid ModelUsage> models,
        @Min(0) @Max(MAX_COUNT) Long apiPriceMicroUsd,
        Boolean includesEarlier,
        Boolean unread
    ) {

        /** Une consommation que TaskForce a lue. */
        public Usage(Integer turns, Long durationMs, RunnerEventsRequest.Tokens main, List<ModelUsage> models, Long apiPriceMicroUsd,
                     Boolean includesEarlier) {
            this(turns, durationMs, main, models, apiPriceMicroUsd, includesEarlier, null);
        }
    }

    /** Ce qu'un modèle a consommé dans la mission, et son équivalence au prix de l'API. */
    public record ModelUsage(
        @NotBlank @Size(max = 120) String model,
        @NotNull @Min(0) @Max(MAX_COUNT) Long input,
        @NotNull @Min(0) @Max(MAX_COUNT) Long output,
        @NotNull @Min(0) @Max(MAX_COUNT) Long cacheRead,
        @NotNull @Min(0) @Max(MAX_COUNT) Long cacheWrite,
        @Min(0) @Max(MAX_COUNT) Long apiPriceMicroUsd
    ) {}

    /** Un entier que tout JSON relit exactement. */
    private static final long MAX_COUNT = 9_007_199_254_740_991L;

    /**
     * @param passedCount combien ont passé, et {@code total} sur combien, quand la sortie des tests le dit
     */
    public record Tests(
        @NotBlank @Size(max = 500) String command,
        boolean ran,
        boolean passed,
        @Min(0) Integer passedCount,
        @Min(0) Integer total
    ) {}
}
