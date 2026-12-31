package com.taskforce.tf_api.core.dto.request;

import java.util.List;
import java.util.Map;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * Lot d'événements d'un run, posté par le runner local : la chronologie en direct (OSS-5.3) et le dossier de preuve
 * (spécification de la v2, §9 ; TF-J2-7).
 *
 * @param events 50 au plus par appel ; le texte est tronqué à 2000 caractères au stockage
 */
public record RunnerEventsRequest(
    @NotEmpty @Size(max = 50)
    List<@Valid Event> events
) {

    /** {@code sha256:} et 64 chiffres hexadécimaux. */
    public static final String SHA256 = "sha256:[0-9a-f]{64}";

    /**
     * @param kind    {@code start}, {@code text}, {@code tool}, {@code error}, {@code denied} (l'agent), {@code decision}
     *                (une règle, au seul dossier de preuve), {@code exit} (une sortie faite ou non par le runner),
     *                {@code limit} (le plafond d'événements du runner atteint), {@code test} (les tests du projet lancés
     *                par le runner après l'agent, S1), {@code brief} (le texte remis à l'agent, au seul dossier) ou
     *                {@code agent} (l'agent réellement lancé : sa version, son modèle, sa session), {@code read} (une
     *                lecture du web à son résultat, au seul dossier, ADR-032) ou {@code output} (l'agent a reçu le
     *                résultat d'une commande sortie de la copie, ou il compte comme reçu ; au seul dossier, ADR-032) :
     *                {@code input} porte l'empreinte de son entrée, la même que celle de la décision qui l'a jugée ; ou, pour
     *                l'arbre du travail, au seul dossier, {@code agent-started} (un sous-agent est lancé),
     *                {@code agent-ended} (il a fini) et {@code done} (un appel d'outil a rendu son résultat, sans erreur)
     * @param effect  pour {@code decision}, l'effet de la règle ; pour {@code exit}, ce qui s'est passé : {@code allow}
     *                si la sortie est faite, {@code deny} sinon
     * @param rule    pour {@code decision}, la règle qui l'a donnée ; absente quand aucune ne s'applique
     * @param n       le numéro de l'événement chez le runner (1, 2, 3...) : un numéro qui manque dit un lot perdu, et
     *                le dossier le marque ; absent d'un runner plus ancien
     * @param facts   pour {@code decision}, les faits que les règles ont jugés, un jeu par morceau de l'appel : un tiers
     *                rejuge l'action avec le paquet exporté
     * @param input   pour {@code decision}, l'empreinte de l'entrée de l'outil (son JSON canonique) : l'action exacte
     * @param written pour {@code decision} sur une écriture de fichier, le fichier et l'empreinte de ce qui s'y écrit
     * @param body    pour {@code brief}, le texte entier remis à l'agent : il est gardé à côté de la chaîne
     * @param agent   pour {@code agent}, ce que l'agent dit de lui-même au démarrage
     * @param test    pour {@code test}, ce que le runner a lancé et ce qu'il en a lu
     * @param read    pour {@code read}, ce que le dossier garde de la lecture ; {@code input} porte l'empreinte de l'entrée,
     *                la même que celle de la décision qui l'a jugée
     * @param work    la place de l'événement dans l'arbre du travail : son appel d'outil, son sous-agent ; absente d'un
     *                runner plus ancien
     */
    public record Event(
        @NotBlank
        @Pattern(regexp = "start|text|tool|error|denied|decision|exit|limit|test|brief|agent|read|output|agent-started|agent-ended|done",
            message = "kind must be start, text, tool, error, denied, decision, exit, limit, test, brief, agent, read, output, "
                + "agent-started, agent-ended or done")
        String kind,

        @Size(max = 120)
        String tool,

        @NotNull @Size(max = 4000)
        String text,

        @Pattern(regexp = "allow|ask|deny", message = "effect must be allow, ask or deny")
        String effect,

        @Size(max = 80)
        String rule,

        @Min(1)
        Integer n,

        @Size(max = 20)
        List<@Size(max = 30) Map<@Size(max = 60) String, @Size(max = 4000) String>> facts,

        @Pattern(regexp = SHA256, message = "input must be a sha256 digest")
        String input,

        @Valid
        Written written,

        @Size(max = 200_000)
        String body,

        @Valid
        Agent agent,

        @Valid
        Test test,

        @Valid
        WebRead read,

        // Sans @Valid : une place qui ne tient pas dans ses bornes se laisse tomber, jamais l'événement ni son lot
        // (MissionWorkTree.sound).
        Work work
    ) {

        /** Un événement de la chronologie, sans décision. */
        public Event(String kind, String tool, String text) {
            this(kind, tool, text, null, null);
        }

        /** Un événement comme les envoie un runner d'avant la 1.18 : ni numéro ni empreinte. */
        public Event(String kind, String tool, String text, String effect, String rule) {
            this(kind, tool, text, effect, rule, null, null, null, null, null, null, null);
        }

        /** Un événement comme les envoie un runner d'avant l'étape 1 : sans lecture du web. */
        public Event(String kind, String tool, String text, String effect, String rule, Integer n,
                     List<Map<String, String>> facts, String input, Written written, String body, Agent agent, Test test) {
            this(kind, tool, text, effect, rule, n, facts, input, written, body, agent, test, null, null);
        }

        /** Un événement comme les envoie un runner d'avant l'arbre du travail : sans appel ni sous-agent. */
        public Event(String kind, String tool, String text, String effect, String rule, Integer n,
                     List<Map<String, String>> facts, String input, Written written, String body, Agent agent, Test test,
                     WebRead read) {
            this(kind, tool, text, effect, rule, n, facts, input, written, body, agent, test, read, null);
        }
    }

    /** Le plus grand numéro d'appel ou de sous-agent : bien au-delà du plafond d'événements d'un dossier. */
    private static final long MAX_NUMBER = 1_000_000;
    /** Le plus grand compte ou la plus longue durée qu'un dossier garde : un entier que tout JSON relit exactement. */
    private static final long MAX_COUNT = 9_007_199_254_740_991L;

    /**
     * La place d'un événement dans l'arbre du travail (contracts/README.md, « The work tree »). {@code call} : le numéro de
     * l'appel d'outil dans la mission, tiré par le runner, le même pour son jugement, sa demande et son résultat.
     * {@code agent} : le numéro du sous-agent qui agit, dans l'ordre des lancements ; absent pour l'agent principal.
     * {@code durationMs} : le temps que l'outil a pris, tel que Claude Code le donne ; absent quand il ne le donne pas.
     * {@code unplaced} : la place n'a pas pu se dire ; elle est inconnue, ce n'est pas celle de l'agent principal.
     */
    public record Work(
        @Min(1) @Max(MAX_NUMBER) Integer call,
        @Min(1) @Max(MAX_NUMBER) Integer agent,
        @Min(0) @Max(MAX_COUNT) Long durationMs,
        @Valid Launch started,
        @Valid Finish ended,
        Boolean unplaced
    ) {

        /** Une place qui se dit. */
        public Work(Integer call, Integer agent, Long durationMs, Launch started, Finish ended) {
            this(call, agent, durationMs, started, ended, null);
        }

        /** Un appel d'outil, et le sous-agent qui l'a fait ; sans durée. */
        public Work(Integer call, Integer agent) {
            this(call, agent, null, null, null);
        }
    }

    /**
     * Le lancement d'un sous-agent : celui qui l'a lancé (absent : l'agent principal), le nom que l'agent lui a donné (ses
     * mots), son type, le modèle que l'agent a demandé pour lui, et s'il travaille pendant que
     * celui qui l'a lancé continue. Sa consigne est le {@code body} de l'événement. {@code unseen} : le runner n'a pas vu qui
     * l'a lancé ; celui qui manque est alors inconnu, ce n'est pas l'agent principal.
     */
    public record Launch(
        @Min(1) @Max(MAX_NUMBER) Integer parent,
        @Size(max = 500) String name,
        @Size(max = 120) String type,
        @Size(max = 120) String modelAsked,
        Boolean background,
        Boolean unseen
    ) {

        /** Un sous-agent dont le lancement s'est vu. */
        public Launch(Integer parent, String name, String type, String modelAsked, Boolean background) {
            this(parent, name, type, modelAsked, background, null);
        }
    }

    /**
     * La fin d'un sous-agent, telle que Claude Code la dit : comment il a fini, son temps, combien d'actions il compte, ses
     * jetons, les modèles que ses réponses ont nommés, combien de fois sa conversation a été résumée. Ce que Claude Code ne
     * dit pas reste absent.
     */
    public record Finish(
        @NotNull @Pattern(regexp = "completed|failed|stopped", message = "status must be completed, failed or stopped") String status,
        @Min(0) @Max(MAX_COUNT) Long durationMs,
        @Min(0) @Max(MAX_NUMBER) Integer actions,
        @Valid Tokens tokens,
        @Pattern(regexp = "transcript|stream", message = "tokensFrom must be transcript or stream") String tokensFrom,
        @Size(max = 10) List<@Size(max = 120) String> models,
        @Min(0) @Max(MAX_NUMBER) Integer compactions
    ) {}

    /** Des jetons, tels que Claude Code les compte : {@code output} absent quand il ne le donne pas, jamais zéro. */
    public record Tokens(
        @NotNull @Min(0) @Max(MAX_COUNT) Long input,
        @Min(0) @Max(MAX_COUNT) Long output,
        @NotNull @Min(0) @Max(MAX_COUNT) Long cacheRead,
        @NotNull @Min(0) @Max(MAX_COUNT) Long cacheWrite
    ) {}

    /**
     * Une lecture du web à son résultat (ADR-032) : ce qui est parti (l'adresse ou la requête, entière : le runner coupe
     * d'une coupe marquée ce qui dépasse 4 000 caractères), si une personne avait fourni la page ({@code provided} ou
     * {@code found}, seulement quand TaskForce a donné les sources), ce que Claude Code dit du résultat (le statut, son
     * texte, le type du contenu, sa longueur, sa taille, l'adresse réellement lue, la durée), les adresses qu'une recherche a
     * trouvées, l'empreinte de ce que l'agent a reçu, et l'heure du poste à son arrivée.
     */
    public record WebRead(
        @NotBlank @Pattern(regexp = "web\\.fetch|web\\.search", message = "action must be web.fetch or web.search") String action,
        @Size(max = 4000) String url,
        @Size(max = 4000) String query,
        @Pattern(regexp = "provided|found", message = "source must be provided or found") String source,
        boolean ok,
        @Min(100) @Max(999) Integer status,
        @Size(max = 120) String statusText,
        @Size(max = 200) String contentType,
        @Min(0) Long pageChars,
        @Min(0) Long bytes,
        @Size(max = 4000) String finalUrl,
        @Min(0) Long durationMs,
        @Size(max = 20) List<@Size(max = 300) String> results,
        @NotNull @Valid WebReadReceived received,
        @Size(max = 40) String at
    ) {}

    /** Ce que l'agent a reçu de sa lecture : l'empreinte du résultat tel que sa session le garde, en caractères et en octets. */
    public record WebReadReceived(
        @NotNull @Pattern(regexp = SHA256, message = "sha256 must be a sha256 digest") String sha256,
        @Min(0) long chars,
        @Min(0) long bytes
    ) {}

    /**
     * Une écriture de fichier jugée par les règles : le chemin dans la copie, et l'empreinte de ce que le fichier contiendra
     * si l'écriture passe ; le relevé final des fichiers porte la même empreinte pour le contenu qui reste.
     */
    public record Written(
        @NotBlank @Size(max = 1000) String path,
        @Pattern(regexp = SHA256, message = "sha256 must be a sha256 digest") String sha256,
        @Min(0) Long bytes
    ) {}

    /**
     * L'agent réellement lancé : sa version, sa session, le modèle de la mission (celui que ses réponses ont nommé quand
     * elles l'ont fait, sinon celui de sa configuration), celui de sa configuration, chaque modèle que ses réponses ont
     * nommé, et qui sert le modèle, lu dans la configuration du poste (R159, L5). {@code providerFrom} : d'où le runner l'a
     * lu, {@code launch-configuration} (l'environnement et les réglages que Claude Code charge au lancement, second tour,
     * L-c) ; absent d'un runner plus ancien, qui ne lisait que son environnement. {@code providerUnread} : ce que le
     * runner n'en lit pas, le registre de Windows, le profil géré de macOS, les réglages poussés par le serveur
     * (troisième tour, c-a). {@code outsideRule} : la version de la règle par laquelle le runner compte ce que les outils de
     * l'agent rapportent du dehors ; le vérificateur ne présume une action sortie que dans un dossier qui la porte. Absente
     * d'un runner plus ancien. {@code treeRule} : la version de la règle de l'arbre du travail ; dans un dossier qui la porte,
     * une action sans numéro de sous-agent est de l'agent principal, ailleurs elle ne le dit pas.
     */
    public record Agent(
        @Size(max = 80) String version,
        @Size(max = 120) String model,
        @Size(max = 64) String session,
        @Size(max = 80) String provider,
        @Size(max = 120) String configured,
        @Size(max = 10) List<@Size(max = 120) String> served,
        @Size(max = 40) String providerFrom,
        @Size(max = 4) List<@Size(max = 40) @Pattern(regexp = "[a-z-]+", message = "providerUnread names a source, like windows-registry") String> providerUnread,
        @Min(1) @Max(1000) Integer outsideRule,
        @Min(1) @Max(1000) Integer treeRule
    ) {

        /** L'agent comme le décrit un runner d'avant la relecture R159 : ni modèle de configuration ni modèle servi. */
        public Agent(String version, String model, String session, String provider) {
            this(version, model, session, provider, null, null, null, null, null, null);
        }

        /** L'agent comme le décrit un runner du premier tour de la relecture R159 : sans dire d'où vient le fournisseur. */
        public Agent(String version, String model, String session, String provider, String configured, List<String> served) {
            this(version, model, session, provider, configured, served, null, null, null, null);
        }

        /** L'agent comme le décrit un runner du second tour : sans dire ce qu'il ne lit pas. */
        public Agent(String version, String model, String session, String provider, String configured, List<String> served,
                     String providerFrom) {
            this(version, model, session, provider, configured, served, providerFrom, null, null, null);
        }

        /** L'agent comme le décrit un runner d'avant la règle de ce que les outils rapportent : sans {@code outsideRule}. */
        public Agent(String version, String model, String session, String provider, String configured, List<String> served,
                     String providerFrom, List<String> providerUnread) {
            this(version, model, session, provider, configured, served, providerFrom, providerUnread, null, null);
        }

        /** L'agent comme le décrit un runner d'avant l'arbre du travail : sans {@code treeRule}. */
        public Agent(String version, String model, String session, String provider, String configured, List<String> served,
                     String providerFrom, List<String> providerUnread, Integer outsideRule) {
            this(version, model, session, provider, configured, served, providerFrom, providerUnread, outsideRule, null);
        }
    }

    /**
     * Les tests du projet tels que le runner les a lancés : la commande, lancés ou non, passés ou non, les comptes quand
     * la sortie les donne, et l'empreinte de la sortie entière, que le runner garde sur le poste. {@code configured} faux :
     * le projet n'a pas de commande de test, rien n'a tourné. {@code definitionChanged} : les fichiers de la branche qui
     * disent comment les tests tournent, ou que la commande nomme ; le résultat ne dit alors que ce que donne la version
     * des tests de l'agent (R159, M5). {@code definitions} : ceux que le runner a trouvés dans le dépôt, changés ou non, la
     * liste qu'il a regardée (second tour, L-b).
     */
    public record Test(
        @NotBlank @Size(max = 500) String command,
        boolean ran,
        boolean passed,
        @Min(0) Integer passedCount,
        @Min(0) Integer total,
        @Pattern(regexp = SHA256, message = "output must be a sha256 digest") String output,
        @Min(0) Long outputBytes,
        Boolean configured,
        @Size(max = 20) List<@Size(max = 300) String> definitionChanged,
        @Size(max = 20) List<@Size(max = 300) String> definitions,
        /** Demandés dans cette mission et acceptés : le runner a gardé le oui sur le poste (vrai), ou n'a pas pu (faux). */
        Boolean kept,
        /** Lancés sous un oui gardé plus tôt sur le poste : d'où il vient, vide quand le poste ne le garde pas. */
        @Valid AllowedEarlier allowedEarlier
    ) {

        /** Des tests, comme les décrit un runner qui ne dit pas sous quel oui ils ont tourné. */
        public Test(String command, boolean ran, boolean passed, Integer passedCount, Integer total, String output, Long outputBytes,
                    Boolean configured, List<String> definitionChanged, List<String> definitions) {
            this(command, ran, passed, passedCount, total, output, outputBytes, configured, definitionChanged, definitions, null, null);
        }

        /** Des tests lancés, comme les décrit un runner qui ne dit pas si une commande est configurée. */
        public Test(String command, boolean ran, boolean passed, Integer passedCount, Integer total, String output, Long outputBytes) {
            this(command, ran, passed, passedCount, total, output, outputBytes, null, null, null);
        }

        /** Des tests, comme les décrit un runner d'avant la relecture R159 : rien sur la définition des tests. */
        public Test(String command, boolean ran, boolean passed, Integer passedCount, Integer total, String output, Long outputBytes,
                    Boolean configured) {
            this(command, ran, passed, passedCount, total, output, outputBytes, configured, null, null);
        }

        /** Des tests, comme les décrit un runner du premier tour : ce qui a changé, sans la liste regardée. */
        public Test(String command, boolean ran, boolean passed, Integer passedCount, Integer total, String output, Long outputBytes,
                    Boolean configured, List<String> definitionChanged) {
            this(command, ran, passed, passedCount, total, output, outputBytes, configured, definitionChanged, null);
        }
    }

    /**
     * D'où vient un oui gardé sur le poste : la clé de la tâche, le numéro de la mission et la date du oui, et rien d'autre, ni
     * titre ni résumé. Chacun manque quand le poste ne le garde pas : un oui gardé avant cette origine n'en a pas.
     */
    public record AllowedEarlier(
        @Min(1) Long run,
        @Size(max = 32) @Pattern(regexp = "[A-Za-z][A-Za-z0-9]{0,19}-\\d{1,9}", message = "issue must be a task key") String issue,
        @Size(max = 40) @Pattern(regexp = "\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z", message = "at must be a UTC instant") String at
    ) {
    }
}
