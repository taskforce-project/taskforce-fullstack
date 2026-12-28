package com.taskforce.tf_api.core.service;

import org.keycloak.representations.idm.UserRepresentation;

/**
 * Annuaire des comptes TaskForce : identité, nom, mot de passe et état des comptes, tenus par Keycloak.
 *
 * <p>Deux implémentations : {@link KeycloakAdminService} (webapp et auto-hébergement, API d'administration de
 * Keycloak) et, dans l'app desktop, l'annuaire du seul compte connecté, qui ne joint jamais Keycloak
 * ({@code com.taskforce.tf_api.core.desktop.DesktopAccountDirectory}). Le nom de l'interface reste celui de
 * l'ancienne classe pour ne pas toucher à ses appelants.</p>
 */
public interface KeycloakService {

    /** Crée un compte dont l'adresse est déjà confirmée ; rend son identifiant Keycloak. */
    String createUser(String email, String password, String firstName, String lastName);

    /** Marque l'adresse du compte comme vérifiée, et lève la vérification que Keycloak attend encore. */
    void verifyEmail(String keycloakId);

    /** Compte par identifiant Keycloak. */
    UserRepresentation getUserById(String keycloakId);

    /**
     * Compte par adresse e-mail.
     *
     * @throws RuntimeException aucun compte n'a cette adresse
     */
    UserRepresentation getUserByEmail(String email);

    /** Vrai si un compte a cette adresse. */
    boolean emailExists(String email);

    /** Remplace le mot de passe du compte. */
    void updatePassword(String keycloakId, String newPassword);

    /** Retire les identifiants du compte autres que son mot de passe : codes à usage unique, passkeys de Keycloak. */
    void removeOtherCredentials(String keycloakId);

    /** Retire tous les liens du compte vers un fournisseur externe (GitHub, Google) : ils ne l'ouvrent plus. */
    void removeIdentityLinks(String keycloakId);

    /** Active ou désactive le compte. */
    void setUserEnabled(String keycloakId, boolean enabled);

    /** Change le prénom et/ou le nom ; un champ {@code null} reste inchangé. */
    void updateUserNames(String keycloakId, String firstName, String lastName);

    /** Supprime le compte. */
    void deleteUser(String keycloakId);

    /** Ferme toutes les sessions du compte. */
    void logoutUser(String keycloakId);

    /** Ferme les sessions du compte, sauf celle-ci (identifiant de session de Keycloak, {@code sid}). */
    void closeOtherSessions(String keycloakId, String keptSessionId);
}
