package com.taskforce.tf_api.core.service;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.keycloak.admin.client.Keycloak;
import org.keycloak.admin.client.resource.RealmResource;
import org.keycloak.admin.client.resource.UserResource;
import org.keycloak.admin.client.resource.UsersResource;
import org.keycloak.representations.idm.CredentialRepresentation;
import org.keycloak.representations.idm.FederatedIdentityRepresentation;
import org.keycloak.representations.idm.UserRepresentation;
import org.keycloak.representations.idm.UserSessionRepresentation;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import jakarta.ws.rs.core.Response;
import java.util.Collections;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("KeycloakAdminService Tests")
class KeycloakAdminServiceTest {

    @Mock
    private Keycloak keycloak;

    @Mock
    private RealmResource realmResource;

    @Mock
    private UsersResource usersResource;

    @Mock
    private UserResource userResource;

    @Mock
    private Response response;

    private KeycloakAdminService keycloakService;

    @BeforeEach
    void setup() {
        when(keycloak.realm("taskforce")).thenReturn(realmResource);
        keycloakService = new KeycloakAdminService(keycloak, "taskforce");
    }

    @Nested
    @DisplayName("Create User Tests")
    class CreateUserTests {

        @Test
        @DisplayName("devrait créer utilisateur avec succès")
        void createUser_withValidData_shouldCreateUser() {
            // Given
            String email = "test@example.com";
            String password = "Password123!";
            String firstName = "John";
            String lastName = "Doe";

            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.create(any(UserRepresentation.class))).thenReturn(response);
            when(response.getStatus()).thenReturn(201);
            when(response.getHeaderString("Location")).thenReturn("http://keycloak/users/user-123");

            // When
            String keycloakId = keycloakService.createUser(email, password, firstName, lastName);

            // Then
            assertThat(keycloakId).isEqualTo("user-123");
            verify(usersResource).create(any(UserRepresentation.class));
            verify(response).close();
        }

        @Test
        @DisplayName("devrait configurer les bonnes propriétés utilisateur")
        void createUser_shouldSetCorrectUserProperties() {
            // Given
            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.create(any(UserRepresentation.class))).thenReturn(response);
            when(response.getStatus()).thenReturn(201);
            when(response.getHeaderString("Location")).thenReturn("http://keycloak/users/user-123");

            // When
            keycloakService.createUser("test@example.com", "pass", "Jane", "Smith");

