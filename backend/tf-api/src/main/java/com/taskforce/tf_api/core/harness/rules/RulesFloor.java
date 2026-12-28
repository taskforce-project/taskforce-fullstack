package com.taskforce.tf_api.core.harness.rules;

import java.util.List;
import java.util.Map;
import java.util.Set;

import com.taskforce.tf_api.core.harness.rules.RulesBundle.Rule;
import com.taskforce.tf_api.core.harness.rules.RulesEngine.Decision;

/**
 * Le socle (R157, séance n°22) : ce que TaskForce garantit dans son code, quelles que soient les règles du paquet. Il
 * se juge dans le moteur, après la table et toutes les couches de l'entreprise, et ne fait que durcir la décision.
 *
 * <ol>
 *   <li>Aucun secret ne sort : une action qui en porte un est refusée, quel que soit son auteur.</li>
 *   <li>Aucun agent ne change les règles.</li>
 *   <li>Une action irréversible d'un agent ne part jamais sans une personne (R1) : la classe de l'action selon TaskForce
 *   ({@link #classOf}), et celle que déclare la règle qui l'autorise, sont appliquées (R98) ; une sortie réversible sans
 *   action inverse ne l'est pas.</li>
 *   <li>Jamais les trois à la fois sans une personne (R158) : après un contenu non fiable, avec des données sensibles,
 *   une écriture ou une communication au-dehors est demandée.</li>
 * </ol>
 *
 * <p>Le socle porte un numéro, que le paquet de règles dit ({@code floor}) : le moteur juge avec celui-là. Au socle 2,
 * l'exception à R1 pour la lecture du web (ADR-032) : une recherche ou une page lue est une lecture quand le socle voit ce
 * qui part (la requête, l'adresse et son hôte) et que l'hôte est sur l'internet public. Elle reste sous les deux autres
 * gardes : un secret ne part pas ; après un contenu de dehors, sur des données de l'entreprise, une page qu'aucune personne
 * n'a fournie est demandée. Des titres ou des noms seuls du dehors (l'état léger) suffisent pour elle, et pour une commande
 * que sa règle laisse sortir : l'agent en compose l'adresse, et elle part là où elle la nomme. Au socle 1, et pour une
 * lecture dont il ne voit pas ce qui part, une lecture du web reste une sortie à sens unique.</p>
 *
 * <p>Au socle 2 encore, cocher une ligne de la checklist de l'issue de la mission est une écriture dans la copie : un bit
 * sur sa propre issue, que le serveur garde comme une déclaration de l'agent, et qui n'envoie rien hors de TaskForce.
 * Décocher, ou cocher la ligne d'une autre issue, reste une sortie réversible.</p>
 *
 * <p>Les faits qu'il lit : {@code actor} ({@code agent} ou {@code person} ; absent, c'est un agent), {@code secret},
 * {@code untrusted}, {@code titles} (seuls des titres ou des noms du dehors) et {@code sensitive} ({@code "true"} quand ils
 * tiennent), et pour une lecture du web {@code query},
 * {@code url}, {@code host} et {@code source} ({@code provided} pour une adresse fournie par une personne), et pour une
 * ligne de checklist {@code change} ({@code checklist.done}), {@code done} et {@code issue} ({@code mission} pour l'issue
 * de la mission). Ceux qui jugent
 * une action les produisent : le runner pour Claude Code, le serveur pour Cortex et pour les gestes d'une personne.</p>
 */
public final class RulesFloor {

    public static final String OWNER = "TaskForce";
    private static final String REVIEW = "2027-01-31";

    /**
     * Le socle de ce moteur : 2 depuis l'exception à R1 pour la lecture du web (ADR-032). Un paquet émis pour un socle plus
     * récent ne se juge pas ici : le moteur le refuse plutôt que de le juger avec des gardes qui ne sont plus les siennes.
     * Le socle 2 est figé à partir de la sortie qui le publie : un assouplissement après elle prend un nouveau numéro, car un
     * vérificateur d'avant rejugerait l'action permise comme demandée, et lirait une preuve saine comme retouchée.
     */
    public static final int VERSION = 2;

    public static final String READ = "read";
    public static final String SANDBOX_WRITE = "sandbox-write";
    public static final String REVERSIBLE_EXIT = "reversible-exit";
    public static final String IRREVERSIBLE = "irreversible";

    public static final Rule NO_SECRET = rule("floor-no-secret", RulesEngine.DENY,
        "A secret never leaves TaskForce: this action carries one, so it doesn't run.");
    public static final Rule NO_AGENT_RULES = rule("floor-no-agent-rules", RulesEngine.DENY,
        "No agent changes the rules: only a person who may change them does.");
    public static final Rule IRREVERSIBLE_NEEDS_PERSON = rule("floor-irreversible", RulesEngine.ASK,
        "An action that can't be undone never runs without a person's decision.");
    public static final Rule THREE_AT_ONCE = rule("floor-three-at-once", RulesEngine.ASK,
        "This would act outside after reading content from outside, with your company's data at hand: a person decides.");

