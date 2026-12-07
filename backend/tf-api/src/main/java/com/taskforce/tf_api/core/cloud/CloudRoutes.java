package com.taskforce.tf_api.core.cloud;

import java.util.List;

/**
 * Les routes du service en ligne (profil {@code cloud}) : ce qui doit rester en ligne quand le travail se fait dans l'app
 * desktop (le CEO, 06/12/2026). Les comptes et la connexion de l'app y vivent ; le reste du backend (espaces, projets,
 * IA, agents, Brain OS) n'y répond pas. Une liste blanche plutôt que des profils sur chaque contrôleur : une route
 * oubliée y est fermée, jamais ouverte.
 */
public final class CloudRoutes {

    /** Préfixes ouverts : chaque entrée finit par une barre, pour qu'un préfixe ne déborde pas sur un voisin. */
    static final List<String> OPEN_PREFIXES = List.of(
        // Connexion, inscription, codes, mot de passe, renouvellement, déconnexion, GitHub et Google, passkeys, et la
        // session de l'app desktop (jeton, relecture, révocation).
        "/api/auth/",
        // Le compte : profil, double authentification, passkeys, ordinateurs connectés à l'app desktop.
        "/api/users/me/",
        // Export, suppression et restauration du compte (RGPD).
        "/api/gdpr/"
    );

    /** Routes ouvertes une à une. */
    static final List<String> OPEN_PATHS = List.of(
        "/api/users/me",
        // Erreurs du navigateur, journalisées par le backend.
        "/api/logs",
        // Le document de métadonnées client des connexions MCP de l'app desktop, que les éditeurs lisent à cette adresse
        // (application-desktop.yml, integrations.mcp.oauth.cimd-url).
        "/api/mcp/oauth/desktop-client.json",
        // Sondes des conteneurs.
        "/livez",
        "/readyz"
    );

    /** Fermées même sous un préfixe ouvert : elles n'ont rien à faire en ligne sans webapp. */
    static final List<String> CLOSED_PREFIXES = List.of(
        // La copie entre la webapp et l'app desktop : plus aucun espace n'est gardé en ligne.
        "/api/auth/desktop/transfer/",
        // Les jetons personnels, qui ouvrent l'API des espaces aux agents.
        "/api/users/me/tokens"
    );

    private CloudRoutes() {
    }

    /** La route est servie par le service en ligne. */
    public static boolean isOpen(String path) {
        if (path == null || path.isEmpty() || path.contains("..")) {
            return false;
        }
        if (CLOSED_PREFIXES.stream().anyMatch(path::startsWith)) {
            return false;
        }
        return OPEN_PATHS.contains(path) || OPEN_PREFIXES.stream().anyMatch(path::startsWith);
    }
}
