package com.taskforce.tf_api.core.service.delivery;

import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.dto.request.MissionNoteRequest;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ForbiddenException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import lombok.RequiredArgsConstructor;

/**
 * Ce que les personnes notent sur le dossier d'une mission (contracts/README.md, « Notes and pins ») : une note ou une épingle
 * sur un événement ou sur un sous-agent, et son retrait. Chacun s'ajoute à la suite de la chaîne, comme tout geste d'après la
 * fin, et le dossier se scelle de nouveau : rien d'écrit avant ne change. Qui lit le dossier peut noter ; seul l'auteur ou un
 * responsable de l'espace retire.
 */
@Service
@RequiredArgsConstructor
public class MissionNotes {

    /** Une note d'une personne : un texte sur un événement ou un sous-agent. */
    public static final String REMARK = "remark";
    /** Une épingle d'une personne, sans texte. */
    public static final String PIN = "pin";
    /** Le retrait d'une note ou d'une épingle, que {@code of} désigne par son rang. */
    public static final String WITHDRAWN = "withdrawn";
    /**
     * Les notes et épingles qu'un dossier garde, retirées comprises. Avec leurs retraits, elles prennent au plus 400 des 1 000
     * places réservées ({@link MissionEvidenceService#RESERVE}) : la fin de la mission et le témoin gardent la leur.
     */
    static final int MAX = 200;
    /** Celles d'une même personne, retirées comprises : personne ne remplit seul le dossier des autres. */
    static final int MAX_EACH = 50;

    static final String FULL = "This record already holds " + MAX + " notes and pins, the most it keeps.";
    static final String YOURS_FULL = "You already added " + MAX_EACH + " notes and pins to this record, the most one person can add.";

    private final MissionDossierAccess access;
    private final MissionEvidenceService evidence;
    private final UserRepository users;

    /** Pose une note ou une épingle ; rend son rang. Une épingle déjà là, sur la même chose, n'est pas posée deux fois. */
    @Transactional
    public int add(String slug, Long runId, Long userId, MissionNoteRequest request) {
        access.readable(slug, runId, userId);
        boolean pin = PIN.equals(request.kind());
        String text = request.text() == null || request.text().isBlank() ? null : request.text().strip();
        if (pin && text != null) throw new BusinessException("A pin has no text: add a note instead.");
        if (!pin && text == null) throw new BusinessException("Write something in the note.");
        if ((request.event() == null) == (request.agent() == null)) {
            throw new BusinessException("Choose one event or one sub-agent to note.");
        }
        List<ObjectNode> events = evidence.lockedEvents(runId);
        Map<String, Object> on = target(events, request);
        if (pin) {
            Optional<Integer> there = pinned(events, on);
            if (there.isPresent()) return there.get();
        }
        if (events.stream().filter(MissionNotes::noted).count() >= MAX) throw new BusinessException(FULL);
        User person = person(userId);
        String author = evidence.personIn(runId, person);
        if (events.stream().filter(e -> noted(e) && author.equals(e.path("actor").path("id").asText())).count() >= MAX_EACH) {
            throw new BusinessException(YOURS_FULL);
        }
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("kind", request.kind());
        data.put("on", on);
        return evidence.note(runId, person, data, text).orElseThrow(() -> new BusinessException(FULL));
    }

    /** Retire une note ou une épingle : le dossier dit qui et quand, et garde ce qu'elle disait. Rend le rang du retrait. */
    @Transactional
    public int withdraw(String slug, Long runId, int seq, Long userId) {
        boolean manager = access.manages(access.readable(slug, runId, userId), userId);
        List<ObjectNode> events = evidence.lockedEvents(runId);
        ObjectNode note = events.stream().filter(e -> e.path("seq").asInt() == seq && noted(e)).findFirst()
            .orElseThrow(() -> new ResourceNotFoundException("This record has no such note or pin."));
        User person = person(userId);
        if (!manager && !note.path("actor").path("id").asText().equals(evidence.personIn(runId, person))) {
            throw new ForbiddenException("Only the person who wrote this, or an owner or admin of the workspace, can withdraw it.");
        }
        if (withdrawn(events).contains(seq)) throw new BusinessException("This was already withdrawn.");
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("kind", WITHDRAWN);
        data.put("of", seq);
        return evidence.note(runId, person, data, null).orElseThrow(() -> new BusinessException(FULL));
    }

    /** Ce que la note vise, qui doit être dans le dossier : un événement, ou un sous-agent lancé. */
    private static Map<String, Object> target(List<ObjectNode> events, MissionNoteRequest request) {
        // Un dossier ouvert après la mission, à la seule décision, ne garde aucun travail à noter.
        if (events.stream().noneMatch(e -> "mission.started".equals(e.path("type").asText()))) {
            throw new BusinessException("This record holds no work to note: it was opened after the mission.");
        }
        if (request.event() != null) {
            if (request.event() > events.size()) throw new ResourceNotFoundException("This record has no such event.");
            return Map.of("event", request.event());
        }
        boolean launched = events.stream().anyMatch(e -> "agent.started".equals(e.path("type").asText())
            && e.path("data").path("agent").asInt() == request.agent());
        if (!launched) throw new ResourceNotFoundException("This record has no such sub-agent.");
        return Map.of("agent", request.agent());
    }

    /** L'épingle encore en place sur cette cible, s'il y en a une. */
    private static Optional<Integer> pinned(List<ObjectNode> events, Map<String, Object> on) {
        Set<Integer> gone = withdrawn(events);
        String field = on.keySet().iterator().next();
        return events.stream().filter(e -> noted(e) && PIN.equals(kind(e)) && !gone.contains(e.path("seq").asInt()))
            .filter(e -> e.path("data").path("on").path(field).asInt() == (Integer) on.get(field))
            .map(e -> e.path("seq").asInt()).findFirst();
    }

    private static Set<Integer> withdrawn(List<ObjectNode> events) {
        Set<Integer> gone = new HashSet<>();
        events.stream().filter(e -> byPerson(e) && WITHDRAWN.equals(kind(e))).forEach(e -> gone.add(e.path("data").path("of").asInt()));
        return gone;
    }

    /** Une note ou une épingle d'une personne. */
    private static boolean noted(JsonNode event) {
        return byPerson(event) && (REMARK.equals(kind(event)) || PIN.equals(kind(event)));
    }

    private static boolean byPerson(JsonNode event) {
        return "note".equals(event.path("type").asText()) && "person".equals(event.path("actor").path("kind").asText());
    }

    private static String kind(JsonNode event) {
        return event.path("data").path("kind").asText();
    }

    private User person(Long userId) {
        return users.findById(userId).orElseThrow(() -> new ResourceNotFoundException("User not found"));
    }
}
