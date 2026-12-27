package com.taskforce.tf_api.core.service;

import org.keycloak.representations.idm.UserRepresentation;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import java.util.Map;

import org.springframework.transaction.annotation.Transactional;

import com.taskforce.tf_api.core.dto.request.LoginRequest;
import com.taskforce.tf_api.core.dto.request.RegisterRequest;
import com.taskforce.tf_api.core.dto.request.VerifyOtpRequest;
import com.taskforce.tf_api.core.dto.request.ForgotPasswordRequest;
import com.taskforce.tf_api.core.dto.request.ResetPasswordRequest;
import com.taskforce.tf_api.core.dto.response.AuthResponse;
import com.taskforce.tf_api.core.dto.response.RegisterResponse;
import com.taskforce.tf_api.core.dto.response.UserResponse;
import com.taskforce.tf_api.core.dto.response.VerifyOtpResponse;
import com.taskforce.tf_api.core.enums.OtpType;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.service.WorkspaceService;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.security.HumanChallengeService;
import com.taskforce.tf_api.shared.security.OAuthTwoFactorChallenge;
import com.taskforce.tf_api.shared.util.LogSafe;

import com.nimbusds.jwt.JWTParser;

import java.text.ParseException;
import java.time.LocalDateTime;
import java.util.Locale;
import java.util.Optional;
import java.util.function.Supplier;
import java.util.regex.Pattern;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Service d'authentification principal
 * Orchestre Keycloak, OTP, et la création d'utilisateur
 */
@Service
@Profile("!desktop")
@RequiredArgsConstructor
@Slf4j
@Transactional(noRollbackFor = OtpService.InvalidCode.class) // un code refusé reste compté
public class AuthService {

    private final KeycloakService keycloakService;
    private final KeycloakAuthService keycloakAuthService;
    private final OtpService otpService;
    private final EmailService emailService;
    private final UserRepository userRepository;
    private final WorkspaceService workspaceService;
    private final AuditService auditService;
    private final HumanChallengeService humanChallengeService;
    private final TwoFactorService twoFactorService;
    private final OAuthTwoFactorChallenge oauthTwoFactorChallenge;
    private final DesktopSessionService desktopSessionService;

    /**
     * Ce que lit la personne qui arrive par GitHub ou Google sans compte TaskForce, avec l'adresse que le fournisseur
     * donne : un fournisseur ne crée jamais de compte. Keycloak dit la même phrase quand il ne trouve aucun compte à cette
     * adresse (thème {@code taskforce}, {@code federatedIdentityUnavailableMessage}).
     */
    public static String noAccount(String email) {
        return "No TaskForce account uses " + email + " yet. "
            + "Create an account with this address, then sign in with GitHub or Google.";
    }

    /** Après un refus de connexion externe, ce qui aide ensuite : créer un compte, ou choisir un mot de passe. */
    public static final String NEXT_REGISTER = "SIGN_IN_NEXT_REGISTER";
    public static final String NEXT_RESET = "SIGN_IN_NEXT_RESET";

    /** Un compte qu'il reste à finir par « Forgot password? », qui prouve l'adresse puis le finit ({@link #resetPassword}). */
    static final String FINISH_BY_RESET = "Your account needs one more step. Reset your password to finish setting it up.";

    /** La suite qu'un refus propose, pour la réponse de l'API ({@code data.next}) ; {@code null} s'il n'en propose aucune. */
    public static AuthResponse nextStepOf(BusinessException refusal) {
        String next = NEXT_REGISTER.equals(refusal.getErrorCode()) ? "register"
            : NEXT_RESET.equals(refusal.getErrorCode()) ? "reset" : null;
        return next == null ? null : AuthResponse.builder().tokenType(null).next(next).build();
    }

    /** Ce que Keycloak refuse dans un prénom ou un nom. */
    private static final Pattern NOT_IN_A_NAME = Pattern.compile("[<>&\"$%!#?§,;:*~/\\\\|^=\\[\\]{}()\\p{Cntrl}]");

    // Miroir du délai de grâce (GdprService) : expose la date de PURGE dans la réponse d'auth.
    @Value("${taskforce.account.deletion-grace-days:30}")
    private int graceDays;

    // Vérification de l'adresse à l'inscription, par un code envoyé par e-mail. Une instance sans SMTP
    // (auto-hébergement) la coupe : le compte est prêt tout de suite, sans preuve que l'adresse appartient à la
    // personne. Vrai par défaut, la prod et le dev gardent la vérification.
    @Value("${taskforce.signup.email-verification:true}")
    private boolean signupEmailVerification = true;