    /** Les règles du socle, dans l'ordre où le moteur les juge. */
    public static final List<Rule> RULES = List.of(NO_SECRET, NO_AGENT_RULES, IRREVERSIBLE_NEEDS_PERSON, THREE_AT_ONCE);

    private static final Set<String> READS = Set.of("file.read", "file.search", "issue.read", "knowledge.search", "mcp.read");
    private static final Set<String> SANDBOX = Set.of("file.write", "git.commit", "mission.start");
    private static final Set<String> REVERSIBLE = Set.of("issue.create", "issue.update", "comment.create",
        "project.create", "knowledge.create");
    private static final Set<String> ONE_WAY = Set.of("mcp.write", "issue.delete", "harness.change");
    /** Ce que change un {@code issue.update} qui coche ou décoche une ligne de la checklist. */
    public static final String CHECKLIST_DONE = "checklist.done";
    /** Lire le web : une recherche, une page. Au socle 1, des sorties à sens unique ; au socle 2, des lectures (ADR-032). */
    private static final Set<String> WEB_READS = Set.of("web.search", "web.fetch");

    private RulesFloor() {
    }

    /** La classe d'une action selon le socle de ce moteur ({@link #VERSION}). */
    public static String classOf(Map<String, String> facts) {
        return classOf(facts, VERSION);
    }

    /**
     * La classe d'une action selon TaskForce, d'après ses seuls faits ; nulle quand ils ne suffisent pas (une commande :
     * les règles en décident). Pousser n'est réversible que sur la branche de l'agent d'un dépôt privé, une pull request
     * que sur un dépôt privé ; ailleurs, ou sans savoir, c'est une porte qui ne se referme pas. Une lecture du web est une
     * lecture au socle 2, quand le socle voit ce qui part ({@link #seesWhatLeaves}).
     */
    public static String classOf(Map<String, String> facts, int floor) {
        String action = facts.get("action");
        if (action == null) {
            return null;
        }
        if (READS.contains(action)) {
            return READ;
        }
        if (SANDBOX.contains(action) || checksOwnItem(facts, floor)) {
            return SANDBOX_WRITE;
        }
        if (REVERSIBLE.contains(action)) {
            return REVERSIBLE_EXIT;
        }
        if (WEB_READS.contains(action)) {
            return floor >= 2 && seesWhatLeaves(facts) ? READ : IRREVERSIBLE;
        }
        if (ONE_WAY.contains(action)) {
            return IRREVERSIBLE;
        }
        boolean isPrivate = "private".equals(facts.get("repoVisibility"));
        if ("git.push".equals(action)) {
            String branch = facts.get("branch");
            return isPrivate && branch != null && Glob.matches("tf/**", branch) ? REVERSIBLE_EXIT : IRREVERSIBLE;
        }
        if ("pr.open".equals(action)) {
            return isPrivate ? REVERSIBLE_EXIT : IRREVERSIBLE;
        }
        return null;
    }

    /**
     * L'agent coche une ligne de la checklist de l'issue de sa mission, au socle 2 : {@code done} à {@code true}, rien
     * d'autre. Sans l'un de ces faits, la règle ne joue pas : décocher efface ce qu'une personne a pu cocher, et une autre
     * issue n'est pas la sienne.
     */
    static boolean checksOwnItem(Map<String, String> facts, int floor) {
        return floor >= 2 && "issue.update".equals(facts.get("action")) && CHECKLIST_DONE.equals(facts.get("change"))
            && isTrue(facts.get("done")) && "mission".equals(facts.get("issue"));
    }

    /**
     * Le socle voit ce qu'une lecture du web envoie : la requête d'une recherche ; l'adresse d'une page et son hôte, sur
     * l'internet public. Sans cela (un adaptateur qui ne les donne pas, une adresse locale), il ne peut garder ni le secret
     * ni les données de l'entreprise : la lecture reste une sortie à sens unique.
     */
    static boolean seesWhatLeaves(Map<String, String> facts) {
        if ("web.search".equals(facts.get("action"))) {
            return present(facts.get("query"));
        }
        String host = facts.get("host");
        return present(facts.get("url")) && present(host) && !LocalHost.is(host);
    }

    /** La décision des règles, durcie par le socle de ce moteur. */
    static Decision apply(Decision decision, Map<String, String> facts) {
        return apply(decision, facts, VERSION);
    }

