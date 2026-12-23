package com.taskforce.tf_api.modules.licensing.dto;

import java.time.LocalDateTime;

import com.taskforce.tf_api.modules.licensing.domain.LicenseState;

/**
 * La licence du poste, telle que l'interface de l'app desktop la montre. Sans licence ({@link LicenseState#FREE}), seul
 * l'état est rempli. Les dates sont en UTC, sans fuseau, comme le reste de l'API.
 *
 * @param endsAt        la fin de l'offre, quand elle en a une (un essai, une attribution à la main, un abonnement résilié
 *                      ou impayé)
 * @param expiresAt     la fin de la licence si elle n'est pas renouvelée
 * @param graceUntil    la fin de la grâce, en {@link LicenseState#GRACE}
 * @param renewsAt      le prochain renouvellement d'un abonnement qui se renouvelle
 * @param paymentFailed le dernier paiement de l'abonnement a échoué : l'offre finit à {@code endsAt} s'il ne passe pas
 * @param interval      la période de l'abonnement Stripe qui court, {@code MONTH} ou {@code YEAR} ; vide sans lui
 */
public record LicenseStatusResponse(
    LicenseState state,
    String plan,
    String organization,
    String role,
    Integer seats,
    LocalDateTime expiresAt,
    LocalDateTime endsAt,
    LocalDateTime graceUntil,
    LocalDateTime renewsAt,
    boolean paymentFailed,
    String interval
) {

    public static LicenseStatusResponse free() {
        return new LicenseStatusResponse(LicenseState.FREE, null, null, null, null, null, null, null, null, false, null);
    }
}