    @jakarta.annotation.PostConstruct
    void warnWhenSignupIsNotVerified() {
        if (!signupEmailVerification) {
            log.warn("Inscription sans vérification d'e-mail (SIGNUP_EMAIL_VERIFICATION=false) : quiconque joint "
                + "l'instance peut créer un compte avec n'importe quelle adresse, y compris une adresse invitée. "
                + "À réserver à un réseau privé, ou configurer un SMTP.");
        }
    }

    /**
     * Inscription, première étape : un code part vers l'adresse. Aucun compte n'existe avant la seconde étape, ni ici ni
     * dans Keycloak : {@link #verifyOtpAndCompleteRegistration} le crée pour la personne qui tape le code. Recommencer
     * est permis jusque-là, et le nouveau code remplace l'ancien.
     *
     * <p>Aucun choix de forfait : TaskForce est libre (ADR-016). Sur une instance sans vérification d'e-mail, le compte
     * est créé tout de suite.</p>
     */
    public RegisterResponse register(RegisterRequest request) {
        log.info("Tentative d'inscription pour : {}", LogSafe.of(request.getEmail()));

        // Vérification humaine AVANT tout travail : le but est d'éviter qu'un automate ne déclenche
        // en volume la création Keycloak et l'envoi de courriels. La contrôler après aurait laissé
        // passer précisément ce qu'elle protège.
        String refus = humanChallengeService.verify(request.getChallengeToken());
        if (refus != null) {
            throw new RuntimeException(refus);
        }

        // Une seule demande à la fois pour cette adresse : sans code à envoyer, le compte est créé dans celle-ci.
        otpService.lockAddress(request.getEmail());
        Optional<UserRepresentation> unconfirmed = requireFreeAddress(request.getEmail());

        // Instance sans vérification d'e-mail (pas de SMTP) : aucun code à envoyer, le compte est prêt.
        if (!signupEmailVerification) {
            if (unconfirmed.isPresent()) {
                // Un compte qu'une inscription peut remplacer prend ce qui vient d'être saisi, et rien de ce qu'il avait :
                // un lien vers GitHub ou Google n'ouvre pas un compte que son fournisseur n'a pas pu créer.
                String keycloakId = unconfirmed.get().getId();
                keycloakService.removeIdentityLinks(keycloakId);
                keycloakService.updatePassword(keycloakId, request.getPassword());
                keycloakService.updateUserNames(keycloakId, request.getFirstName(), request.getLastName());
                keycloakService.verifyEmail(keycloakId);
                openAccount(keycloakId, request.getEmail(), request.getFirstName(), request.getLastName());
            } else {
                createAccount(request.getEmail(), request.getPassword(), request.getFirstName(), request.getLastName());
            }
            log.info("Inscription sans vérification d'e-mail pour : {}", LogSafe.of(request.getEmail()));
            return RegisterResponse.builder()
                .message("Account created. You can now sign in.")
                .email(request.getEmail())
                .otpSent(false)
                .build();
        }

        otpService.generateAndSendOtp(
            request.getEmail(), request.getFirstName(), OtpType.EMAIL_VERIFICATION, null, null);

        log.info("Inscription commencée pour : {}. Code envoyé.", LogSafe.of(request.getEmail()));

        return RegisterResponse.builder()
            .message("A verification code has been sent to your email address")
            .email(request.getEmail())
            .otpSent(true)
            .otpExpiresInMinutes(15)
            .build();
    }

    /**
     * Inscription, seconde étape : le code prouve l'adresse, et la personne qui le tape choisit le mot de passe et le nom
     * du compte. Elle se connecte ensuite.
     */
    public VerifyOtpResponse verifyOtpAndCompleteRegistration(VerifyOtpRequest request) {
        log.info("Vérification OTP pour : {}", LogSafe.of(request.getEmail()));

        otpService.verifyOtp(request.getEmail(), request.getOtpCode(), OtpType.EMAIL_VERIFICATION);

        // Un compte qu'une inscription peut remplacer laisse sa place : celui qui vient de prouver l'adresse repart d'un
        // compte neuf.
        requireFreeAddress(request.getEmail())
            .ifPresent(unconfirmed -> keycloakService.deleteUser(unconfirmed.getId()));
        createAccount(request.getEmail(), request.getPassword(), request.getFirstName(), request.getLastName());

        // Depuis la migration OIDC : plus d'auto-login (Keycloak ne peut émettre un token sans
        // mot de passe, absent à ce stade). Le compte est prêt ; le front redirige vers /login.
        return VerifyOtpResponse.builder()
            .verified(true)
            .message("Email verified. You can now sign in.")
            .authData(null)
            .build();
    }

