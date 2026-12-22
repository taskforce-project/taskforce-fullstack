package com.taskforce.tf_api.core.dto.request;

import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Data;
import lombok.NoArgsConstructor;
import lombok.AllArgsConstructor;

/**
 * DTO pour la mise à jour du profil de l'utilisateur courant.
 * Tous les champs sont optionnels — seuls les champs non-null sont mis à jour.
 * Un prénom ou un nom envoyé n'est jamais vide : Keycloak n'ouvre pas la session d'un compte sans l'un d'eux.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
public class UpdateUserRequest {

    /** Au moins un caractère qui n'est pas un blanc. Un champ absent (null) reste permis. */
    private static final String NOT_BLANK = "(?s).*\\S.*";

    @Size(max = 100, message = "The first name can't exceed 100 characters")
    @Pattern(regexp = NOT_BLANK, message = "The first name can't be empty")
    private String firstName;

    @Size(max = 100, message = "The name can't exceed 100 characters")
    @Pattern(regexp = NOT_BLANK, message = "The last name can't be empty")
    private String lastName;

    @Size(max = 150, message = "The display name can't exceed 150 characters")
    private String displayName;

    @Size(max = 500, message = "The avatar URL can't exceed 500 characters")
    private String avatarUrl;
}
