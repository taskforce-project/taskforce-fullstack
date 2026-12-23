package com.taskforce.tf_api.core.service.rules;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.dto.request.WorkspaceSourceRequest;
import com.taskforce.tf_api.core.dto.response.WorkspaceSourcesResponse;
import com.taskforce.tf_api.core.enums.WorkspaceRole;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.model.WorkspaceSource;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceSourceRepository;
import com.taskforce.tf_api.core.service.AuditService;
import com.taskforce.tf_api.core.service.brain.BrainAccessGuard;
import com.taskforce.tf_api.core.service.delivery.MissionSources;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Les sources de l'espace (ADR-032) : les adresses du web que l'espace donne à ses agents. Une page dont l'adresse en est
 * une, ou qui est sous une adresse finie par « / », de même origine, est « fournie » : l'agent la lit sans demander, même
 * après une lecture du web sur une mission qui touche les données de l'entreprise. Chaque mission en emporte la liste.
 *
 * <p>Tout membre les lit ; les propriétaires et administrateurs, qui changent les règles, les tiennent. Un changement est un
 * geste de la personne, jugé par le moteur comme un changement de règles, puis gardé au journal d'audit. Une adresse qui
 * n'est pas du web public (locale, privée, sans {@code http(s)}) n'y entre pas : le socle la demanderait de toute façon.</p>
 *
 * <p>La limite, écrite dans l'ADR : une source est un site que l'on croit. Un site qui republie ce qu'il reçoit (un
 * pastebin, une page qu'on peut écrire) en ferait une sortie : il n'a pas sa place dans les sources.</p>
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class WorkspaceSourceService {

    public static final String AUDIT_ACTION = "SOURCES_CHANGED";

    private final BrainAccessGuard access;
    private final WorkspaceSourceRepository repository;
    private final WorkspaceMemberRepository members;
    private final UserRepository users;
    private final RulesService rules;
    private final AuditService audit;

    /** Les sources de l'espace, et si l'appelant peut les changer. */
    @Transactional(readOnly = true)
    public WorkspaceSourcesResponse list(String slug, Long userId) {
        Workspace ws = access.resolveAndAuthorize(slug, userId);
        return response(ws, canEdit(ws, userId));
    }

    /**
     * Ajoute une source : une adresse du web public, gardée sous sa forme usuelle ({@link MissionSources#normalized}), une
     * fois par espace. {@code https://x.com} et {@code https://x.com/} sont une seule adresse (R159 de #570, F7).
     */
    @Transactional
    public WorkspaceSourcesResponse add(String slug, Long userId, WorkspaceSourceRequest request) {
        Workspace ws = access.resolveAndAuthorizeOwner(slug, userId);
        String given = request.url() == null ? "" : request.url().strip();
        String refusal = MissionSources.refusal(given);
        if (refusal != null) {
            // Un nom que TaskForce ne lit pas comme un navigateur : le code le dit, et l'app donne sous le refus l'adresse en ASCII
            // telle que le navigateur la lit (R161 de #595, M2).
            throw MissionSources.readOtherwise(given) ? new BusinessException(MissionSources.READ_OTHERWISE, refusal)
                : new BusinessException(refusal);
        }
        String url = MissionSources.normalized(given);
        if (url == null) {
            throw new BusinessException("Write the address without . or .. in its path.");
        }
        String note = request.note() == null || request.note().isBlank() ? null : request.note().strip();
        if (note != null && note.length() > 300) {
            throw new BusinessException("A note is 300 characters at most.");
        }
        String address = MissionSources.sameAddress(url);
        if (repository.findByWorkspaceIdOrderByAddedAtAscIdAsc(ws.getId()).stream()
            .anyMatch(s -> address.equals(MissionSources.sameAddress(s.getUrl())))) {
            throw new BusinessException("This address is already one of your sources. To change what it covers, remove it first.");
        }
        if (repository.countByWorkspaceId(ws.getId()) >= MissionSources.MAX_WORKSPACE) {
            throw new BusinessException("Your workspace has " + MissionSources.MAX_WORKSPACE
                + " sources, the most it can have: remove one first.");
        }
        rules.judgeChange(ws, userId);
        User author = users.findById(userId).orElseThrow(() -> new ResourceNotFoundException("User not found"));
        WorkspaceSource saved = repository.save(WorkspaceSource.builder()
            .workspaceId(ws.getId()).url(url).note(note).addedBy(author).addedAt(LocalDateTime.now()).build());
        audit.record(ws.getId(), userId, AUDIT_ACTION, "workspace_source", String.valueOf(saved.getId()),
            Map.of("change", "added", "url", url));
        log.info("Espace {} : source {} ajoutée par {}", ws.getId(), saved.getId(), userId);
        return response(ws, true);
    }

    /** Retire une source : les missions qui partent ensuite ne l'emportent plus ; celles déjà parties la gardent. */
    @Transactional
    public WorkspaceSourcesResponse remove(String slug, Long userId, Long sourceId) {
        Workspace ws = access.resolveAndAuthorizeOwner(slug, userId);
        WorkspaceSource source = repository.findByIdAndWorkspaceId(sourceId, ws.getId())
            .orElseThrow(() -> new ResourceNotFoundException("This source isn't in your sources any more."));
        rules.judgeChange(ws, userId);
        repository.delete(source);
        audit.record(ws.getId(), userId, AUDIT_ACTION, "workspace_source", String.valueOf(source.getId()),
            Map.of("change", "removed", "url", source.getUrl()));
        log.info("Espace {} : source {} retirée par {}", ws.getId(), source.getId(), userId);
        return response(ws, true);
    }

    private WorkspaceSourcesResponse response(Workspace ws, boolean canEdit) {
        List<WorkspaceSourcesResponse.WorkspaceSourceView> sources = repository.findByWorkspaceIdOrderByAddedAtAscIdAsc(ws.getId()).stream()
            .map(s -> new WorkspaceSourcesResponse.WorkspaceSourceView(s.getId(), s.getUrl(), s.getNote(), nameOf(s.getAddedBy()), s.getAddedAt()))
            .toList();
        return new WorkspaceSourcesResponse(sources, canEdit, MissionSources.MAX_WORKSPACE);
    }

    private boolean canEdit(Workspace ws, Long userId) {
        return members.findByWorkspaceIdAndUserId(ws.getId(), userId)
            .map(m -> m.getRole() == WorkspaceRole.OWNER || m.getRole() == WorkspaceRole.ADMIN).orElse(false);
    }

    private static String nameOf(User user) {
        if (user == null) return null;
        return user.getDisplayName() == null || user.getDisplayName().isBlank() ? user.getEmail() : user.getDisplayName();
    }
}