    /**
     * Connexion d'un utilisateur
     * 1. Authentifie via Keycloak (vérification email/password)
     * 2. Récupère l'utilisateur de notre DB
     * 3. Génère les tokens JWT
     */
    public AuthResponse login(LoginRequest request) {
        log.info("Tentative de connexion pour : {}", LogSafe.of(request.getEmail()));

        // Authentifier l'utilisateur via Keycloak (vérifie email + password) et récupérer les
        // tokens OIDC RS256 émis par Keycloak (plus de token custom HS512).
        KeycloakTokenResponse kcToken;
        try {
            kcToken = keycloakAuthService.authenticate(
                request.getEmail(),
                request.getPassword()
            );

            log.info("Authentification Keycloak réussie pour : {}", LogSafe.of(request.getEmail()));
        } catch (KeycloakAuthService.AccountNotReady e) {
            throw new BusinessException(whatIsMissing(keycloakService.getUserByEmail(request.getEmail())));
        } catch (RuntimeException e) {
            log.error("Échec d'authentification Keycloak pour {} : {}", LogSafe.of(request.getEmail()), LogSafe.of(e.getMessage()));
            throw new RuntimeException("Invalid email or password");
        }

        // Récupérer l'utilisateur depuis Keycloak
        UserRepresentation keycloakUser = keycloakService.getUserByEmail(request.getEmail());

        if (!keycloakUser.isEmailVerified()) {
            throw new BusinessException(whatIsMissing(keycloakUser));
        }

        // Un compte de Keycloak que TaskForce ne connaît pas encore. Quand un courrier peut partir, son mot de passe ne
        // suffit pas : il a pu être posé par quelqu'un d'autre avant que l'adresse ne soit confirmée. « Forgot password? »
        // prouve l'adresse, puis finit le compte en ne gardant que le nouveau mot de passe. Sans courrier, l'administrateur
        // qui l'a préparé répond de l'adresse, et le compte s'ouvre par son mot de passe.
        KeycloakTokenResponse thisSignIn = kcToken;
        User user = findOrReserve(keycloakUser.getEmail(),
                () -> findAccount(keycloakUser.getId(), keycloakUser.getEmail()))
            .orElseGet(() -> {
                if (emailService.isEnabled()) {
                    throw new BusinessException(NEXT_RESET, FINISH_BY_RESET);
                }
                User saved = adopt(keycloakUser);
                keepOnlyThisSignIn(keycloakUser.getId(), thisSignIn);
                return saved;
            });

        if (!user.getIsActive()) {
            throw new RuntimeException("This account is disabled");
        }

        // 2FA géré par l'app : le mot de passe est bon. Si le 2FA est actif, on exige un code TOTP
        // AVANT d'émettre le moindre token. Le backend (client confidentiel) étant le seul chemin
        // d'authentification, l'imposer ici suffit.
        if (twoFactorService.isEnabled(user.getId())) {
            String totp = request.getTotp();
            if (totp == null || totp.isBlank()) {
                log.info("2FA requis pour : {}", LogSafe.of(request.getEmail()));
                return AuthResponse.builder().twoFactorRequired(true).build();
            }
            twoFactorService.verifyOrThrow(user.getId(), totp);
        }

        log.info("Connexion réussie pour : {}", LogSafe.of(request.getEmail()));
        return openSession(user, kcToken, keycloakUser.getFirstName(), keycloakUser.getLastName());
    }

    /**
     * Un compte de Keycloak que TaskForce ne connaissait pas s'ouvre par son mot de passe, qui reste. Ses liens vers GitHub
     * ou Google partent, et ses autres sessions se ferment : seule reste celle de cette connexion. Si son jeton ne la nomme
     * pas, toutes se ferment, et la personne se reconnecte quand ce jeton expire.
     */
    /** Le compte TaskForce d'un compte de Keycloak qu'il ne connaissait pas : le seul endroit qui en crée un ainsi. */
    private User adopt(UserRepresentation keycloakUser) {
        log.info("Compte de Keycloak {} repris dans TaskForce", LogSafe.of(keycloakUser.getEmail()));
        return userRepository.save(User.builder()
            .keycloakId(keycloakUser.getId())
            .email(keycloakUser.getEmail())
            .isActive(true)
            .displayName(buildDisplayName(keycloakUser.getFirstName(), keycloakUser.getLastName()))
            .build());
    }

    private void keepOnlyThisSignIn(String keycloakId, KeycloakTokenResponse kcToken) {
        keycloakService.removeIdentityLinks(keycloakId);
        String session = claimOrNull(kcToken.getAccessToken(), "sid");
        if (session == null || session.isBlank()) {
            keycloakService.logoutUser(keycloakId);
        } else {
            keycloakService.closeOtherSessions(keycloakId, session);
        }
    }

