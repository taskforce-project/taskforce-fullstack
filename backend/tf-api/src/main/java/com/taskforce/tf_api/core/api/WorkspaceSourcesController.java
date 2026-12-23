package com.taskforce.tf_api.core.api;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.taskforce.tf_api.core.dto.request.WorkspaceSourceRequest;
import com.taskforce.tf_api.core.dto.response.WorkspaceSourcesResponse;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.rules.WorkspaceSourceService;
import com.taskforce.tf_api.shared.dto.ApiResponse;
import com.taskforce.tf_api.shared.exception.ResourceNotFoundException;
import com.taskforce.tf_api.shared.security.JwtIdentityResolver;

import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

/**
 * Les sources de l'espace (ADR-032) : les adresses du web que l'espace donne à ses agents, qu'ils lisent sans demander.
 * Le service vérifie l'espace et les droits : tout membre lit, les propriétaires et administrateurs ajoutent et retirent.
 */
@RestController
@RequestMapping("/api/workspaces/{slug}/sources")
@RequiredArgsConstructor
@Validated
public class WorkspaceSourcesController {

    private final WorkspaceSourceService sources;
    private final UserRepository userRepository;
    private final JwtIdentityResolver identityResolver;

    @GetMapping
    public ResponseEntity<ApiResponse<WorkspaceSourcesResponse>> listSources(
        @PathVariable String slug, @AuthenticationPrincipal Jwt jwt) {
        return ResponseEntity.ok(ApiResponse.success(sources.list(slug, resolveUserId(jwt))));
    }

    /** Ajoute une source ; la réponse rend la liste, avec elle. */
    @PostMapping
    public ResponseEntity<ApiResponse<WorkspaceSourcesResponse>> addSource(
        @PathVariable String slug, @Valid @RequestBody WorkspaceSourceRequest body, @AuthenticationPrincipal Jwt jwt) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.success(sources.add(slug, resolveUserId(jwt), body)));
    }

    /** Retire une source ; la réponse rend la liste, sans elle. */
    @DeleteMapping("/{sourceId}")
    public ResponseEntity<ApiResponse<WorkspaceSourcesResponse>> removeSource(
        @PathVariable String slug, @PathVariable Long sourceId, @AuthenticationPrincipal Jwt jwt) {
        return ResponseEntity.ok(ApiResponse.success(sources.remove(slug, resolveUserId(jwt), sourceId)));
    }

    private Long resolveUserId(Jwt jwt) {
        String email = identityResolver.resolveEmail(jwt);
        User user = userRepository.findByEmail(email)
            .orElseThrow(() -> new ResourceNotFoundException("User not found"));
        return user.getId();
    }
}
