package com.taskforce.tf_api.modules.licensing.api;

import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.taskforce.tf_api.modules.licensing.dto.LicenseStatusResponse;
import com.taskforce.tf_api.modules.licensing.service.DesktopLicenseService;
import com.taskforce.tf_api.shared.dto.ApiResponse;

import lombok.RequiredArgsConstructor;

/** La licence du poste, pour l'interface de l'app desktop : son offre, son organisation, et ce qu'elle vaut à l'instant. */
@RestController
@Profile("desktop")
@RequestMapping("/api/desktop/license")
@RequiredArgsConstructor
public class LicenseStatusController {

    private final DesktopLicenseService licenses;

    /** GET /api/desktop/license : sans licence pour ce compte sur ce poste, l'état {@code FREE}. */
    @GetMapping
    public ResponseEntity<ApiResponse<LicenseStatusResponse>> status() {
        return ResponseEntity.ok(ApiResponse.success(licenses.status()));
    }
}