    /**
     * Renvoie un code d'inscription, à une adresse qui en a déjà reçu un.
     */
    public RegisterResponse resendOtp(String email) {
        log.info("Renvoi du code OTP pour : {}", LogSafe.of(email));

        requireFreeAddress(email);
        if (!otpService.hasSent(email, OtpType.EMAIL_VERIFICATION)) {
            throw new BusinessException("No sign-up is in progress for this address. Please sign up again.");
        }

        otpService.generateAndSendOtp(email, null, OtpType.EMAIL_VERIFICATION, null, null);

        return RegisterResponse.builder()
            .message("A new verification code has been sent")
            .email(email)
            .otpSent(true)
            .otpExpiresInMinutes(15)
            .build();
    }

    /**
     * Refuse l'adresse d'un compte. Rend, s'il y en a un, le compte Keycloak qu'une inscription peut remplacer
     * ({@link #replaceable}) : une inscription d'une ancienne version, ou un compte préparé par un administrateur.
     */
    private Optional<UserRepresentation> requireFreeAddress(String email) {
        if (userRepository.existsByEmail(email.toLowerCase(Locale.ROOT))) {
            throw new RuntimeException("This email is already in use. Please sign in.");
        }
        if (!keycloakService.emailExists(email)) {
            return Optional.empty();
        }
        UserRepresentation account = keycloakService.getUserByEmail(email);
        if (!replaceable(account)) {
            throw new RuntimeException(Boolean.TRUE.equals(account.isEmailVerified())
                // Un compte confirmé peut n'avoir aucun mot de passe : « mot de passe oublié » lui en donne un.
                ? "This email is already verified. Sign in, or use Forgot password? to choose a password."
                : "This email is already in use. Please sign in.");
        }
        return Optional.of(account);
    }

    /**
     * Un compte Keycloak qu'une inscription peut remplacer : sans adresse confirmée, que personne n'a encore utilisé dans
     * TaskForce, actif, et qui n'est pas relié à un annuaire. Désactiver un compte ou le relier à un annuaire est une
     * décision d'administrateur : une inscription ne la défait pas.
     */
    private boolean replaceable(UserRepresentation account) {
        return !Boolean.TRUE.equals(account.isEmailVerified())
            && Boolean.TRUE.equals(account.isEnabled())
            && account.getFederationLink() == null
            && !userRepository.existsByKeycloakId(account.getId());
    }

    /**
     * Ce qu'il reste à faire sur un compte qui n'est pas prêt. Ne se dit qu'à qui tient le compte : son mot de passe, ou
     * une identité GitHub ou Google déjà liée à lui.
     */
    private BusinessException notReady(UserRepresentation account) {
        String next = replaceable(account) ? NEXT_REGISTER : emailService.isEnabled() ? NEXT_RESET : "BUSINESS_ERROR";
        return new BusinessException(next, whatIsMissing(account));
    }

    /** Le texte de {@link #notReady}, que la connexion par mot de passe dit aussi. */
    private String whatIsMissing(UserRepresentation account) {
        if (replaceable(account)) {
            return "Your email address isn't confirmed yet. Sign up with this address to confirm it.";
        }
        if (emailService.isEnabled()) {
            // « Mot de passe oublié » complète les noms et confirme l'adresse (resetPassword) : il finit le compte.
            return FINISH_BY_RESET;
        }
        // Sans courrier, un administrateur finit le compte dans la console. Un mot de passe suffit à un compte qui a ses
        // noms et une adresse confirmée ; sinon il lui faut aussi les régler (SELF_HOSTING.md).
        boolean onlyThePassword = !blank(account.getFirstName()) && !blank(account.getLastName())
            && Boolean.TRUE.equals(account.isEmailVerified());
        return onlyThePassword
            ? "Your account needs one more step. Ask an administrator to reset your password."
            : "Your account needs one more step. Ask an administrator to finish setting up your account.";
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }

    /** Crée un compte prêt à servir, dans Keycloak puis dans TaskForce. */
    private void createAccount(String email, String password, String firstName, String lastName) {
        String keycloakId = keycloakService.createUser(email, password, firstName, lastName);
        try {
            openAccount(keycloakId, email, firstName, lastName);
        } catch (RuntimeException e) {
            // La transaction revient en arrière, et le code reçu reste valable : l'adresse doit être libre pour le retaper.
            keycloakService.deleteUser(keycloakId);
            throw e;
        }
    }

    /** L'utilisateur dans TaskForce, son premier workspace, et l'e-mail de bienvenue si un SMTP est configuré. */
    private void openAccount(String keycloakId, String email, String firstName, String lastName) {
        User user = userRepository.save(User.builder()
            .keycloakId(keycloakId)
            .email(email.toLowerCase(Locale.ROOT)) // comme dans les jetons de Keycloak
            .isActive(true)
            .displayName(buildDisplayName(firstName, lastName))
            .build());
        log.info("Utilisateur créé dans la DB avec ID : {}", user.getId());

        workspaceService.createWorkspace(user, firstName);
        if (emailService.isEnabled()) {
            emailService.sendWelcomeEmail(email, firstName);
        }
    }

