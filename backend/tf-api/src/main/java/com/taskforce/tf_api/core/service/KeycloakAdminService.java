package com.taskforce.tf_api.core.service;

import java.io.IOException;
import java.util.Collections;
import java.util.List;

import org.keycloak.admin.client.Keycloak;
import org.keycloak.admin.client.resource.RealmResource;
import org.keycloak.admin.client.resource.UserResource;
import org.keycloak.admin.client.resource.UsersResource;
import org.jboss.resteasy.client.exception.WebApplicationExceptionWrapper;
import org.keycloak.representations.idm.CredentialRepresentation;
import org.keycloak.representations.idm.FederatedIdentityRepresentation;
import org.keycloak.representations.idm.OAuth2ErrorRepresentation;
import org.keycloak.representations.idm.UserRepresentation;
import org.keycloak.representations.idm.UserSessionRepresentation;
import org.keycloak.util.JsonSerialization;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import com.taskforce.tf_api.shared.exception.BusinessException;

import jakarta.ws.rs.BadRequestException;
import jakarta.ws.rs.WebApplicationException;
import jakarta.ws.rs.core.Response;
import lombok.extern.slf4j.Slf4j;

/**
 * Annuaire des comptes adossé à l'API d'administration de Keycloak (webapp et auto-hébergement).
 * L'API Java gère toutes les interactions avec Keycloak, pas le frontend. L'app desktop, qui ne joint jamais
 * Keycloak, a sa propre implémentation ({@code DesktopAccountDirectory}). Le compte qui administre est choisi par
 * {@code KeycloakConfig}.
 */
@Service
@Profile("!desktop")
@Slf4j
public class KeycloakAdminService implements KeycloakService {

    private static final String PASSWORD_REFUSED = "This password doesn't meet the password rules. Choose another one.";

    private final RealmResource realmResource;

    public KeycloakAdminService(Keycloak keycloakAdminClient, @Value("${keycloak.realm}") String realm) {
        this.realmResource = keycloakAdminClient.realm(realm);
    }

    /**
     * Crée un utilisateur dans Keycloak
     * Retourne l'ID Keycloak de l'utilisateur créé
     */
    @Override
    public String createUser(String email, String password, String firstName, String lastName) {
        log.info("Création d'un utilisateur Keycloak");

        UserRepresentation user = new UserRepresentation();
        user.setEmail(email);
        user.setUsername(email);
        user.setFirstName(firstName);
        user.setLastName(lastName);
        user.setEnabled(true);
        user.setEmailVerified(true);

        // Créer les credentials (mot de passe)
        CredentialRepresentation credential = new CredentialRepresentation();
        credential.setType(CredentialRepresentation.PASSWORD);
        credential.setValue(password);
        credential.setTemporary(false);
        user.setCredentials(Collections.singletonList(credential));

        // Créer l'utilisateur
        UsersResource usersResource = realmResource.users();
        Response response = usersResource.create(user);

        if (response.getStatus() == 201) {
            // Récupérer l'ID de l'utilisateur créé
            String locationHeader = response.getHeaderString("Location");
            String userId = locationHeader.substring(locationHeader.lastIndexOf('/') + 1);
            log.info("Utilisateur Keycloak créé avec succès. ID : {}", userId);
            response.close();
            return userId;
        } else {
            boolean taken = response.getStatus() == 409;
            String error = response.readEntity(String.class);
            response.close();
            log.error("Erreur lors de la création de l'utilisateur Keycloak : {}", error);
            if (taken) {
                throw new RuntimeException("This email is already in use. Please sign in.");
            }
            String refusal = passwordRefusal(error);
            throw refusal != null
                ? new BusinessException(refusal)
                : new RuntimeException("The account couldn't be created. Please try again later.");
        }
    }

    /**
     * Vérifie l'email d'un utilisateur dans Keycloak
     */
    @Override
    public void verifyEmail(String keycloakId) {
        log.info("Vérification de l'email pour l'utilisateur Keycloak : {}", keycloakId);

        UserResource userResource = realmResource.users().get(keycloakId);
        UserRepresentation user = userResource.toRepresentation();
        user.setEmailVerified(true);
        // Keycloak demande cette vérification à une connexion faite trop tôt, et continue de l'attendre ensuite.
        if (user.getRequiredActions() != null) {
            user.setRequiredActions(user.getRequiredActions().stream().filter(a -> !"VERIFY_EMAIL".equals(a)).toList());
        }
        userResource.update(user);

        log.info("Email vérifié avec succès pour l'utilisateur : {}", keycloakId);
    }

    /**
     * Récupère un utilisateur Keycloak par son ID
     */
    @Override
    public UserRepresentation getUserById(String keycloakId) {
        log.info("Récupération de l'utilisateur Keycloak : {}", keycloakId);
        return realmResource.users().get(keycloakId).toRepresentation();
    }

    /**
     * Récupère un utilisateur Keycloak par son email
     */
    @Override
    public UserRepresentation getUserByEmail(String email) {
        log.debug("Recherche d'un utilisateur Keycloak par e-mail");
        List<UserRepresentation> users = realmResource.users().search(email, true);

        if (users.isEmpty()) {
            throw new RuntimeException("User not found: " + email);
        }

        return users.get(0);
    }

    /**
     * Vérifie si un email existe déjà dans Keycloak
     */
    @Override
    public boolean emailExists(String email) {
        log.debug("Vérification d'une adresse e-mail dans Keycloak");
        List<UserRepresentation> users = realmResource.users().search(email, true);
        return !users.isEmpty();
    }

