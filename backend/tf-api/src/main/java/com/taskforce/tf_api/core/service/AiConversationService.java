package com.taskforce.tf_api.core.service;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.dto.response.AssistantAnswer;
import com.taskforce.tf_api.core.dto.response.AssistantAnswer.AssistantRead;
import com.taskforce.tf_api.core.dto.response.AssistantAnswer.AssistantRead.ContextRead;
import com.taskforce.tf_api.core.dto.response.ConversationDtos.Compaction;
import com.taskforce.tf_api.core.dto.response.ConversationDtos.ConversationDetail;
import com.taskforce.tf_api.core.dto.response.ConversationDtos.ConversationSummary;
import com.taskforce.tf_api.core.dto.response.ConversationDtos.MessageDto;
import com.taskforce.tf_api.core.dto.response.ConversationDtos.MessageFile;
import com.taskforce.tf_api.core.model.AiConversation;
import com.taskforce.tf_api.core.model.AiMessage;
import com.taskforce.tf_api.core.model.TextOrigin;
import com.taskforce.tf_api.core.repository.AiConversationRepository;
import com.taskforce.tf_api.core.repository.AiMessageRepository;
import com.taskforce.tf_api.core.repository.ProjectRepository;
import com.taskforce.tf_api.core.service.agent.ActionClaimCheck;
import com.taskforce.tf_api.core.service.agent.CortexRecordService;
import com.taskforce.tf_api.core.service.agent.CortexRecordService.Act;
import com.taskforce.tf_api.core.service.agent.IssueMaterial;
import com.taskforce.tf_api.core.service.agent.TargetSystems;
import com.taskforce.tf_api.core.service.agent.ThreadActs;
import com.taskforce.tf_api.core.service.agent.TurnInput.LastCard;
import com.taskforce.tf_api.core.service.ai.AttachedFile;
import com.taskforce.tf_api.core.service.ai.ContextBudget;
import com.taskforce.tf_api.core.service.ai.ModelFailure;
import com.taskforce.tf_api.core.service.ai.ModelWindow;
import com.taskforce.tf_api.core.service.ai.TurnHistory;
import com.taskforce.tf_api.core.service.agent.TurnProgress;
import com.taskforce.tf_api.shared.exception.AiRateLimitedException;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;
import com.taskforce.tf_api.shared.util.LogSafe;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Conversations Cortex : persistance (multi-conversation + historique), mémoire (ce qui part avec la requête, choisi par
 * son budget en jetons) et jauge de contexte (empreinte tokens). Toutes les opérations sont bornées au
 * couple (workspace, user) du token — un utilisateur ne voit que ses conversations.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class AiConversationService {

    private static final String DEFAULT_TITLE = "New conversation";
    /** Ce que « /compact » laisse dans la conversation : une ligne, avec son résumé, qui ne part jamais au modèle. */
    static final String COMPACT_MODE = "compact";
    /** Le dernier échange reste toujours verbatim : une compaction ne condense pas ce qui vient d'être dit. */
    private static final int LAST_EXCHANGE = 2;
    /** Ce qu'un message apporte au prompt d'un résumé : au moins ce début, plus quand peu de messages partagent la place. */
    private static final String NOT_COMPACTED = "The model returned no summary, so nothing changed in this conversation. Try again.";
    private static final int MESSAGE_CHARS_MIN = 600;
    private static final int MESSAGE_CHARS_MAX = 4_000;

    /** Ce que le modèle a lu, gardé en JSON avec la réponse (V120), et relu tel quel. */
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final TypeReference<Map<String, Object>> READING = new TypeReference<>() {};
    private static final TypeReference<List<AttachedFile>> FILES = new TypeReference<>() {};

    /** Ce qu'un message garde en plus de ce que le modèle a lu : les fichiers joints à une demande, la carte d'une réponse. */
    private static final String ATTACHED_FILES = "attachedFiles";
    private static final String CARD = "card";
    /** Le dossier d'une réponse qui n'a pas gardé ce que le modèle a lu (une carte refaite sans lui, R135). */
    private static final String ANSWER_RECORD = "answerRecord";
    /** Les issues dont parlait une demande, jointes ou reprises de la conversation (R204) : elles restent son sujet. */
    private static final String SUBJECTS = "subjects";
    /** Le niveau de ce que la réponse avait lu (V142), que ce que Cortex écrit prend tant qu'elle repart au modèle. */
    private static final String ORIGIN = "origin";
    /** Les messages relus pour retrouver la dernière carte préparée. */
    private static final int CARD_LOOKBACK = 12;

    private static final String SUMMARY_SYSTEM =
        "You condense the history of a conversation between a user and the Cortex assistant. "
        + "Write a FACTUAL, compact summary (%d words max) that keeps the context, the facts and numbers "
        + "given, the names and codes as written, the decisions made, the preferences and the tasks in progress. "
        + "No greetings, no meta comments.";

    private final AiConversationRepository conversationRepository;
    private final AiMessageRepository messageRepository;
    private final LlmClient llm;
    private final AiMeter aiMeter; // gate quota + comptage de la conso tokens de la compression d'historique
    private final TransactionTemplate transactionTemplate;
    private final ProjectRepository projectRepository;
    /** Le dossier de chaque réponse : ce qu'elle a fait repart avec elle au modèle (R204). */
    private final CortexRecordService records;
    private final TargetSystems targets;

    // ── Lecture ───────────────────────────────────────────────────────────────

    @Transactional(readOnly = true)
    public List<ConversationSummary> list(Long workspaceId, Long userId) {
        return conversationRepository.findByWorkspaceIdAndUserIdOrderByUpdatedAtDesc(workspaceId, userId).stream()
            .map(this::summaryOf)
            .toList();
    }

    private ConversationSummary summaryOf(AiConversation c) {
        return new ConversationSummary(
            c.getId(), c.getTitle(),
            c.getUpdatedAt() != null ? c.getUpdatedAt().toString() : null,
            messageRepository.countByConversationId(c.getId()),
            messageRepository.sumTokens(c.getId()), c.getProjectId());
    }

    @Transactional(readOnly = true)
    public ConversationDetail detail(Long id, Long userId) {
        AiConversation conv = requireOwned(id, userId);
        List<MessageDto> messages = messageRepository.findByConversationIdOrderByCreatedAtAsc(id).stream()
            .map(m -> new MessageDto(m.getId(), m.getRole(), m.getContent(), m.getMode(), m.getTotalTokens(),
                m.getCreatedAt() != null ? m.getCreatedAt().toString() : null, m.getModel(), readOf(m),
                filesOf(m).stream().map(file -> new MessageFile(file.name())).toList()))
            .toList();
        return new ConversationDetail(conv.getId(), conv.getTitle(),
            messageRepository.sumTokens(id), messages, conv.getProjectId());
    }

    /** Ce que TaskForce a donné à lire au modèle pour ce message ; null sans lecture gardée, ou illisible. */
    private static AssistantRead readOf(AiMessage message) {
        if (message.getReading() == null) return null;
        Map<String, Object> reading = new HashMap<>(message.getReading());
        reading.remove(ATTACHED_FILES);
        reading.remove(CARD);
        reading.remove(ANSWER_RECORD);
        reading.remove(SUBJECTS);
        reading.remove(ORIGIN);
        if (reading.isEmpty()) return null;
        try {
            return JSON.convertValue(reading, AssistantRead.class);
        } catch (IllegalArgumentException unreadable) {
            return null;
        }
    }

    /** Les fichiers que la personne a joints à ce message (R134) ; aucun pour les autres, ou illisibles. */
    private static List<AttachedFile> filesOf(AiMessage message) {
        Object kept = message.getReading() == null ? null : message.getReading().get(ATTACHED_FILES);
        if (kept == null) return List.of();
        try {
            return JSON.convertValue(kept, FILES);
        } catch (IllegalArgumentException unreadable) {
            return List.of();
        }
    }

    /** La carte préparée que ce message montrait (R135) ; null sans carte, ou illisible. */
    private static LastCard cardOf(AiMessage message) {
        Object kept = message.getReading() == null ? null : message.getReading().get(CARD);
        if (kept == null) return null;
        try {
            LastCard card = JSON.convertValue(kept, LastCard.class);
            return card == null ? null : new LastCard(card.tool(), card.input(), originOf(message));
        } catch (IllegalArgumentException unreadable) {
            return null;
        }
    }

    /**
     * Le niveau de ce qu'un message donne à lire au modèle (V142) : une demande vient de la personne, ses fichiers joints
     * compris ; une réponse garde le sien, et une réponse qui ne le garde pas (d'avant V142) compte comme un contenu du
     * dehors.
     */
    static TextOrigin originOf(AiMessage message) {
        if ("user".equals(message.getRole())) return TextOrigin.PEOPLE;
        Object kept = message.getReading() == null ? null : message.getReading().get(ORIGIN);
        return TextOrigin.kept(kept instanceof String level ? level : null);
    }

    /**
     * La dernière carte préparée de cette conversation, parmi ses derniers messages, pour « tu t'es trompé de projet » (R135) :
     * l'étape 15 de la recette le disait deux messages après la carte.
     */
    @Transactional(readOnly = true)
    public Optional<LastCard> lastCard(Long conversationId) {
        return messageRepository.findByConversationIdOrderByCreatedAtDesc(conversationId, PageRequest.of(0, CARD_LOOKBACK)).stream()
            .map(AiConversationService::cardOf)
            .filter(Objects::nonNull)
            .findFirst();
    }

    /**
     * L'issue dont parlait en dernier une demande de cette conversation (R204) : la dernière jointe, nommée ou reprise, avec
     * ses ids (relecture R159) ; null sans elle. Une demande qui la désigne (« cette tâche », « dessus ») en parle encore.
     */
    @Transactional(readOnly = true)
    public AssistantAnswer.Subject lastSubject(Long conversationId) {
        return messageRepository.findByConversationIdOrderByCreatedAtDesc(conversationId, PageRequest.of(0, CARD_LOOKBACK)).stream()
            .filter(message -> "user".equals(message.getRole()))
            .map(AiConversationService::subjectsOf)
            .filter(keys -> !keys.isEmpty())
            .map(keys -> keys.get(keys.size() - 1))
            .findFirst()
            .orElse(null);
    }

    /** Les issues dont parlait cette demande (R204), avec leurs ids ; aucune pour une réponse, ou illisibles. */
    private static List<AssistantAnswer.Subject> subjectsOf(AiMessage message) {
        Object kept = message.getReading() == null ? null : message.getReading().get(SUBJECTS);
        if (!(kept instanceof List<?> issues)) return List.of();
        List<AssistantAnswer.Subject> subjects = new ArrayList<>();
        for (Object issue : issues) {
            if (issue instanceof String key) {
                subjects.add(new AssistantAnswer.Subject(key));
            } else if (issue instanceof Map<?, ?> fields && fields.get("key") instanceof String key) {
                subjects.add(new AssistantAnswer.Subject(key, idOf(fields.get("issueId")), idOf(fields.get("projectId"))));
            }
        }
        return subjects;
    }

    private static Long idOf(Object value) {
        return value instanceof Number number ? Long.valueOf(number.longValue()) : null;
    }

    /** Le projet où la conversation travaille maintenant ; null sans projet. */
    @Transactional(readOnly = true)
    public Long currentProject(Long conversationId) {
        return conversationRepository.findById(conversationId).map(AiConversation::getProjectId).orElse(null);
    }

    /**
     * La conversation telle qu'elle pèse, au format LLM [{role, content}] : le résumé glissant (message system) s'il y en a
     * un, puis tous les messages au-delà de son filigrane, en ordre chronologique. Ce n'est pas ce qui part au modèle
     * ({@link #fit}) : la taille que TaskForce compare à ce que chaque modèle a tenu dans la banque (R118).
     */
    @Transactional(readOnly = true)
    public List<Map<String, Object>> recentHistory(Long conversationId) {
        Kept kept = kept(conversationId);
        if (kept == null) {
            return List.of();
        }
        List<Map<String, Object>> out = new ArrayList<>();
        if (kept.summary() != null) {
            out.add(summaryMessage(kept.summary()));
        }
        kept.messages().forEach(message -> out.add(llmMessage(message, kept.acts())));
        return out;
    }

    /**
     * L'historique d'un tour, choisi par le budget de sa requête (TF-J1-13) : le résumé glissant et les messages les plus
     * récents qui tiennent, un petit modèle en garde peu, un grand beaucoup. Quand la requête passerait environ 80 % de la
     * fenêtre, les messages les plus anciens se condensent d'abord dans le résumé, un seul appel au modèle, celui de ce
     * tour ; les derniers échanges restent verbatim. Best-effort : un résumé raté ne casse jamais le tour, l'historique est
     * alors coupé pour tenir. Un modèle plus petit que le précédent condense ou coupe pour lui, un plus grand prend ce
     * qu'il y a.
     *
     * <p>Sans transaction autour de l'appel au modèle (PC-022) : une lecture courte, l'appel, une écriture courte. Il
     * s'appelle pendant le tour, sous sa capture d'usage : le résumé compte dans ses jetons, et le quota a été vérifié pour
     * lui.</p>
     */
    public TurnHistory.Fitted fit(Long conversationId, ContextBudget budget, String tier) {
        Kept kept = transactionTemplate.execute(status -> kept(conversationId));
        if (kept == null) {
            return TurnHistory.Fitted.NONE;
        }
        Condensation pending = llm.isConfigured() ? due(kept, budget) : null;
        if (pending != null) TurnProgress.say(TurnProgress.CONDENSING);
        String summary = pending == null ? null : summarized(pending, tier);
        if (summary == null) {
            return chosen(kept, budget, 0);
        }
        TextOrigin condensed = condensedOrigin(kept, pending.count());
        save(conversationId, summary, pending.uptoId(), condensed);
        return chosen(new Kept(kept.workspaceId(), summary, kept.messages().subList(pending.count(), kept.messages().size()),
            kept.acts(), condensed), budget, pending.count());
    }

    /**
     * « /compact », à la demande (TF-J1-13) : condense tout sauf le dernier échange, même sous le seuil, et le dit dans la
     * conversation par une ligne qui ne part jamais au modèle, et qui garde le résumé (TF-J1-15 : « la ca supp tout le
     * context ??? » : le fil reste entier, et la ligne montre ce que le modèle garde). Métré comme tout appel hors chat :
     * au-dessus du quota, le refus remonte ; un résumé raté dit pourquoi, et que rien n'a changé.
     *
     * @return ce qui a été condensé, le résumé et ce qu'il reste à envoyer au modèle
     */
    public Compaction compact(Long conversationId, Long userId) {
        if (!llm.isConfigured()) {
            throw new BusinessException("AI is not available on this instance.");
        }
        ModelWindow window = llm.contextWindow("fast");
        Kept kept = transactionTemplate.execute(status -> {
            requireOwned(conversationId, userId);
            return kept(conversationId);
        });
        ContextBudget budget = new ContextBudget(window == null ? ModelWindow.UNBOUNDED : window, 0, 0, 0, 0);
        Condensation pending = kept == null ? null
            : condensation(kept, budget, Math.max(0, kept.messages().size() - LAST_EXCHANGE));
        if (pending == null || pending.count() == 0) {
            return Compaction.NOTHING;
        }
        String summary;
        try {
            summary = aiMeter.metered(kept.workspaceId(),
                () -> llm.chatCompletion(summarySystem(pending.words()), pending.prompt(), false, "fast"));
        } catch (IllegalStateException | AiRateLimitedException refused) {
            throw refused; // le quota ou le frein de débit : leur réponse HTTP dit l'attente
        } catch (Exception failed) {
            log.warn("Compaction de la conversation {} impossible : {}", conversationId, LogSafe.of(failed.getMessage()));
            throw new BusinessException("Nothing changed in this conversation. " + ModelFailure.of(failed).said());
        }
        if (summary == null || summary.isBlank()) {
            throw new BusinessException(NOT_COMPACTED);
        }
        String written = summary.strip();
        save(conversationId, written, pending.uptoId(), condensedOrigin(kept, pending.count()));
        appendMessage(conversationId, "assistant", written, COMPACT_MODE, 0, null,
            new AssistantRead(List.of(), List.of(), List.of(), 0, new ContextRead(pending.count(), 0, 0)));
        // Ce qui partira maintenant : le résumé, et les messages que la compaction n'a pas pris.
        int[] sizes = sizes(kept.messages(), kept.acts());
        int left = 0;
        for (int i = pending.count(); i < sizes.length; i++) {
            left += sizes[i];
        }
        return new Compaction(pending.count(), written, tokensOf(summaryMessage(written)) + left, 0,
            window == null ? null : Integer.valueOf(window.tokens()), window != null && window.estimated());
    }

    /**
     * Ce qu'il y a à envoyer : le résumé courant, les messages au-delà de son filigrane, et ce que chaque réponse a fait,
     * par message, tel que son dossier le garde (R204).
     */
    private record Kept(Long workspaceId, String summary, List<AiMessage> messages, Map<Long, List<Act>> acts,
                        TextOrigin summaryOrigin) {}

    /**
     * Le niveau d'un résumé qui condense le résumé d'avant et les {@code count} premiers messages gardés (V142) : le pire de
     * ce qu'il résume.
     */
    private static TextOrigin condensedOrigin(Kept kept, int count) {
        TextOrigin level = kept.summaryOrigin();
        for (AiMessage message : kept.messages().subList(0, count)) level = level.worst(originOf(message));
        return level;
    }

    /** Une compaction à faire : son prompt, sa longueur, ce qu'elle condense et le dernier message couvert (null : aucun). */
    private record Condensation(String prompt, int words, int count, Long uptoId) {}

    private Kept kept(Long conversationId) {
        AiConversation conv = conversationRepository.findById(conversationId).orElse(null);
        if (conv == null) {
            return null;
        }
        long upto = conv.getSummaryUptoId() != null ? conv.getSummaryUptoId() : 0L;
        List<AiMessage> messages = messageRepository.findByConversationIdAndIdGreaterThanOrderByIdAsc(conversationId, upto)
            .stream().filter(AiConversationService::reachedTheModel).toList();
        String summary = conv.getSummary();
        boolean summarized = summary != null && !summary.isBlank();
        // Un résumé d'avant V142 ne dit pas d'où vient ce qu'il condense : un contenu du dehors.
        TextOrigin origin = !summarized ? TextOrigin.PEOPLE
            : conv.getSummaryOrigin() == null ? TextOrigin.TEXT : conv.getSummaryOrigin();
        return new Kept(conv.getWorkspaceId(), summarized ? summary : null, messages, actsOf(messages), origin);
    }

    /**
     * Ce que chaque réponse de ces messages a fait, lu dans son dossier en un seul appel (R204) : ses gestes, l'accord ou
     * les réponses donnés sur ses cartes après elle compris. Une panne du dossier ne casse jamais le tour : l'historique
     * part alors sans les gestes, comme avant.
     */
    private Map<Long, List<Act>> actsOf(List<AiMessage> messages) {
        Map<Long, UUID> byMessage = new HashMap<>();
        for (AiMessage message : messages) {
            UUID record = recordOf(message);
            if (record != null && message.getId() != null) byMessage.put(message.getId(), record);
        }
        if (byMessage.isEmpty()) return Map.of();
        try {
            Map<UUID, List<Act>> acts = records.acts(byMessage.values());
            Map<Long, List<Act>> out = new HashMap<>();
            byMessage.forEach((id, record) -> {
                List<Act> done = acts.get(record);
                if (done != null && !done.isEmpty()) out.put(id, done);
            });
            return out;
        } catch (RuntimeException e) {
            log.warn("Gestes de la conversation non relus au dossier : {}", LogSafe.of(e.getMessage()));
            return Map.of();
        }
    }

    /** Le dossier d'une réponse : celui que garde ce que le modèle a lu, ou celui gardé à part ; null sans dossier. */
    private static UUID recordOf(AiMessage message) {
        if (!"assistant".equals(message.getRole()) || message.getReading() == null) return null;
        Object kept = message.getReading().get("record");
        if (kept == null) kept = message.getReading().get(ANSWER_RECORD);
        if (kept == null) return null;
        try {
            return UUID.fromString(kept.toString());
        } catch (IllegalArgumentException unreadable) {
            return null;
        }
    }

    /**
     * Ce qui a été fait dans cette conversation et reste fait (R204) : les gestes réussis de toutes ses réponses, condensées
     * ou non, accords et réponses donnés sur les cartes compris, sauf ce que la personne a défait. Une phrase de Cortex qui
     * le nie se corrige.
     */
    @Transactional(readOnly = true)
    public List<ActionClaimCheck.Done> threadDone(Long conversationId) {
        if (conversationId == null) return List.of();
        List<AiMessage> messages = messageRepository.findByConversationIdOrderByCreatedAtAsc(conversationId);
        Map<Long, List<Act>> acts = actsOf(messages);
        // La réponse précédente : ses gestes comptent pour une phrase qui ne les désigne pas (relecture R159 de la PR #548).
        // La dernière qui a atteint le modèle : ni la ligne de « /compact », ni l'avis d'une demande qui n'a pas tenu sa
        // fenêtre (second tour).
        Long previous = null;
        for (AiMessage message : messages) {
            if ("assistant".equals(message.getRole()) && reachedTheModel(message)) previous = message.getId();
        }
        List<ActionClaimCheck.Done> done = new ArrayList<>();
        for (AiMessage message : messages) {
            List<Act> of = acts.get(message.getId());
            if (of != null) done.addAll(ThreadActs.done(of, targets::of, Objects.equals(message.getId(), previous)));
        }
        return done;
    }

    /** La ligne de « /compact » et une demande qui n'a pas tenu la fenêtre restent dans le fil : le modèle ne les lit jamais. */
    private static boolean reachedTheModel(AiMessage message) {
        return !COMPACT_MODE.equals(message.getMode()) && !AssistantAnswer.NOT_SENT.equals(message.getMode());
    }

    private static Map<String, Object> summaryMessage(String summary) {
        return Map.of("role", "system", "content", "Summary of the earlier exchanges of this conversation: " + summary);
    }

    /**
     * Un message tel qu'il part au modèle : les fichiers joints à une demande restent avec elle (R134) ; une réponse emporte
     * ce que son dossier dit qu'elle a fait, et où (R204).
     */
    private Map<String, Object> llmMessage(AiMessage message, Map<Long, List<Act>> acts) {
        String files = AttachedFile.block(filesOf(message));
        String content = files.isEmpty() ? message.getContent() : message.getContent() + "\n\n" + files;
        List<Act> done = message.getId() == null ? null : acts.get(message.getId());
        if (done != null) content = ThreadActs.withActs(content, done, targets::of);
        // Une demande garde l'issue qu'elle désignait : « cette tâche », au tour suivant, se lit encore (R204).
        if ("user".equals(message.getRole())) {
            content = IssueMaterial.withSubjects(content, subjectsOf(message).stream().map(AssistantAnswer.Subject::key).toList());
        }
        return Map.of("role", message.getRole(), "content", content == null ? "" : content);
    }

    private static int tokensOf(Map<String, Object> message) {
        return ContextBudget.tokensOf(JSON, message);
    }

    private int[] sizes(List<AiMessage> messages, Map<Long, List<Act>> acts) {
        return messages.stream().mapToInt(message -> tokensOf(llmMessage(message, acts))).toArray();
    }

    private static int sum(int[] sizes, int count) {
        int total = 0;
        for (int i = 0; i < count; i++) {
            total += sizes[i];
        }
        return total;
    }

    /**
     * La compaction que ce budget demande, ou {@code null} : pas de seuil passé, rien à condenser, ou trop peu pour valoir
     * un appel au modèle alors que l'historique tient encore. Un résumé devenu trop long pour ce modèle se raccourcit aussi.
     */
    private Condensation due(Kept kept, ContextBudget budget) {
        if (budget.historyRoom() == 0) {
            return null; // ce que la personne a joint prend toute la place : un résumé ne partirait pas davantage
        }
        int summary = kept.summary() == null ? 0 : tokensOf(summaryMessage(kept.summary()));
        int[] sizes = sizes(kept.messages(), kept.acts());
        int total = summary + sum(sizes, sizes.length);
        boolean summaryTooLong = summary > budget.summaryTokens() * 2 && summary > budget.historyRoom();
        if (!budget.compactionDue(total) && !summaryTooLong) {
            return null;
        }
        int after = Math.min(summary, budget.summaryTokens());
        int verbatim = Math.max(ContextBudget.keepNewest(sizes, budget.verbatimRoom(after)),
            Math.min(LAST_EXCHANGE, ContextBudget.keepNewest(sizes, budget.historyRoom() - after)));
        int count = sizes.length - verbatim;
        boolean doesNotFit = total > budget.historyRoom();
        if (count == 0 && !summaryTooLong) {
            return null;
        }
        if (!doesNotFit && !summaryTooLong && !budget.worthCondensing(sum(sizes, count))) {
            return null;
        }
        return condensation(kept, budget, count);
    }

    /**
     * La compaction des {@code count} messages les plus anciens : son prompt tient la fenêtre du modèle, et s'il faut, le
     * résumé n'en couvre que les premiers ({@code count} le dit) ; les autres attendent, verbatim ou coupés pour ce tour.
     */
    private Condensation condensation(Kept kept, ContextBudget budget, int count) {
        int words = budget.summaryWords();
        String ask = "\nUpdated summary (" + words + " words max):";
        int room = budget.capacity() - ContextBudget.tokensOf(JSON, summarySystem(words)) - ContextBudget.tokensOf(JSON, ask);
        StringBuilder prompt = new StringBuilder();
        if (kept.summary() != null) {
            prompt.append("Current summary to update:\n")
                .append(clipped(kept.summary(), Math.max(0, room / 2) * ContextBudget.CHARS_PER_TOKEN)).append("\n\n");
        }
        prompt.append("New exchanges to merge:\n");
        int used = ContextBudget.tokensOf(JSON, prompt.toString());
        int perMessage = Math.max(MESSAGE_CHARS_MIN, Math.min(MESSAGE_CHARS_MAX,
            Math.max(0, room - used) * ContextBudget.CHARS_PER_TOKEN / Math.max(1, count)));
        int taken = 0;
        Long uptoId = null;
        for (AiMessage message : kept.messages().subList(0, count)) {
            String line = summaryLine(message, perMessage, kept.acts());
            used += ContextBudget.tokensOf(JSON, line);
            if (used > room) {
                break;
            }
            prompt.append(line);
            taken++;
            uptoId = message.getId();
        }
        if (taken == 0 && kept.summary() == null) {
            return null;
        }
        return new Condensation(prompt.append(ask).toString(), words, taken, uptoId);
    }

    private static String summarySystem(int words) {
        return String.format(Locale.ROOT, SUMMARY_SYSTEM, words);
    }

    /**
     * Une ligne du prompt de résumé : qui parle, le début de ce qu'il a dit, et pour une réponse ce que son dossier dit
     * qu'elle a fait (R204) : un résumé ne fait pas oublier au modèle un projet créé.
     */
    private String summaryLine(AiMessage message, int chars, Map<Long, List<Act>> acts) {
        String who = "assistant".equals(message.getRole()) ? "Cortex" : "User";
        String content = message.getContent() != null ? message.getContent() : "";
        List<Act> done = message.getId() == null ? null : acts.get(message.getId());
        String block = done == null ? "" : ThreadActs.block(done, targets::of);
        return "- " + who + ": " + clipped(content, chars).replace("\n", " ")
            + (block.isEmpty() ? "" : " " + block.replace("\n", " ")) + "\n";
    }

    private static String clipped(String text, int chars) {
        return text.length() > chars ? text.substring(0, chars) + "…" : text;
    }

    /** Le résumé d'un tour : pour un palier qui raisonne, sans raisonner ; {@code null} s'il est raté (best-effort). */
    private String summarized(Condensation pending, String tier) {
        try {
            String written = llm.chatCompletion(summarySystem(pending.words()), pending.prompt(), false,
                "fast".equals(tier) ? "fast" : "standard");
            return written == null || written.isBlank() ? null : written.strip();
        } catch (RuntimeException failed) {
            log.warn("Résumé de la conversation raté, l'historique sera coupé pour tenir : {}", LogSafe.of(failed.getMessage()));
            return null;
        }
    }

    private void save(Long conversationId, String summary, Long uptoId, TextOrigin origin) {
        transactionTemplate.executeWithoutResult(status ->
            conversationRepository.findById(conversationId).ifPresent(conv -> {
                conv.setSummary(summary);
                conv.setSummaryOrigin(origin);
                if (uptoId != null) {
                    conv.setSummaryUptoId(uptoId);
                }
                conversationRepository.save(conv);
            }));
    }

    /**
     * Ce qui part : le résumé puis les messages les plus récents qui tiennent, et ce qui n'a pas pu partir. Un résumé trop
     * long pour ce modèle (un plus grand l'a écrit, et le raccourcir a raté) part amputé de sa fin.
     */
    private TurnHistory.Fitted chosen(Kept kept, ContextBudget budget, int summarized) {
        List<Map<String, Object>> out = new ArrayList<>();
        int room = budget.historyRoom();
        int leftOut = 0;
        // Le pire niveau de ce qui part (V142) : le résumé quand il part, puis chaque message gardé.
        TextOrigin origin = TextOrigin.PEOPLE;
        if (kept.summary() != null) {
            Map<String, Object> summary = summaryMessage(kept.summary());
            int size = tokensOf(summary);
            if (size > room) {
                summary = summaryMessage(clipped(kept.summary(), room * ContextBudget.CHARS_PER_TOKEN / 2));
                size = tokensOf(summary);
                leftOut++;
            }
            if (size <= room) {
                out.add(summary);
                room -= size;
                origin = kept.summaryOrigin();
            }
        }
        int[] sizes = sizes(kept.messages(), kept.acts());
        int keep = ContextBudget.keepNewest(sizes, room);
        for (AiMessage message : kept.messages().subList(sizes.length - keep, sizes.length)) {
            out.add(llmMessage(message, kept.acts()));
            origin = origin.worst(originOf(message));
        }
        return new TurnHistory.Fitted(out, summarized, leftOut + sizes.length - keep, origin);
    }

    // ── Écriture ────────────────────────────────────────────────────────────────

    /** {@code projectId} : le projet de la conversation (R135), gardé seulement s'il est de cet espace ; null sinon. */
    @Transactional
    public AiConversation create(Long workspaceId, Long userId, String title, Long projectId) {
        AiConversation conv = new AiConversation();
        conv.setWorkspaceId(workspaceId);
        conv.setUserId(userId);
        conv.setTitle(title != null && !title.isBlank() ? trim(title) : DEFAULT_TITLE);
        if (projectId != null && projectRepository.findByIdAndWorkspaceId(projectId, workspaceId).isPresent()) {
            conv.setProjectId(projectId);
        }
        return conversationRepository.save(conv);
    }

    /**
     * Résout une conversation existante (bornée à l'utilisateur) ou en crée une nouvelle, au projet que la rangée sous le
     * compositeur montre quand elle commence (R121, R135) ; une conversation existante garde le sien.
     */
    @Transactional
    public AiConversation getOrCreate(Long workspaceId, Long userId, Long conversationId, Long projectId) {
        if (conversationId != null && conversationId > 0) {
            return requireOwned(conversationId, userId);
        }
        return create(workspaceId, userId, DEFAULT_TITLE, projectId);
    }

    /**
     * Le projet où travaille la conversation (R135) : celui que la personne choisit dans la rangée sous le compositeur, ou
     * sur une carte ; null pour aucun. Un projet d'un autre espace ne se pose pas.
     */
    @Transactional
    public ConversationSummary setProject(Long id, Long userId, Long workspaceId, Long projectId) {
        AiConversation conv = requireOwned(id, userId);
        if (projectId != null && projectRepository.findByIdAndWorkspaceId(projectId, workspaceId).isEmpty()) {
            throw new ResourceNotFoundException("Project not found");
        }
        conv.setProjectId(projectId);
        return summaryOf(conversationRepository.save(conv));
    }

    /** Supprime la conversation, ses messages et le dossier de chacune de ses réponses. */
    @Transactional
    public void delete(Long id, Long userId) {
        AiConversation conv = requireOwned(id, userId);
        records.delete(messageRepository.findByConversationIdOrderByCreatedAtAsc(id).stream()
            .map(AiConversationService::recordOf).filter(Objects::nonNull).toList());
        conversationRepository.delete(conv); // cascade DB → messages
    }

    /** La demande de la personne, avec les fichiers qu'elle a joints (R134) : ils restent avec le message. */
    @Transactional
    public void appendAsked(Long conversationId, String content, List<AttachedFile> files) {
        appendAsked(conversationId, content, files, List.of());
    }

    /**
     * La même demande, avec les issues dont elle parlait, jointes ou reprises de la conversation (R204) : elles repartent
     * avec elle au modèle, et restent le sujet de la conversation.
     */
    @Transactional
    public void appendAsked(Long conversationId, String content, List<AttachedFile> files,
                            List<AssistantAnswer.Subject> subjects) {
        Map<String, Object> reading = attached(files);
        if (subjects != null && !subjects.isEmpty()) {
            reading = reading == null ? new HashMap<>() : reading;
            List<Map<String, Object>> kept = new ArrayList<>();
            for (AssistantAnswer.Subject subject : subjects) {
                Map<String, Object> fields = new LinkedHashMap<>();
                fields.put("key", subject.key());
                if (subject.issueId() != null) fields.put("issueId", subject.issueId());
                if (subject.projectId() != null) fields.put("projectId", subject.projectId());
                kept.add(fields);
            }
            reading.put(SUBJECTS, kept);
        }
        append(conversationId, "user", content, null, 0, null, reading);
    }

    /** Une demande qui n'a pas tenu la fenêtre du modèle : elle reste dans le fil, et il ne la relit jamais. */
    @Transactional
    public void appendNotSent(Long conversationId, String content, List<AttachedFile> files) {
        append(conversationId, "user", content, AssistantAnswer.NOT_SENT, 0, null, attached(files));
    }

    private static Map<String, Object> attached(List<AttachedFile> files) {
        return files == null || files.isEmpty() ? null : new HashMap<>(Map.of(ATTACHED_FILES, files));
    }

    /**
     * La réponse, avec ce que TaskForce a donné à lire au modèle, et la carte qu'elle prépare (R135) : « tu t'es trompé de
     * projet » la reprend telle quelle.
     */
    @Transactional
    public void appendAnswer(Long conversationId, String content, String mode, long tokens, String model, AssistantRead read,
                             LastCard card) {
        appendAnswer(conversationId, content, mode, tokens, model, read, card, null);
    }

    /**
     * La même réponse, avec son dossier quand ce que le modèle a lu ne le garde pas (une carte refaite sans le modèle,
     * R135) : ce qu'elle a fait repart avec elle au modèle aux tours suivants (R204).
     */
    @Transactional
    public void appendAnswer(Long conversationId, String content, String mode, long tokens, String model, AssistantRead read,
                             LastCard card, String record) {
        appendAnswer(conversationId, content, mode, tokens, model, read, card, record, null);
    }

    /**
     * La même réponse, avec le niveau de ce qu'elle avait lu (V142), que le serveur seul pose : ce que Cortex écrit le prend
     * tant qu'elle repart au modèle. Sans lui, elle compte comme un contenu du dehors.
     */
    @Transactional
    public void appendAnswer(Long conversationId, String content, String mode, long tokens, String model, AssistantRead read,
                             LastCard card, String record, TextOrigin origin) {
        Map<String, Object> reading = read == null ? new HashMap<>() : JSON.convertValue(read, READING);
        if (card != null) reading.put(CARD, Map.of("tool", card.tool(), "input", card.input() == null ? "{}" : card.input()));
        if (record != null && reading.get("record") == null) reading.put(ANSWER_RECORD, record);
        if (origin != null) reading.put(ORIGIN, origin.name());
        append(conversationId, "assistant", content, mode, tokens, model, reading.isEmpty() ? null : reading);
    }

    @Transactional
    public void appendMessage(Long conversationId, String role, String content, String mode, long tokens) {
        appendMessage(conversationId, role, content, mode, tokens, null);
    }

    /** Un message, avec le modèle qui a écrit la réponse (null pour une demande ou un repli). */
    @Transactional
    public void appendMessage(Long conversationId, String role, String content, String mode, long tokens, String model) {
        appendMessage(conversationId, role, content, mode, tokens, model, null);
    }

    /**
     * Un message, avec le modèle qui a écrit la réponse et ce que TaskForce lui a donné à lire (la ligne grise, R123) ;
     * null pour une demande ou un repli.
     */
    @Transactional
    public void appendMessage(Long conversationId, String role, String content, String mode, long tokens, String model,
                              AssistantRead read) {
        append(conversationId, role, content, mode, tokens, model, read == null ? null : JSON.convertValue(read, READING));
    }

    private void append(Long conversationId, String role, String content, String mode, long tokens, String model,
                        Map<String, Object> reading) {
        AiMessage m = new AiMessage();
        m.setReading(reading);
        m.setConversationId(conversationId);
        m.setRole(role);
        m.setContent(content);
        m.setMode(mode);
        m.setTotalTokens(tokens);
        m.setModel(model == null || model.isBlank() ? null : model.length() > 128 ? model.substring(0, 128) : model);
        messageRepository.save(m);
        // Remonte la conversation en tête de liste.
        conversationRepository.findById(conversationId).ifPresent(c -> {
            c.setUpdatedAt(LocalDateTime.now());
            conversationRepository.save(c);
        });
    }

    /** Titre auto depuis le 1er message utilisateur (si la conversation a encore le titre par défaut). Renvoie le titre final. */
    @Transactional
    public String autoTitle(Long conversationId, String firstUserMessage) {
        AiConversation c = conversationRepository.findById(conversationId).orElse(null);
        if (c == null) return null;
        if (DEFAULT_TITLE.equals(c.getTitle()) && firstUserMessage != null && !firstUserMessage.isBlank()) {
            c.setTitle(trim(firstUserMessage));
            conversationRepository.save(c);
        }
        return c.getTitle();
    }

    private AiConversation requireOwned(Long id, Long userId) {
        return conversationRepository.findByIdAndUserId(id, userId)
            .orElseThrow(() -> new ResourceNotFoundException("Conversation not found"));
    }

    private static String trim(String s) {
        String t = s.strip().replaceAll("\\s+", " ");
        return t.length() > 80 ? t.substring(0, 80) + "…" : t;
    }
}