    /**
     * Demande de réinitialisation de mot de passe
     * 1. Vérifie que l'utilisateur existe
     * 2. Génère un code OTP
     * 3. Envoie l'email avec le code
     */
    public void forgotPassword(String email) {
        log.info("Demande de réinitialisation de mot de passe pour : {}", LogSafe.of(email));

        // Sans SMTP, le code ne peut pas partir : le dire, plutôt qu'une erreur d'envoi.
        if (!emailService.isEnabled()) {
            throw new BusinessException(
                "Password reset by email is not available on this instance: ask an administrator to reset your password");
        }

        // Vérifier que l'utilisateur existe dans Keycloak
        if (!keycloakService.emailExists(email)) {
            throw new RuntimeException("No account uses this email");
        }

        UserRepresentation keycloakUser = keycloakService.getUserByEmail(email);
        if (replaceable(keycloakUser)) {
            throw new RuntimeException("No account uses this email");
        }

        // Générer et envoyer le code OTP pour reset password
        // L'email sera envoyé automatiquement avec le template reset-password
        otpService.generateAndSendOtp(
            email,
            keycloakUser.getFirstName(),
            OtpType.PASSWORD_RESET,
            null,
            keycloakUser.getId()
        );

        log.info("Email de réinitialisation envoyé à : {}", LogSafe.of(email));
    }

    /**
     * Réinitialisation du mot de passe avec code OTP
     * 1. Vérifie le code OTP
     * 2. Complète un prénom ou un nom manquant, change le mot de passe dans Keycloak, confirme l'adresse et ferme les
     *    sessions ouvertes, ordinateurs compris : le compte est alors prêt, comme le dit la connexion qui envoie ici
     *    ({@link #whatIsMissing}). Un compte dont l'adresse n'était pas confirmée, ou que TaskForce ne connaissait pas, ne
     *    garde que le nouveau mot de passe : ses liens vers GitHub ou Google, ses passkeys et ses autres identifiants
     *    partent. Un compte que TaskForce ne connaissait pas y est ensuite repris : la connexion l'ouvre
     * 3. Invalide tous les OTP en attente
     */
    public void resetPassword(String email, String otpCode, String newPassword) {
        log.info("Tentative de réinitialisation de mot de passe pour : {}", LogSafe.of(email));

        otpService.verifyOtp(email, otpCode, OtpType.PASSWORD_RESET);

        // Récupérer l'utilisateur Keycloak
        UserRepresentation keycloakUser = keycloakService.getUserByEmail(email);
        String address = keycloakUser.getEmail() != null ? keycloakUser.getEmail() : email;
        Optional<User> known = findOrReserve(address, () -> findAccount(keycloakUser.getId(), address));
        boolean unconfirmed = !Boolean.TRUE.equals(keycloakUser.isEmailVerified());
        completeNames(keycloakUser, email);

        // Changer le mot de passe dans Keycloak
        keycloakService.updatePassword(keycloakUser.getId(), newPassword);
        if (unconfirmed || known.isEmpty()) {
            keycloakService.removeIdentityLinks(keycloakUser.getId());
            keycloakService.removeOtherCredentials(keycloakUser.getId());
        }
        keycloakService.verifyEmail(keycloakUser.getId());
        keycloakService.logoutUser(keycloakUser.getId());
        known.ifPresentOrElse(user -> {
            desktopSessionService.revokeAll(user.getId());
            if (unconfirmed && user.getPasskeyHandle() != null) {
                userRepository.deletePasskeys(user.getPasskeyHandle());
            }
        }, () -> adopt(keycloakUser));

        // Invalider tous les OTP en attente pour cet email
        otpService.invalidateAllPendingOtps(email);

        log.info("Mot de passe réinitialisé avec succès pour : {}", LogSafe.of(email));
    }

    /**
     * Keycloak n'ouvre pas la session d'un compte sans prénom ou sans nom. Celui qui manque est complété : le prénom par
     * le début de l'adresse, le nom par un tiret. La personne les change ensuite dans son profil.
     */
    private void completeNames(UserRepresentation account, String email) {
        boolean noFirstName = blank(account.getFirstName());
        boolean noLastName = blank(account.getLastName());
        if (!noFirstName && !noLastName) {
            return;
        }
        String address = account.getEmail() != null ? account.getEmail() : email;
        String start = NOT_IN_A_NAME.matcher(address.substring(0, Math.max(address.indexOf('@'), 0))).replaceAll("").trim();
        keycloakService.updateUserNames(account.getId(),
            noFirstName ? (start.isEmpty() ? "-" : start) : null,
            noLastName ? "-" : null);
    }

