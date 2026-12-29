package com.taskforce.tf_api.core.dto.response;

import java.util.List;

/**
 * Le catalogue d'intégrations d'un workspace, tel qu'une personne le voit, groupé par catégorie, avec pour chaque
 * outil l'état de la connexion qu'elle utilise (la sienne, ou celle que l'espace partage).
 */
public record IntegrationCatalogResponse(
    int total,
    int connected,
    List<CategoryGroup> categories
) {
    public record CategoryGroup(String category, String label, List<ConnectorView> tools) {}

    /**
     * L'étape de l'administrateur d'un outil : la phrase à lui envoyer, le lien de sa page, et l'adresse de retour que
     * la phrase demande d'enregistrer chez l'éditeur (nulle quand elle n'en demande pas) : le formulaire de
     * l'application de l'entreprise la donne à part, entière, avec un bouton qui la copie (R161).
     */
    public record AdminStep(String text, String link, boolean required, String redirectUri) {}

    /** La clé guidée d'un outil : où la créer. */
    public record KeyGuide(String hint, String link) {}

    /**
     * Un outil du catalogue enrichi de l'état de la connexion de la personne (séance n°22, R154).
     *
     * @param state       {@code CONNECTED}, {@code NEEDS_RECONNECT}, {@code WAITING_FOR_ADMIN}, {@code NEEDS_SETUP}
     *                    (l'étape de l'administrateur revient à la personne, propriétaire ou administrateur) ou
     *                    {@code NOT_CONNECTED}
     * @param accountLabel le compte chez l'éditeur (« Connected as ... ») ; nul quand l'éditeur ne le dit pas
     * @param scope       {@code PERSONAL} (sa connexion) ou {@code WORKSPACE} (partagée) ; nul sans connexion
     * @param connection  le chemin de connexion du préréglage ; nul pour une native
     * @param companyApp  l'application de l'entreprise est saisie pour cet outil
     * @param writeChoice l'éditeur sépare la lecture de l'écriture : la personne peut n'accorder que la lecture
     * @param blocked     pourquoi l'éditeur ferme la porte aujourd'hui ; nul sinon
     * @param tried       l'outil a été essayé de bout en bout (faux sur une instance d'essai qui montre les autres)
     * @param live        le second accès d'une native : le préréglage MCP du même outil, par lequel Cortex le lit en
     *                    direct avec la connexion de chaque personne ; nul pour les autres (une carte par outil)
     */
    public record ConnectorView(
        String key,
        String name,
        String category,
        String authType,
        boolean connected,
        List<ConnectorField> fields,
        List<String> capabilities,
        String description,
        String docsUrl,
        String setupHint,
        String websiteUrl,
        /** URL du serveur MCP hébergé officiel, préremplie (modifiable) dans le dialogue de connexion. */
        String mcpSuggestedUrl,
        String state,
        String accountLabel,
        String scope,
        String connection,
        AdminStep admin,
        KeyGuide apiKey,
        boolean companyApp,
        boolean writeChoice,
        String blocked,
        boolean tried,
        ConnectorView live,
        /** La connexion est celle de la personne qui lit : à la reconnexion, son partage avec l'espace se propose coché. */
        boolean yours,
        /** La connexion écrivait : à la reconnexion, l'écriture se propose, jamais cochée. */
        boolean writes
    ) {
        /** Une fiche sans connexion à reconnecter. */
        public ConnectorView(String key, String name, String category, String authType, boolean connected,
                             List<ConnectorField> fields, List<String> capabilities, String description,
                             String docsUrl, String setupHint, String websiteUrl, String mcpSuggestedUrl, String state,
                             String accountLabel, String scope, String connection, AdminStep admin, KeyGuide apiKey,
                             boolean companyApp, boolean writeChoice, String blocked, boolean tried, ConnectorView live) {
            this(key, name, category, authType, connected, fields, capabilities, description, docsUrl, setupHint,
                websiteUrl, mcpSuggestedUrl, state, accountLabel, scope, connection, admin, apiKey, companyApp,
                writeChoice, blocked, tried, live, false, false);
        }

        /** Une fiche sans second accès. */
        public ConnectorView(String key, String name, String category, String authType, boolean connected,
                             List<ConnectorField> fields, List<String> capabilities, String description,
                             String docsUrl, String setupHint, String websiteUrl, String mcpSuggestedUrl, String state,
                             String accountLabel, String scope, String connection, AdminStep admin, KeyGuide apiKey,
                             boolean companyApp, boolean writeChoice, String blocked, boolean tried) {
            this(key, name, category, authType, connected, fields, capabilities, description, docsUrl, setupHint,
                websiteUrl, mcpSuggestedUrl, state, accountLabel, scope, connection, admin, apiKey, companyApp,
                writeChoice, blocked, tried, null, false, false);
        }

        /** Une fiche sans connexion MCP (natives, essais) : non connectée, sans chemin. */
        public ConnectorView(String key, String name, String category, String authType, boolean connected,
                             List<ConnectorField> fields, List<String> capabilities, String description,
                             String docsUrl, String setupHint, String websiteUrl, String mcpSuggestedUrl) {
            this(key, name, category, authType, connected, fields, capabilities, description, docsUrl, setupHint,
                websiteUrl, mcpSuggestedUrl, connected ? "CONNECTED" : "NOT_CONNECTED", null, null, null, null, null,
                false, false, null, true, null, false, false);
        }
    }
}
