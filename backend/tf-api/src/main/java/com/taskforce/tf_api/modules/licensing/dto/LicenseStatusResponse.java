package com.taskforce.tf_api.modules.licensing.dto;

import java.time.LocalDateTime;

import com.taskforce.tf_api.modules.licensing.domain.LicenseState;

/**
 * La licence du poste, telle que l'interface de l'app desktop la montre. Sans licence ({@link LicenseState#FREE}), seul
 * l'état est rempli. Les dates sont en UTC, sans fuseau, comme le reste de l'API.
 *
 * @param endsAt     la fin de l'offre, quand elle en a une (un essai, une attribution à la main)
 * @param expiresAt  la fin de la licence si elle n'est pas renouvelée
 * @param graceUntil la fin de la grâce, en {@link LicenseState#GRACE}
 */
public record LicenseStatusResponse(
    LicenseState state,
    String plan,
    String organization,
    String role,
    Integer seats,
    LocalDateTime expiresAt,
    LocalDateTime endsAt,
    LocalDateTime graceUntil
) {

    public static LicenseStatusResponse free() {
        return new LicenseStatusResponse(LicenseState.FREE, null, null, null, null, null, null, null);
    }
}
