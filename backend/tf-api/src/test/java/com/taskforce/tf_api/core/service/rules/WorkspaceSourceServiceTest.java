package com.taskforce.tf_api.core.service.rules;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.taskforce.tf_api.core.dto.request.WorkspaceSourceRequest;
import com.taskforce.tf_api.core.dto.response.WorkspaceSourcesResponse;
import com.taskforce.tf_api.core.enums.WorkspaceRole;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.model.WorkspaceMember;
import com.taskforce.tf_api.core.model.WorkspaceSource;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceSourceRepository;
import com.taskforce.tf_api.core.service.AuditService;
import com.taskforce.tf_api.core.service.brain.BrainAccessGuard;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.exception.ForbiddenException;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;

/**
 * Les sources de l'espace (ADR-032) : tout membre les lit, les propriétaires et administrateurs les tiennent ; une adresse
 * qui n'est pas du web public n'y entre pas ; chaque changement est jugé comme un changement de règles, puis gardé au journal.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("Les sources de l'espace")
class WorkspaceSourceServiceTest {

    private static final long ADMIN = 7L;
    private static final long MEMBER = 8L;

    @Mock private BrainAccessGuard access;
    @Mock private WorkspaceSourceRepository repository;
    @Mock private WorkspaceMemberRepository members;
    @Mock private UserRepository users;
    @Mock private RulesService rules;
    @Mock private AuditService audit;

    private WorkspaceSourceService service;
    private Workspace workspace;
    private User marie;
    private final List<WorkspaceSource> rows = new ArrayList<>();

    @BeforeEach
    void setUp() {
        service = new WorkspaceSourceService(access, repository, members, users, rules, audit);
        marie = User.builder().id(ADMIN).email("marie@acme.test").displayName("Marie Martin").build();
        User paul = User.builder().id(MEMBER).email("paul@acme.test").build();
        workspace = Workspace.builder().id(3L).slug("acme").owner(marie).build();
        lenient().when(access.resolveAndAuthorize("acme", ADMIN)).thenReturn(workspace);
        lenient().when(access.resolveAndAuthorize("acme", MEMBER)).thenReturn(workspace);
        lenient().when(access.resolveAndAuthorizeOwner("acme", ADMIN)).thenReturn(workspace);
        lenient().when(access.resolveAndAuthorizeOwner("acme", MEMBER))
            .thenThrow(new ForbiddenException("Only the workspace owner or an admin can do this"));
        lenient().when(members.findByWorkspaceIdAndUserId(3L, ADMIN))
            .thenReturn(Optional.of(WorkspaceMember.builder().user(marie).workspace(workspace).role(WorkspaceRole.ADMIN).build()));
        lenient().when(members.findByWorkspaceIdAndUserId(3L, MEMBER))
            .thenReturn(Optional.of(WorkspaceMember.builder().user(paul).workspace(workspace).role(WorkspaceRole.MEMBER).build()));
        lenient().when(users.findById(ADMIN)).thenReturn(Optional.of(marie));
        lenient().when(repository.findByWorkspaceIdOrderByAddedAtAscIdAsc(3L)).thenAnswer(inv -> List.copyOf(rows));
        lenient().when(repository.save(any())).thenAnswer(inv -> {
            WorkspaceSource source = inv.getArgument(0);
            source.setId((long) rows.size() + 1);
            rows.add(source);
            return source;
        });
        lenient().when(repository.countByWorkspaceId(3L)).thenAnswer(inv -> (long) rows.size());
    }

    @Test
    @DisplayName("un administrateur ajoute une source : sans les espaces autour, avec sa note, qui et quand ; jugée, puis au journal")
    void an_admin_adds_a_source() {
        WorkspaceSourcesResponse response = service.add("acme", ADMIN,
            new WorkspaceSourceRequest("  https://docs.spring.io/spring-boot/  ", " The framework we use "));

        assertThat(response.canEdit()).isTrue();
        assertThat(response.max()).isEqualTo(100);
        assertThat(response.sources()).singleElement().satisfies(s -> {
            assertThat(s.url()).isEqualTo("https://docs.spring.io/spring-boot/");
            assertThat(s.note()).isEqualTo("The framework we use");
            assertThat(s.addedBy()).isEqualTo("Marie Martin");
            assertThat(s.addedAt()).isNotNull();
        });
        verify(rules).judgeChange(workspace, ADMIN);
        verify(audit).record(3L, ADMIN, WorkspaceSourceService.AUDIT_ACTION, "workspace_source", "1",
            Map.of("change", "added", "url", "https://docs.spring.io/spring-boot/"));
    }

    @Test
    @DisplayName("un membre lit les sources, sans pouvoir les changer")
    void a_member_reads_them() {
        rows.add(WorkspaceSource.builder().id(1L).workspaceId(3L).url("https://docs.spring.io/spring-boot/").addedBy(marie)
            .addedAt(LocalDateTime.of(2026, 12, 6, 9, 0)).build());

        WorkspaceSourcesResponse response = service.list("acme", MEMBER);

        assertThat(response.canEdit()).isFalse();
        assertThat(response.sources()).extracting(WorkspaceSourcesResponse.WorkspaceSourceView::url).containsExactly("https://docs.spring.io/spring-boot/");
        assertThatThrownBy(() -> service.add("acme", MEMBER, new WorkspaceSourceRequest("https://example.com/", null)))
            .isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.remove("acme", MEMBER, 1L)).isInstanceOf(ForbiddenException.class);
        verify(repository, never()).save(any());
        verify(repository, never()).delete(any());
    }

    @Test
    @DisplayName("une adresse locale, privée ou sans http(s) n'entre pas, et rien n'est jugé ni écrit")
    void what_is_not_the_public_web_does_not_enter() {
        for (String url : List.of("http://localhost:3000/", "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd",
            "https://user:pass@example.com/")) {
            assertThatThrownBy(() -> service.add("acme", ADMIN, new WorkspaceSourceRequest(url, null)))
                .as(url).isInstanceOf(BusinessException.class);
        }
        verify(rules, never()).judgeChange(any(), anyLong());
        verify(repository, never()).save(any());
    }

    @Test
    @DisplayName("un nom que les programmes lisent de deux façons se refuse avec son code : l'app y ajoute l'adresse en ASCII du navigateur (R161 de #595, M2)")
    void a_name_read_otherwise_is_refused_with_its_code() {
        String url = "https://stra\u00dfe.de/";
        assertThatThrownBy(() -> service.add("acme", ADMIN, new WorkspaceSourceRequest(url, null)))
            .isInstanceOf(BusinessException.class)
            .hasMessage(com.taskforce.tf_api.core.service.delivery.MissionSources.refusal(url))
            .hasFieldOrPropertyWithValue("errorCode", com.taskforce.tf_api.core.service.delivery.MissionSources.READ_OTHERWISE);
        // Un autre refus garde le code de tous.
        assertThatThrownBy(() -> service.add("acme", ADMIN, new WorkspaceSourceRequest("http://localhost:3000/", null)))
            .isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", "BUSINESS_ERROR");
        verify(repository, never()).save(any());
    }

    @Test
    @DisplayName("une adresse n'est qu'une fois dans les sources, et un espace en garde cent au plus")
    void once_and_a_hundred_at_most() {
        service.add("acme", ADMIN, new WorkspaceSourceRequest("https://docs.spring.io/spring-boot/", null));

        assertThatThrownBy(() -> service.add("acme", ADMIN, new WorkspaceSourceRequest("https://docs.spring.io/spring-boot/", null)))
            .isInstanceOf(BusinessException.class).hasMessageContaining("already one of your sources");
        for (int i = rows.size(); i < 100; i++) {
            rows.add(WorkspaceSource.builder().id((long) i + 1).workspaceId(3L).url("https://site" + i + ".example.com/")
                .addedAt(LocalDateTime.now()).build());
        }
        assertThatThrownBy(() -> service.add("acme", ADMIN, new WorkspaceSourceRequest("https://one-more.example.com/", null)))
            .isInstanceOf(BusinessException.class).hasMessageContaining("100 sources");
    }

    @Test
    @DisplayName("une source se garde sous sa forme usuelle, son chemin tel que donné : sa fin dit ce qu'elle couvre (R159 de #570, M1)")
    void a_source_is_kept_in_its_usual_form() {
        service.add("acme", ADMIN, new WorkspaceSourceRequest("HTTPS://Docs.Spring.IO:443/spring-boot/#install", null));
        service.add("acme", ADMIN, new WorkspaceSourceRequest("https://GitHub.com", null));
        service.add("acme", ADMIN, new WorkspaceSourceRequest("http://docs.example.com:8080/guide?lang=fr", null));
        service.add("acme", ADMIN, new WorkspaceSourceRequest("https://docs.example.org/café/", null));

        assertThat(rows).extracting(WorkspaceSource::getUrl).containsExactly("https://docs.spring.io/spring-boot/",
            "https://github.com", "http://docs.example.com:8080/guide?lang=fr", "https://docs.example.org/caf%C3%A9/");
        verify(audit).record(3L, ADMIN, WorkspaceSourceService.AUDIT_ACTION, "workspace_source", "2",
            Map.of("change", "added", "url", "https://github.com"));
    }

    @Test
    @DisplayName("une adresse n'entre qu'une fois, avec ou sans / final, quelle que soit sa casse ou son port (R159 de #570, F7)")
    void one_address_once_with_or_without_its_slash() {
        service.add("acme", ADMIN, new WorkspaceSourceRequest("https://x.example.com", null));

        for (String url : List.of("https://x.example.com/", "https://X.Example.com:443", "https://x.example.com#top")) {
            assertThatThrownBy(() -> service.add("acme", ADMIN, new WorkspaceSourceRequest(url, null)))
                .as(url).isInstanceOf(BusinessException.class).hasMessageContaining("already one of your sources");
        }
        assertThat(rows).extracting(WorkspaceSource::getUrl).containsExactly("https://x.example.com");
    }

    @Test
    @DisplayName("un chemin avec un segment . ou .. n'entre pas : le texte ne dirait plus ce que la source couvre")
    void a_path_with_dot_segments_does_not_enter() {
        for (String url : List.of("https://docs.example.com/a/../b", "https://docs.example.com/guide/.",
            "https://docs.example.com/%2e%2E/", "https://docs.example.com/./x/")) {
            assertThatThrownBy(() -> service.add("acme", ADMIN, new WorkspaceSourceRequest(url, null)))
                .as(url).isInstanceOf(BusinessException.class).hasMessageContaining(". or ..");
        }
        verify(repository, never()).save(any());
    }

    @Test
    @DisplayName("des règles qui refusent ce changement le refusent aussi pour les sources")
    void the_rules_judge_the_change() {
        doThrow(new ForbiddenException("Your workspace's rules don't let you change them.")).when(rules).judgeChange(workspace, ADMIN);

        assertThatThrownBy(() -> service.add("acme", ADMIN, new WorkspaceSourceRequest("https://example.com/", null)))
            .isInstanceOf(ForbiddenException.class);
        verify(repository, never()).save(any());
    }

    @Test
    @DisplayName("un administrateur retire une source : jugée, puis au journal ; une source d'un autre espace est introuvable")
    void an_admin_removes_a_source() {
        WorkspaceSource source = WorkspaceSource.builder().id(5L).workspaceId(3L).url("https://example.com/").addedBy(marie)
            .addedAt(LocalDateTime.now()).build();
        when(repository.findByIdAndWorkspaceId(5L, 3L)).thenReturn(Optional.of(source));
        when(repository.findByIdAndWorkspaceId(6L, 3L)).thenReturn(Optional.empty());

        service.remove("acme", ADMIN, 5L);

        verify(rules).judgeChange(workspace, ADMIN);
        verify(repository).delete(source);
        verify(audit).record(3L, ADMIN, WorkspaceSourceService.AUDIT_ACTION, "workspace_source", "5",
            Map.of("change", "removed", "url", "https://example.com/"));
        assertThatThrownBy(() -> service.remove("acme", ADMIN, 6L)).isInstanceOf(ResourceNotFoundException.class);
    }
}