    /**
     * Met à jour le mot de passe d'un utilisateur
     */
    @Override
    public void updatePassword(String keycloakId, String newPassword) {
        log.info("Mise à jour du mot de passe pour l'utilisateur : {}", keycloakId);

        CredentialRepresentation credential = new CredentialRepresentation();
        credential.setType(CredentialRepresentation.PASSWORD);
        credential.setValue(newPassword);
        credential.setTemporary(false);

        UserResource userResource = realmResource.users().get(keycloakId);
        try {
            userResource.resetPassword(credential);
        } catch (BadRequestException e) {
            String refusal = passwordRefusal(body(e));
            if (refusal == null) {
                throw e;
            }
            throw new BusinessException(refusal);
        }

        log.info("Mot de passe mis à jour avec succès");
    }

    /** Le corps d'un refus : le client ne le garde que dans l'exception d'origine, qu'il enveloppe. */
    private static String body(WebApplicationException e) {
        try {
            return WebApplicationExceptionWrapper.unwrap(e).getResponse().readEntity(String.class);
        } catch (RuntimeException unreadable) {
            return null;
        }
    }

    /**
     * Un mot de passe que les règles du realm refusent (longueur, chiffres, anciens mots de passe…) : le texte qui le dit
     * à la personne, avec la règle quand Keycloak la donne en anglais. {@code null} pour tout autre refus.
     */
    private static String passwordRefusal(String body) {
        OAuth2ErrorRepresentation refusal;
        try {
            refusal = body == null ? null : JsonSerialization.readValue(body, OAuth2ErrorRepresentation.class);
        } catch (IOException | RuntimeException unreadable) {
            return null;
        }
        if (refusal == null || refusal.getError() == null || !refusal.getError().startsWith("invalidPassword")) {
            return null;
        }
        String prefix = "Invalid password: ";
        String description = refusal.getErrorDescription();
        String rule = description == null || !description.startsWith(prefix) ? ""
            : description.substring(prefix.length()).strip().replaceAll("\\.+$", "");
        return rule.isEmpty() ? PASSWORD_REFUSED
            : "This password doesn't meet the password rules: " + rule + ". Choose another one.";
    }

    @Override
    public void removeOtherCredentials(String keycloakId) {
        UserResource userResource = realmResource.users().get(keycloakId);
        userResource.credentials().stream()
            .filter(credential -> !CredentialRepresentation.PASSWORD.equals(credential.getType()))
            .forEach(credential -> {
                userResource.removeCredential(credential.getId());
                log.info("Identifiant {} retiré pour l'utilisateur : {}", credential.getType(), keycloakId);
            });
    }

    @Override
    public void removeIdentityLinks(String keycloakId) {
        UserResource userResource = realmResource.users().get(keycloakId);
        for (FederatedIdentityRepresentation link : userResource.getFederatedIdentity()) {
            userResource.removeFederatedIdentity(link.getIdentityProvider());
            log.info("Lien vers {} retiré pour l'utilisateur : {}", link.getIdentityProvider(), keycloakId);
        }
    }

    /**
     * Active ou désactive un utilisateur
     */
    @Override
    public void setUserEnabled(String keycloakId, boolean enabled) {
        log.info("Modification du statut de l'utilisateur {} : {}", keycloakId, enabled);

        UserResource userResource = realmResource.users().get(keycloakId);
        UserRepresentation user = userResource.toRepresentation();
        user.setEnabled(enabled);
        userResource.update(user);

        log.info("Statut utilisateur modifié avec succès");
    }

    /**
     * Met à jour le prénom et/ou le nom d'un utilisateur dans Keycloak.
     * Seuls les champs non-null sont appliqués.
     */
    @Override
    public void updateUserNames(String keycloakId, String firstName, String lastName) {
        log.info("Mise à jour des noms pour l'utilisateur Keycloak : {}", keycloakId);

        UserResource userResource = realmResource.users().get(keycloakId);
        UserRepresentation user = userResource.toRepresentation();

        if (firstName != null) user.setFirstName(firstName);
        if (lastName != null)  user.setLastName(lastName);

        userResource.update(user);
        log.info("Noms mis à jour avec succès pour keycloakId={}", keycloakId);
    }

    /**
     * Supprime un utilisateur de Keycloak
     */
    @Override
    public void deleteUser(String keycloakId) {
        log.info("Suppression de l'utilisateur Keycloak : {}", keycloakId);
        realmResource.users().get(keycloakId).remove();
        log.info("Utilisateur supprimé avec succès");
    }

    /**
     * Déconnecte l'utilisateur de <b>toutes</b> ses sessions Keycloak (invalide access + refresh
     * tokens côté IdP). Équivalent OIDC natif de l'ancienne « révocation de tous les tokens ».
     */
    @Override
    public void logoutUser(String keycloakId) {
        log.info("Déconnexion de toutes les sessions Keycloak pour : {}", keycloakId);
        realmResource.users().get(keycloakId).logout();
        log.info("Sessions Keycloak invalidées pour : {}", keycloakId);
    }

    @Override
    public void closeOtherSessions(String keycloakId, String keptSessionId) {
        for (UserSessionRepresentation session : realmResource.users().get(keycloakId).getUserSessions()) {
            if (!session.getId().equals(keptSessionId)) {
                realmResource.deleteSession(session.getId(), false);
                log.info("Une autre session fermée pour l'utilisateur : {}", keycloakId);
            }
        }
    }
}