    /**
     * Rafraîchit l'access token via le <b>refresh token Keycloak</b> (rotation gérée par l'IdP).
     * L'utilisateur est identifié à partir du claim {@code email} du nouvel access token.
     */
    public AuthResponse refreshToken(String refreshTokenValue) {
        log.info("Tentative de rafraîchissement du token via Keycloak");

        KeycloakTokenResponse kcToken = keycloakAuthService.refreshToken(refreshTokenValue);

        String email = extractClaim(kcToken.getAccessToken(), "email");
        User user = userRepository.findByEmail(email)
            .orElseThrow(() -> new RuntimeException("User not found"));

        if (!user.getIsActive()) {
            throw new RuntimeException("This account is disabled");
        }

        log.info("Token rafraîchi pour : {}", user.getEmail());
        return buildAuthResponse(user, kcToken,
            extractClaim(kcToken.getAccessToken(), "given_name"),
            extractClaim(kcToken.getAccessToken(), "family_name"));
    }

    /**
     * Déconnexion : invalide toutes les sessions Keycloak de l'utilisateur (révocation côté IdP
     * des access + refresh tokens). L'utilisateur est identifié via le claim {@code email} de
     * l'access token (best-effort : un échec ne bloque pas la déconnexion côté client).
     */
    public void logout(String accessToken) {
        log.info("Déconnexion en cours");
        try {
            String email = extractClaim(accessToken, "email");
            User user = userRepository.findByEmail(email).orElse(null);
            if (user != null && user.getKeycloakId() != null) {
                keycloakService.logoutUser(user.getKeycloakId());
                log.info("Sessions Keycloak révoquées pour userId : {}", user.getId());
            }
        } catch (Exception e) {
            log.warn("Déconnexion : révocation Keycloak impossible ({})", e.getMessage());
        }
    }

    /**
     * Le compte que rend {@code search}. Vide, la personne entre pour la première fois, et l'adresse lui est réservée le
     * temps de créer son compte : une inscription qui finit au même moment créerait le même.
     */
    private Optional<User> findOrReserve(String email, Supplier<Optional<User>> search) {
        Optional<User> account = search.get();
        if (account.isEmpty()) {
            otpService.lockAddress(email);
            account = search.get(); // peut-être créé juste avant la réservation
        }
        return account;
    }

    /**
     * Le compte de cette identité Keycloak. Keycloak écrit l'adresse en minuscules dans ses jetons, et chaque requête
     * retrouve la personne par cette adresse : un compte gardé avec des majuscules prend la même écriture.
     */
    private Optional<User> findAccount(String keycloakId, String email) {
        Optional<User> account = userRepository.findByKeycloakId(keycloakId);
        account.filter(user -> user.getEmail().equalsIgnoreCase(email)).ifPresent(user -> user.setEmail(email));
        return account;
    }

