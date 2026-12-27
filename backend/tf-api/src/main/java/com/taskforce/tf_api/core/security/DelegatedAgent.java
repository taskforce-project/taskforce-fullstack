package com.taskforce.tf_api.core.security;

import java.util.Optional;
import java.util.function.Supplier;

import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;

import com.taskforce.tf_api.core.model.TextOrigin;

/**
 * L'agent qui agit pour la personne, quand la requête passe par la session déléguée d'une mission (ADR-013) : le
 * principal est alors celui du délégant, posé par {@link DeliverySessionFilter} avec le nom de l'agent du run. Les
 * services s'en servent pour dire, dans l'activité d'une issue, par qui l'action est passée (« Claude Code », au nom de
 * Pierre). Hors d'une session déléguée (la personne elle-même, un jeton personnel, une tâche de fond), rien.
 *
 * <p>Cortex aussi agit pour la personne : un geste qu'il fait dans la conversation (ADR-024) passe par
 * {@link #actingAs}, et l'activité dit « Cortex », au nom de la personne, comme pour l'agent d'une mission. Le modèle qui
 * le fait parler s'y ajoute ({@link #withModel}) : son commentaire dit « Cortex · qwen3:8b » (R123, séance n°18).</p>
 */
public final class DelegatedAgent {

    /** Le nom gardé quand un principal délégué ne porte pas celui de son agent. */
    static final String UNNAMED = "Agent";

    /** L'agent qui fait, dans ce fil, un geste au nom de la personne connectée (Cortex, dans la conversation). */
    private static final ThreadLocal<String> ACTING = new ThreadLocal<>();
    /** Le modèle qui fait parler cet agent, dans ce fil : celui qui a répondu à la personne. */
    private static final ThreadLocal<String> MODEL = new ThreadLocal<>();
    /**
     * Dans ce fil, ce qui s'écrit, un agent l'écrit : un outil du serveur MCP de TaskForce, quel que soit son appelant, ou
     * l'agent à l'essai.
     */
    private static final ThreadLocal<Boolean> AGENT = new ThreadLocal<>();
    /** Le run de l'agent à l'essai qui écrit dans ce fil ({@link #forTrialAgent}). */
    private static final ThreadLocal<Long> TRIAL_RUN = new ThreadLocal<>();
    /** Le niveau de ce qu'un modèle a rédigé et qu'une personne écrit dans ce fil ({@link #drafted}). */
    private static final ThreadLocal<TextOrigin> DRAFTED = new ThreadLocal<>();
    /** Dans ce fil, le serveur réécrit une note tout entière depuis des entrées connues ({@link #rewrite}). */
    private static final ThreadLocal<Boolean> REWRITE = new ThreadLocal<>();

    private DelegatedAgent() {}

    /** Le nom de l'agent qui agit pour la personne dans la requête en cours, ou vide. */
    public static Optional<String> current() {
        String acting = ACTING.get();
        if (acting != null) return Optional.of(acting);
        return of(SecurityContextHolder.getContext().getAuthentication());
    }

    /**
     * Fait {@code action} au nom de la personne connectée, par l'agent {@code agent} : ce que l'action garde dans
     * l'activité d'une issue le dit. Le nom ne vaut que pendant l'action, dans ce fil.
     */
    public static <T> T actingAs(String agent, Supplier<T> action) {
        String before = ACTING.get();
        ACTING.set(agent);
        try {
            return action.get();
        } finally {
            if (before == null) ACTING.remove();
            else ACTING.set(before);
        }
    }

    /**
     * La mission dont la requête en cours emprunte la session déléguée (ADR-013), ou vide : ce que l'agent d'une mission
     * fait dans TaskForce entre au dossier de cette mission (TF-J2-7). Cortex n'en a pas.
     */
    public static Optional<Long> missionRun() {
        return claim(DeliverySessionFilter.RUN_CLAIM);
    }

    /** L'issue de la mission de la session déléguée ; vide hors d'une mission (V142 : elle lit sa spec en entier). */
    public static Optional<Long> missionIssue() {
        return missionRun().isPresent() ? claim(DeliverySessionFilter.ISSUE_CLAIM) : Optional.empty();
    }

    private static Optional<Long> claim(String name) {
        if (!(SecurityContextHolder.getContext().getAuthentication() instanceof JwtAuthenticationToken token)) {
            return Optional.empty();
        }
        Object value = token.getToken().getClaims().get(name);
        if (value instanceof Number number) return Optional.of(number.longValue());
        if (value instanceof String text && text.matches("\\d{1,18}")) return Optional.of(Long.parseLong(text));
        return Optional.empty();
    }

    /**
     * Fait {@code action} pour un outil du serveur MCP de TaskForce : ce qu'elle écrit, un agent l'a écrit, et le geste de
     * Cortex qu'elle lui demande aussi ({@link #agentWrites}). Ne vaut que pendant l'action, dans ce fil.
     */
    public static <T> T throughMcp(Supplier<T> action) {
        return agentWriting(action);
    }

    /**
     * Fait {@code action} pour l'agent à l'essai (R51), une mission que TaskForce mène lui-même, sans session déléguée : ce
     * qu'elle écrit, un agent l'a écrit ({@link #agentWrites}), pour la mission {@code runId} ({@link #writingRun}), comme
     * pour l'agent d'une mission. Ne vaut que pendant l'action, dans ce fil.
     */
    public static <T> T forTrialAgent(Long runId, Supplier<T> action) {
        Long before = TRIAL_RUN.get();
        if (runId == null) TRIAL_RUN.remove();
        else TRIAL_RUN.set(runId);
        try {
            return agentWriting(action);
        } finally {
            if (before == null) TRIAL_RUN.remove();
            else TRIAL_RUN.set(before);
        }
    }

