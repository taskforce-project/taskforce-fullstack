package com.taskforce.tf_api.modules.billing.dto;

import com.taskforce.tf_api.modules.billing.service.TeamBilling;
import com.taskforce.tf_api.modules.billing.stripe.BillingInterval;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * Le paiement d'une équipe, demandé par l'app desktop : le jeton de sa session, comme ses autres appels, la période, les
 * sièges, et le nom de l'équipe à créer quand la personne n'en a pas.
 */
public record DesktopCheckoutRequest(
    @NotBlank @Size(max = 64) String token,
    @NotNull BillingInterval interval,
    @Min(TeamBilling.MIN_SEATS) @Max(TeamBilling.MAX_SEATS) int seats,
    @Size(max = 120) String team
) {
}