    /**
     * Finalise une connexion via un fournisseur externe (GitHub, Google).
     *
     * <p>Appelée après que {@code OAuthLoginService} a échangé le code contre des jetons et lu le
     * profil. Keycloak a déjà authentifié la personne ; il reste à trouver son compte <b>chez nous</b>.</p>
     *
     * <h3>Un fournisseur ne crée jamais de compte</h3>
     * On s'inscrit par son adresse et un code ({@link #register}). GitHub ou Google ouvrent ensuite ce compte, une fois
     * reliés à lui dans Keycloak, qui demande d'abord le mot de passe de ce compte, dans le navigateur qui veut le lien.
     * Une identité que TaskForce ne connaît pas est refusée ({@link #noAccount}) : aucun compte
     * n'est créé et aucun jeton n'est rendu. Un compte connu ne s'ouvre que si Keycloak dit son adresse confirmée.
     *
     * <h3>Résolution par adresse, et pourquoi</h3>
     * On cherche l'utilisateur par son <b>adresse</b>, pas par son identifiant Keycloak : quelqu'un
     * qui s'est inscrit par mot de passe puis revient par GitHub doit retrouver son compte. Keycloak rattache l'identité
     * GitHub ou Google au compte de même adresse, une fois ce lien confirmé : la session qui arrive ici porte ce compte.
     */
    @Transactional
    public AuthResponse completeOAuthLogin(Map<String, Object> profil, Map<String, Object> jetons) {
        String email     = str(profil.get("email"));
        String firstName = str(profil.get("given_name"));
        String lastName  = str(profil.get("family_name"));
        String keycloakId = str(profil.get("sub"));
        // Photo de profil du fournisseur. Keycloak ne l'expose dans le `userinfo` que si un mapper
        // d'attribut recopie l'avatar en claim `picture` (config IdP, cf. ops/kc-setup.sh). Absente,
        // l'avatar généré côté front (identicon déterministe) prend le relais : personne sans photo.
        String picture = str(profil.get("picture"));

        if (email == null || email.isBlank()) {
            // Un compte GitHub peut n'exposer aucune adresse publique. Sans adresse, aucun compte ne se
            // retrouve : mieux vaut le dire.
            throw new RuntimeException(
                "Your external account doesn't share an email address. "
                + "Make it visible at the provider, or sign up with email and password.");
        }

        User user = userRepository.findByEmail(email).or(() -> findAccount(keycloakId, email))
            .orElseThrow(() -> {
                log.info("Connexion externe refusée : aucun compte TaskForce à cette adresse");
                return new BusinessException(NEXT_REGISTER, noAccount(email));
            });

        // Seul un compte dont Keycloak dit l'adresse confirmée s'ouvre.
        Object verifiedClaim = profil.get("email_verified");
        if (!Boolean.TRUE.equals(verifiedClaim) && !"true".equalsIgnoreCase(str(verifiedClaim))) {
            throw notReady(keycloakService.getUserById(keycloakId));
        }

        if (!user.getIsActive()) {
            throw new RuntimeException("This account is disabled");
        }

        // Rattrapage : un compte créé par mot de passe (donc sans photo) qui se connecte ensuite par
        // GitHub/Google récupère sa photo de profil. On n'écrase jamais un avatar déjà défini — une
        // photo importée par la personne l'emporte sur celle du fournisseur.
        if ((user.getAvatarUrl() == null || user.getAvatarUrl().isBlank())
                && picture != null && !picture.isBlank()) {
            user.setAvatarUrl(picture);
            userRepository.save(user);
        }

        KeycloakTokenResponse kcToken = KeycloakTokenResponse.builder()
            .accessToken(str(jetons.get("access_token")))
            .refreshToken(str(jetons.get("refresh_token")))
            .tokenType("Bearer")
            .expiresIn(intOf(jetons.get("expires_in")))
            .refreshExpiresIn(intOf(jetons.get("refresh_expires_in")))
            .build();

        // 2FA actif : le code d'autorisation du fournisseur est déjà consommé, impossible de le rejouer après
        // la saisie du code. Les jetons sont scellés dans un défi illisible côté navigateur, et la session
        // n'est délivrée que par completeOAuthTwoFactor, une fois le code vérifié. Avant ce garde, une
        // connexion GitHub ou Google contournait le 2FA (OSS-1.1).
        if (twoFactorService.isEnabled(user.getId())) {
            log.info("2FA requis pour la connexion externe de : {}", email);
            String challenge = oauthTwoFactorChallenge.seal(new OAuthTwoFactorChallenge.Pending(
                user.getId(), kcToken.getAccessToken(), kcToken.getRefreshToken(),
                kcToken.getExpiresIn(), kcToken.getRefreshExpiresIn(), firstName, lastName));
            return AuthResponse.builder().twoFactorRequired(true).twoFactorChallenge(challenge).build();
        }

        log.info("Connexion externe réussie pour : {}", email);
        return openSession(user, kcToken, firstName, lastName);
    }

    /**
     * Connexion externe, étape du second facteur : ouvre le défi scellé par {@link #completeOAuthLogin},
     * vérifie le code TOTP, puis délivre la session.
     */
    @Transactional
    public AuthResponse completeOAuthTwoFactor(String challenge, String totp) {
        OAuthTwoFactorChallenge.Pending pending = oauthTwoFactorChallenge.open(challenge);
        User user = userRepository.findById(pending.userId())
            .orElseThrow(() -> new BusinessException("This sign-in has expired. Please sign in again."));
        if (!Boolean.TRUE.equals(user.getIsActive())) {
            throw new BusinessException("This account is disabled.");
        }
        if (totp == null || totp.isBlank()) {
            throw new BusinessException("Enter the code from your authenticator app.");
        }
        twoFactorService.verifyOrThrow(user.getId(), totp);

        KeycloakTokenResponse kcToken = KeycloakTokenResponse.builder()
            .accessToken(pending.accessToken())
            .refreshToken(pending.refreshToken())
            .tokenType("Bearer")
            .expiresIn(pending.expiresIn())
            .refreshExpiresIn(pending.refreshExpiresIn())
            .build();

        log.info("Connexion externe réussie après 2FA pour : {}", user.getEmail());
        return openSession(user, kcToken, pending.firstName(), pending.lastName());
    }