            // Then
            verify(usersResource).create(argThat(user ->
                    user.getEmail().equals("test@example.com") &&
                            user.getUsername().equals("test@example.com") &&
                            user.getFirstName().equals("Jane") &&
                            user.getLastName().equals("Smith") &&
                            user.isEnabled() &&
                            // Un compte n'est créé qu'une fois son adresse confirmée.
                            user.isEmailVerified() &&
                            user.getCredentials().size() == 1
            ));
        }

        @Test
        @DisplayName("une création qui échoue le dit sans la réponse de Keycloak")
        void createUser_withError_shouldThrowException() {
            // Given
            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.create(any(UserRepresentation.class))).thenReturn(response);
            when(response.getStatus()).thenReturn(400);
            when(response.readEntity(String.class)).thenReturn("invalidPasswordMinLengthMessage");

            // When/Then
            assertThatThrownBy(() ->
                    keycloakService.createUser("test@example.com", "pass", "John", "Doe")
            )
                    .isInstanceOf(RuntimeException.class)
                    .hasMessage("The account couldn't be created. Please try again later.");

            verify(response).close();
        }

        @Test
        @DisplayName("une adresse déjà prise dans Keycloak renvoie vers la connexion")
        void createUser_withTakenAddress_shouldSendToSignIn() {
            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.create(any(UserRepresentation.class))).thenReturn(response);
            when(response.getStatus()).thenReturn(409); // Conflict
            when(response.readEntity(String.class)).thenReturn("{\"errorMessage\":\"User exists with same email\"}");

            assertThatThrownBy(() -> keycloakService.createUser("test@example.com", "pass", "John", "Doe"))
                    .hasMessage("This email is already in use. Please sign in.");

            verify(response).close();
        }
    }

    @Nested
    @DisplayName("Verify Email Tests")
    class VerifyEmailTests {

        @Test
        @DisplayName("devrait vérifier email avec succès")
        void verifyEmail_withValidId_shouldVerifyEmail() {
            // Given
            String keycloakId = "user-123";
            UserRepresentation user = new UserRepresentation();
            user.setEmailVerified(false);

            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.get(keycloakId)).thenReturn(userResource);
            when(userResource.toRepresentation()).thenReturn(user);
            doNothing().when(userResource).update(any(UserRepresentation.class));

            // When
            keycloakService.verifyEmail(keycloakId);

            // Then
            verify(userResource).update(argThat(u -> u.isEmailVerified()));
        }

        @Test
        @DisplayName("lève aussi la vérification que Keycloak attendait, et garde les autres étapes")
        void verifyEmail_shouldClearThePendingVerification() {
            UserRepresentation user = new UserRepresentation();
            user.setRequiredActions(List.of("VERIFY_EMAIL", "UPDATE_PASSWORD"));
            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.get("user-123")).thenReturn(userResource);
            when(userResource.toRepresentation()).thenReturn(user);

            keycloakService.verifyEmail("user-123");

            verify(userResource).update(argThat(u -> u.getRequiredActions().equals(List.of("UPDATE_PASSWORD"))));
        }
    }

    @Nested
    @DisplayName("Get User Tests")
    class GetUserTests {

        @Test
        @DisplayName("devrait récupérer utilisateur par ID")
        void getUserById_withValidId_shouldReturnUser() {
            // Given
            String keycloakId = "user-123";
            UserRepresentation expectedUser = new UserRepresentation();
            expectedUser.setId(keycloakId);
            expectedUser.setEmail("test@example.com");

            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.get(keycloakId)).thenReturn(userResource);
            when(userResource.toRepresentation()).thenReturn(expectedUser);

            // When
            UserRepresentation result = keycloakService.getUserById(keycloakId);

            // Then
            assertThat(result).isNotNull();
            assertThat(result.getId()).isEqualTo(keycloakId);
            assertThat(result.getEmail()).isEqualTo("test@example.com");
        }

        @Test
        @DisplayName("devrait récupérer utilisateur par email")
        void getUserByEmail_withValidEmail_shouldReturnUser() {
            // Given
            String email = "test@example.com";
            UserRepresentation expectedUser = new UserRepresentation();
            expectedUser.setEmail(email);

            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.search(email, true)).thenReturn(List.of(expectedUser));

            // When
            UserRepresentation result = keycloakService.getUserByEmail(email);

            // Then
            assertThat(result).isNotNull();
            assertThat(result.getEmail()).isEqualTo(email);
        }

        @Test
        @DisplayName("devrait lancer exception si email non trouvé")
        void getUserByEmail_withNonExistentEmail_shouldThrowException() {
            // Given
            String email = "nonexistent@example.com";
            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.search(email, true)).thenReturn(Collections.emptyList());

            // When/Then
            assertThatThrownBy(() -> keycloakService.getUserByEmail(email))
                    .isInstanceOf(RuntimeException.class)
                    .hasMessageContaining("User not found");
        }
    }

    @Nested
    @DisplayName("Email Exists Tests")
    class EmailExistsTests {

        @Test
        @DisplayName("devrait retourner true si email existe")
        void emailExists_withExistingEmail_shouldReturnTrue() {
            // Given
            String email = "existing@example.com";
            UserRepresentation user = new UserRepresentation();
            user.setEmail(email);

            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.search(email, true)).thenReturn(List.of(user));

            // When
            boolean exists = keycloakService.emailExists(email);

            // Then
            assertThat(exists).isTrue();
        }

        @Test
        @DisplayName("devrait retourner false si email n'existe pas")
        void emailExists_withNonExistentEmail_shouldReturnFalse() {
            // Given
            String email = "nonexistent@example.com";
            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.search(email, true)).thenReturn(Collections.emptyList());

            // When
            boolean exists = keycloakService.emailExists(email);

            // Then
            assertThat(exists).isFalse();
        }
    }

    @Nested
    @DisplayName("Update Password Tests")
    class UpdatePasswordTests {

        @Test
        @DisplayName("devrait mettre à jour le mot de passe")
        void updatePassword_withValidData_shouldUpdatePassword() {
            // Given
            String keycloakId = "user-123";
            String newPassword = "NewPassword123!";

            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.get(keycloakId)).thenReturn(userResource);
            doNothing().when(userResource).resetPassword(any(CredentialRepresentation.class));

            // When
            keycloakService.updatePassword(keycloakId, newPassword);

            // Then
            verify(userResource).resetPassword(argThat(cred ->
                    cred.getType().equals(CredentialRepresentation.PASSWORD) &&
                            cred.getValue().equals(newPassword) &&
                            !cred.isTemporary()
            ));
        }
    }

    @Test
    @DisplayName("retire les identifiants autres que le mot de passe, qui reste")
    void removeOtherCredentials_keepsThePassword() {
        when(realmResource.users()).thenReturn(usersResource);
        when(usersResource.get("user-123")).thenReturn(userResource);
        when(userResource.credentials()).thenReturn(
            List.of(credential("c1", "password"), credential("c2", "otp"), credential("c3", "webauthn")));

        keycloakService.removeOtherCredentials("user-123");

        verify(userResource).removeCredential("c2");
        verify(userResource).removeCredential("c3");
        verify(userResource, never()).removeCredential("c1");
    }

    @Test
    @DisplayName("retire chaque lien vers un fournisseur externe")
    void removeIdentityLinks_removesEachLink() {
        when(realmResource.users()).thenReturn(usersResource);
        when(usersResource.get("user-123")).thenReturn(userResource);
        when(userResource.getFederatedIdentity()).thenReturn(List.of(link("github"), link("google")));

        keycloakService.removeIdentityLinks("user-123");

        verify(userResource).removeFederatedIdentity("github");
        verify(userResource).removeFederatedIdentity("google");
    }

    @Test
    @DisplayName("ferme les autres sessions du compte, et garde celle-ci")
    void closeOtherSessions_keepsTheNamedOne() {
        when(realmResource.users()).thenReturn(usersResource);
        when(usersResource.get("user-123")).thenReturn(userResource);
        when(userResource.getUserSessions()).thenReturn(List.of(session("s1"), session("s2"), session("s3")));

        keycloakService.closeOtherSessions("user-123", "s1");

        verify(realmResource).deleteSession("s2", false);
        verify(realmResource).deleteSession("s3", false);
        verify(realmResource, never()).deleteSession(eq("s1"), anyBoolean());
    }

    private static FederatedIdentityRepresentation link(String provider) {
        FederatedIdentityRepresentation link = new FederatedIdentityRepresentation();
        link.setIdentityProvider(provider);
        return link;
    }

    private static UserSessionRepresentation session(String id) {
        UserSessionRepresentation session = new UserSessionRepresentation();
        session.setId(id);
        return session;
    }

    private static CredentialRepresentation credential(String id, String type) {
        CredentialRepresentation credential = new CredentialRepresentation();
        credential.setId(id);
        credential.setType(type);
        return credential;
    }

    @Nested
    @DisplayName("Set User Enabled Tests")
    class SetUserEnabledTests {

        @Test
        @DisplayName("devrait activer un utilisateur")
        void setUserEnabled_withTrueFlag_shouldEnableUser() {
            // Given
            String keycloakId = "user-123";
            UserRepresentation user = new UserRepresentation();
            user.setEnabled(false);

            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.get(keycloakId)).thenReturn(userResource);
            when(userResource.toRepresentation()).thenReturn(user);
            doNothing().when(userResource).update(any(UserRepresentation.class));

            // When
            keycloakService.setUserEnabled(keycloakId, true);

            // Then
            verify(userResource).update(argThat(u -> u.isEnabled()));
        }

        @Test
        @DisplayName("devrait désactiver un utilisateur")
        void setUserEnabled_withFalseFlag_shouldDisableUser() {
            // Given
            String keycloakId = "user-123";
            UserRepresentation user = new UserRepresentation();
            user.setEnabled(true);

            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.get(keycloakId)).thenReturn(userResource);
            when(userResource.toRepresentation()).thenReturn(user);
            doNothing().when(userResource).update(any(UserRepresentation.class));

            // When
            keycloakService.setUserEnabled(keycloakId, false);

            // Then
            verify(userResource).update(argThat(u -> !u.isEnabled()));
        }
    }

    @Nested
    @DisplayName("Delete User Tests")
    class DeleteUserTests {

        @Test
        @DisplayName("devrait supprimer un utilisateur")
        void deleteUser_withValidId_shouldDeleteUser() {
            // Given
            String keycloakId = "user-123";

            when(realmResource.users()).thenReturn(usersResource);
            when(usersResource.get(keycloakId)).thenReturn(userResource);
            doNothing().when(userResource).remove();

            // When
            keycloakService.deleteUser(keycloakId);

            // Then
            verify(userResource).remove();
        }
    }
}