    /**
     * La mission pour laquelle un agent écrit dans ce fil : celle de la session déléguée ({@link #missionRun}), ou celle de
     * l'agent à l'essai ({@link #forTrialAgent}) ; vide hors d'une mission, comme pour un outil du serveur MCP appelé sans
     * session déléguée.
     */
    public static Optional<Long> writingRun() {
        Optional<Long> mission = missionRun();
        return mission.isPresent() ? mission : Optional.ofNullable(TRIAL_RUN.get());
    }

    /**
     * Fait {@code action} pour un texte qu'un modèle a rédigé depuis des entrées de niveau {@code level} (la spec d'une
     * issue, une note de l'ingestion) : ce qu'elle écrit prend au moins ce niveau ({@link #writingOrigin}), même quand une
     * personne l'approuve. Ne vaut que pendant l'action, dans ce fil ; le niveau d'un brouillon imbriqué ne fait pas
     * oublier le pire de l'autre.
     */
    public static <T> T drafted(TextOrigin level, Supplier<T> action) {
        TextOrigin before = DRAFTED.get();
        TextOrigin now = level == null ? TextOrigin.TEXT : level.worst(before);
        DRAFTED.set(now);
        try {
            return action.get();
        } finally {
            if (before == null) DRAFTED.remove();
            else DRAFTED.set(before);
        }
    }

    /**
     * Fait {@code action} pour le serveur qui réécrit une note tout entière, titre et contenu, depuis des entrées de niveau
     * {@code level} (l'ingestion) : rien de l'ancien texte ne reste, et la note prend ce niveau ({@link #rewriting}). Une
     * personne qui envoie un titre et un contenu complets ne réécrit pas : elle modifie, et le pire reste.
     */
    public static <T> T rewrite(TextOrigin level, Supplier<T> action) {
        Boolean before = REWRITE.get();
        REWRITE.set(Boolean.TRUE);
        try {
            return drafted(level, action);
        } finally {
            if (before == null) REWRITE.remove();
            else REWRITE.set(before);
        }
    }

    /** Si le serveur réécrit, dans ce fil, une note tout entière ({@link #rewrite}). */
    public static boolean rewriting() {
        return Boolean.TRUE.equals(REWRITE.get());
    }

    /**
     * Le niveau de ce qui s'écrit dans ce fil (V142) : {@link TextOrigin#TEXT} quand un agent l'écrit ({@link #agentWrites}),
     * le niveau du brouillon qu'une personne approuve ({@link #drafted}), sinon {@link TextOrigin#PEOPLE}. Seul le serveur
     * le pose : aucun champ du client n'y entre.
     */
    public static TextOrigin writingOrigin() {
        if (agentWrites()) return TextOrigin.TEXT;
        TextOrigin drafted = DRAFTED.get();
        return drafted == null ? TextOrigin.PEOPLE : drafted;
    }

    private static <T> T agentWriting(Supplier<T> action) {
        Boolean before = AGENT.get();
        AGENT.set(Boolean.TRUE);
        try {
            return action.get();
        } finally {
            if (before == null) AGENT.remove();
            else AGENT.set(before);
        }
    }

    /**
     * Si un agent écrit ce que la requête en cours écrit : elle passe par le serveur MCP de TaskForce, par la session
     * déléguée d'une mission, ou l'agent à l'essai l'écrit. Le texte d'une tâche qu'il écrit, ou un commentaire, est un
     * contenu du dehors, comme celui d'une issue importée (ADR-032 ; R159 de #570). Cortex dans la conversation écrit pour
     * la personne qui le lui demande : il n'y compte pas.
     */
    public static boolean agentWrites() {
        return Boolean.TRUE.equals(AGENT.get()) || missionRun().isPresent();
    }

    /** Le modèle qui fait parler l'agent de ce fil (Cortex : celui qui a répondu à la personne), ou vide. */
    public static Optional<String> model() {
        String model = MODEL.get();
        return model == null || model.isBlank() ? Optional.empty() : Optional.of(model.strip());
    }

    /**
     * Fait {@code action} avec le modèle {@code model} : ce qu'un agent y écrit pour la personne garde le nom du modèle
     * qui le faisait parler (R123). Le nom ne vaut que pendant l'action, dans ce fil ; un modèle nul n'en pose aucun.
     */
    public static <T> T withModel(String model, Supplier<T> action) {
        String before = MODEL.get();
        if (model == null) MODEL.remove();
        else MODEL.set(model);
        try {
            return action.get();
        } finally {
            if (before == null) MODEL.remove();
            else MODEL.set(before);
        }
    }

    static Optional<String> of(Authentication authentication) {
        if (!(authentication instanceof JwtAuthenticationToken token)) return Optional.empty();
        Jwt principal = token.getToken();
        if (!principal.hasClaim(DeliverySessionFilter.RUN_CLAIM)) return Optional.empty();
        String agent = principal.getClaimAsString(DeliverySessionFilter.AGENT_CLAIM);
        return Optional.of(agent == null || agent.isBlank() ? UNNAMED : agent.strip());
    }
}