    /**
     * Connexion par passkey, vérifiée par {@code PasskeyService} : la passkey vaut deux facteurs (l'appareil et le geste
     * de la personne, empreinte ou code de l'appareil), aucun code n'est demandé en plus. Keycloak ouvre la session par
     * l'échange de jetons du backend ({@link KeycloakAuthService#impersonate}).
     */
    @Transactional
    public AuthResponse completePasskeyLogin(Long userId) {
        User user = userRepository.findById(userId)
            .orElseThrow(() -> new BusinessException("This passkey couldn't sign you in"));
        if (!Boolean.TRUE.equals(user.getIsActive())) {
            throw new BusinessException("This account is disabled.");
        }
        KeycloakTokenResponse kcToken;
        try {
            kcToken = keycloakAuthService.impersonate(user.getKeycloakId());
        } catch (RuntimeException e) {
            // Keycloak sans l'échange de jetons (keycloak/scripts/passkey-sessions.sh) ou injoignable.
            log.error("Session refusée après une passkey valide pour l'utilisateur {} : {}", user.getId(), e.getMessage());
            throw new BusinessException("Signing in with a passkey isn't available right now. Use your password.");
        }

        String firstName = null;
        String lastName = null;
        try {
            UserRepresentation kcUser = keycloakService.getUserById(user.getKeycloakId());
            firstName = kcUser.getFirstName();
            lastName = kcUser.getLastName();
        } catch (RuntimeException e) {
            log.warn("Nom du compte {} illisible après une passkey : {}", user.getId(), e.getMessage());
        }

        log.info("Connexion par passkey réussie pour l'utilisateur {}", user.getId());
        return openSession(user, kcToken, firstName, lastName);
    }

    private static String str(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    private static Integer intOf(Object value) {
        if (value instanceof Number n) {
            return n.intValue();
        }
        return null;
    }

    /**
     * La personne est entrée, de quelque façon que ce soit : sa session, et un espace de travail si elle n'en a aucun
     * (un compte préparé dans Keycloak, un dernier espace supprimé).
     */
    private AuthResponse openSession(User user, KeycloakTokenResponse kcToken, String firstName, String lastName) {
        workspaceService.ensureWorkspace(user, firstName);
        auditService.record(null, user.getId(), AuditService.USER_LOGIN);
        return buildAuthResponse(user, kcToken, firstName, lastName);
    }

    /** Construit la réponse d'authentification à partir des tokens Keycloak + du profil DB. */
    private AuthResponse buildAuthResponse(User user, KeycloakTokenResponse kcToken,
                                           String firstName, String lastName) {
        LocalDateTime purgeAt = user.getDeletionScheduledAt() == null
            ? null
            : user.getDeletionScheduledAt().plusDays(graceDays);
        UserResponse userResponse = UserResponse.builder()
            .id(user.getId())
            .keycloakId(user.getKeycloakId())
            .email(user.getEmail())
            .firstName(firstName)
            .lastName(lastName)
            .displayName(user.getDisplayName())
            .avatarUrl(user.getAvatarUrl())
            .jobTitle(user.getJobTitle())
            .onboardingCompleted(user.getOnboardingCompleted())
            .isActive(user.getIsActive())
            .createdAt(user.getCreatedAt())
            .scheduledPurgeAt(purgeAt)
            .build();

        return AuthResponse.builder()
            .accessToken(kcToken.getAccessToken())
            .refreshToken(kcToken.getRefreshToken())
            .tokenType(kcToken.getTokenType() != null ? kcToken.getTokenType() : "Bearer")
            .expiresIn((long) kcToken.getExpiresIn())
            .user(userResponse)
            .build();
    }

    /** Un claim (string) d'un jeton de Keycloak, ou {@code null} s'il manque ou si le jeton ne se lit pas. */
    private static String claimOrNull(String jwt, String claim) {
        try {
            return JWTParser.parse(jwt).getJWTClaimsSet().getStringClaim(claim);
        } catch (ParseException | RuntimeException e) {
            return null;
        }
    }

    /** Lit un claim (string) d'un JWT <b>sans vérifier la signature</b> (le token vient de Keycloak). */
    private String extractClaim(String jwt, String claim) {
        try {
            return JWTParser.parse(jwt).getJWTClaimsSet().getStringClaim(claim);
        } catch (ParseException e) {
            throw new RuntimeException("Invalid token");
        }
    }

    private String buildDisplayName(String firstName, String lastName) {
        String fn = (firstName != null && !firstName.isBlank()) ? firstName.trim() : "";
        String ln = (lastName != null && !lastName.isBlank()) ? lastName.trim() : "";
        if (!fn.isEmpty() && !ln.isEmpty()) return fn + " " + ln;
        if (!fn.isEmpty()) return fn;
        if (!ln.isEmpty()) return ln;
        return null;
    }
}
