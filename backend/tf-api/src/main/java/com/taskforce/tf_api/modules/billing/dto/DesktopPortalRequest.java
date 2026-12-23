package com.taskforce.tf_api.modules.billing.dto;

import com.taskforce.tf_api.modules.billing.service.AppReturn;

import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * Le portail client de Stripe, demandé par l'app desktop : le jeton de sa session, et le chemin de retour vers l'app,
 * facultatif (cf. {@link AppReturn}).
 */
public record DesktopPortalRequest(
    @NotBlank @Size(max = 64) String token,
    Integer returnPort,
    String returnKey
) {

    @AssertTrue(message = "This is not a way back to the app")
    public boolean isReturnAcceptable() {
        return AppReturn.acceptable(returnPort, returnKey);
    }

    public AppReturn appReturn() {
        return AppReturn.of(returnPort, returnKey);
    }
}