    /**
     * La décision des règles, durcie par le socle {@code floor}. Le socle ne relâche jamais : il ne rend que plus strict ou
     * pareil, et une décision qui refuse déjà garde la règle qui l'a prise.
     */
    static Decision apply(Decision decision, Map<String, String> facts, int floor) {
        if (RulesEngine.DENY.equals(decision.effect())) {
            return decision;
        }
        if (isTrue(facts.get("secret")) || hidesWhatLeaves(facts)) {
            return new Decision(RulesEngine.DENY, NO_SECRET);
        }
        boolean person = "person".equals(facts.get("actor"));
        if (!person && "harness.change".equals(facts.get("action"))) {
            return new Decision(RulesEngine.DENY, NO_AGENT_RULES);
        }
        if (person || !RulesEngine.ALLOW.equals(decision.effect())) {
            return decision;
        }
        Rule rule = decision.rule();
        String actionClass = classOf(facts, floor);
        if (IRREVERSIBLE.equals(actionClass) || (rule != null && !reversible(rule))) {
            return new Decision(RulesEngine.ASK, IRREVERSIBLE_NEEDS_PERSON);
        }
        boolean sensitive = isTrue(facts.get("sensitive"));
        if (sensitive && isTrue(facts.get("untrusted")) && (goesOut(actionClass, rule) || carriesOut(facts, floor))) {
            return new Decision(RulesEngine.ASK, THREE_AT_ONCE);
        }
        // L'état léger : après des titres ou des noms seuls du dehors, ce qui part vers une adresse que l'agent compose se
        // demande, une page qu'aucune personne n'a fournie ou une commande que sa règle laisse sortir ; le reste passe.
        if (sensitive && isTrue(facts.get("titles"))
                && (carriesOut(facts, floor) || (actionClass == null && goesOut(null, rule)))) {
            return new Decision(RulesEngine.ASK, THREE_AT_ONCE);
        }
        return decision;
    }

    /**
     * Une page dont l'adresse porte une tabulation, un saut de ligne ou un retour chariot (R159 de #570, B1) : l'URL
     * standard, que suivent les clients HTTP, les retire avant de lire l'adresse. Ce qui part n'est donc pas ce qui a été
     * jugé, et un jeton coupé par l'un d'eux partirait entier : l'adresse se tient pour une adresse qui porte un secret.
     * Aucune adresse réelle n'en porte.
     */
    private static boolean hidesWhatLeaves(Map<String, String> facts) {
        String url = facts.get("url");
        return "web.fetch".equals(facts.get("action")) && url != null
            && (url.indexOf('\t') >= 0 || url.indexOf('\n') >= 0 || url.indexOf('\r') >= 0);
    }

    /** La classe que déclare une règle qui autorise : irréversible, ou une sortie sans action qui la défait, ne l'est pas. */
    private static boolean reversible(Rule rule) {
        String declared = rule.actionClass();
        if (IRREVERSIBLE.equals(declared)) {
            return false;
        }
        return !REVERSIBLE_EXIT.equals(declared) || (rule.inverse() != null && !rule.inverse().isBlank());
    }

    /**
     * Une écriture ou une communication hors de la copie de l'agent : une sortie, réversible ou non. Pour une action dont
     * TaskForce ne connaît pas la classe par ses faits (une commande), celle de la règle qui l'autorise : une lecture ou
     * une écriture dans la copie reste dedans ; sans règle, c'est une sortie.
     */
    private static boolean goesOut(String actionClass, Rule rule) {
        if (actionClass != null) {
            return REVERSIBLE_EXIT.equals(actionClass) || IRREVERSIBLE.equals(actionClass);
        }
        if (rule == null) {
            return true;
        }
        return !READ.equals(rule.actionClass()) && !SANDBOX_WRITE.equals(rule.actionClass());
    }

    /**
     * Une lecture du web qui peut emporter des données de l'entreprise (ADR-032) : une page dont l'adresse n'est pas une
     * source fournie par une personne, puisque l'agent en compose l'adresse et qu'elle part vers l'hôte qu'elle nomme. Une
     * recherche ne va qu'au service de recherche de l'éditeur de l'agent, que l'auteur d'une page lue ne lit pas : elle part.
     */
    private static boolean carriesOut(Map<String, String> facts, int floor) {
        return floor >= 2 && "web.fetch".equals(facts.get("action")) && !"provided".equals(facts.get("source"));
    }

    private static boolean present(String fact) {
        return fact != null && !fact.isBlank();
    }

    private static boolean isTrue(String fact) {
        return "true".equals(fact);
    }

    private static Rule rule(String id, String effect, String reason) {
        return new Rule(id, null, IRREVERSIBLE, effect, null, OWNER, reason, REVIEW);
    }
}
