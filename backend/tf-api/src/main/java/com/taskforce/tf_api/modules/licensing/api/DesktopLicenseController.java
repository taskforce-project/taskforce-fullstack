package com.taskforce.tf_api.modules.licensing.api;

import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.taskforce.tf_api.core.dto.request.DesktopSessionTokenRequest;
import com.taskforce.tf_api.modules.licensing.dto.DesktopLicenseResponse;
import com.taskforce.tf_api.modules.licensing.service.LicenseIssuer;
import com.taskforce.tf_api.shared.dto.ApiResponse;

import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

/**
 * La licence que l'app desktop demande en relisant son compte, avec le jeton de sa session dans le corps, comme les
 * autres appels de l'app ({@code DesktopSignInController}).
 */
@RestController
@Profile("!desktop")
@RequestMapping("/api/auth/desktop")
@RequiredArgsConstructor
public class DesktopLicenseController {

    private final LicenseIssuer issuer;

    /**
     * POST /api/auth/desktop/license : la licence du compte, signée pour ce poste, ou null sans organisation active ;
     * 401 si la session n'est plus valable. 503 si le service n'a pas de clé : il ne sait pas dire quelle licence vaut,
     * et l'app garde la sienne, quand une réponse null l'effacerait.
     */
    @PostMapping("/license")
    public ResponseEntity<ApiResponse<DesktopLicenseResponse>> license(@Valid @RequestBody DesktopSessionTokenRequest request) {
        if (!issuer.canSign()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(ApiResponse.error("Licenses are not available on this service"));
        }
        return issuer.forSession(request.token())
            .map(license -> ResponseEntity.ok(ApiResponse.success(license)))
            .orElseGet(() -> ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                .body(ApiResponse.error("The session ended: sign in again.")));
    }
}
