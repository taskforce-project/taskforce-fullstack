package com.taskforce.tf_api.core.service.mcp;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.core.env.Environment;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.databind.JsonNode;
import com.taskforce.tf_api.core.model.ConnectorApp;
import com.taskforce.tf_api.core.model.McpOAuthRegistration;
import com.taskforce.tf_api.core.repository.ConnectorAppRepository;
import com.taskforce.tf_api.core.repository.McpOAuthRegistrationRepository;
import com.taskforce.tf_api.core.service.mcp.McpOAuthDiscovery.DiscoveredAuth;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.util.LogSafe;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Le client OAuth que TaskForce présente à un serveur d'autorisation, dans l'ordre de la norme MCP du 28/07/2026
 * (inscription du client) et de la séance n°22 (R154) :
 *
 * <ol>
 *   <li><b>un client enregistré d'avance</b>, chez l'émetteur épinglé seulement (celui que désigne le serveur officiel
 *       du préréglage, ou, pour un serveur que l'entreprise tient, celui épinglé sur son application) : celui de
 *       l'entreprise, quand son administrateur l'a saisi pour cet espace (chemin C, le plus précis), sinon le nôtre, lu
 *       dans les variables d'environnement {@code TF_MCP_<CLÉ>_CLIENT_ID} et {@code TF_MCP_<CLÉ>_CLIENT_SECRET}
 *       (chemin B ; jamais dans le dépôt) ;</li>
 *   <li><b>notre document de métadonnées</b> (CIMD) : son adresse HTTPS sert d'identifiant, quand le serveur
 *       l'annonce et que le document répond ; sur l'app desktop, quand l'adresse de retour est l'une de celles que liste
 *       son document, un fichier du site que le backend ne lit pas ;</li>
 *   <li><b>l'inscription dynamique</b> (DCR), dépréciée par la norme mais encore la plus répandue : une seule par
 *       émetteur et adresse de retour, gardée en base, avec {@code application_type} ;</li>
 *   <li>sinon {@link NoClient} : l'appelant dit à la personne l'étape de l'administrateur, ou la clé guidée.</li>
 * </ol>
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class McpClientRegistrar {

    /** D'où vient le client présenté au serveur. */
    public static final String COMPANY = "company";
    public static final String OURS = "ours";
    public static final String CIMD = "cimd";
    public static final String DCR = "dcr";

    /** Le client choisi : son identifiant, son secret (nul pour un client public) et sa provenance. */
    public record RegisteredClient(String clientId, String clientSecret, String source) {}

    /**
     * Aucun chemin d'inscription : ni client enregistré, ni CIMD, ni DCR, ou l'éditeur refuse l'inscription automatique.
     * L'appelant le dit à la personne (l'étape de l'administrateur) : ce n'est pas un échec de la transaction, qu'il ne
     * marque jamais pour l'annulation (R204 : « wasn't connected, and TaskForce can't tell why », 17/11/2026).
     */
    public static class NoClient extends BusinessException {
        public NoClient(String message) {
            super(ConnectFailure.NO_CLIENT, message);
        }
    }

    /** Un document CIMD vérifié reste valable cinq minutes : il n'est pas relu à chaque connexion. */
    private static final long CIMD_CHECK_TTL_MS = 5 * 60_000L;

    private final ConnectorAppRepository apps;
    private final McpOAuthRegistrationRepository registrations;
    private final McpOAuthClient client;
    private final McpOAuthSettings settings;
    private final Environment environment;

    private final Map<String, Long> cimdChecked = new ConcurrentHashMap<>();

    /**
     * Le client à présenter. {@code officialServer} : le serveur joint est le serveur officiel du préréglage, et son
     * émetteur est celui que le préréglage épingle ; l'application de l'entreprise, puis la nôtre, s'y présentent. Pour un
     * outil sans serveur officiel (un serveur que l'entreprise crée ou tient), seule l'application de l'entreprise se
     * présente, à l'émetteur épinglé sur elle ; tant qu'aucun ne l'est, à la connexion d'un propriétaire ou d'un
     * administrateur ({@code manager}), qui l'épingle en aboutissant ({@link #pinCompanyIssuer}). Tout autre émetteur passe
     * par CIMD ou l'inscription dynamique, sans secret de l'entreprise ni de TaskForce.
     */
    @Transactional(noRollbackFor = NoClient.class)
    public RegisteredClient clientFor(Long workspaceId, String connectorKey, DiscoveredAuth auth, String redirectUri,
                                      boolean officialServer, boolean manager) {
        // 1. Un client enregistré d'avance, chez l'émetteur épinglé seulement : celui de l'entreprise, puis le nôtre.
        ConnectorApp company = connectorKey == null ? null
            : apps.findByWorkspaceIdAndConnectorKey(workspaceId, connectorKey).orElse(null);
        if (officialServer) {
            if (company != null) {
                return new RegisteredClient(company.getClientId(), blankToNull(company.getClientSecret()), COMPANY);
            }
            RegisteredClient ours = ours(connectorKey);
            if (ours != null) return ours;
        } else if (company != null
                && (company.getIssuer() != null ? sameIssuer(company.getIssuer(), auth.issuer()) : manager)) {
            return new RegisteredClient(company.getClientId(), blankToNull(company.getClientSecret()), COMPANY);
        }
        // 2. Notre document de métadonnées, quand le serveur l'accepte et qu'il répond comme il faut.
        String cimd = settings.cimdUrl();
        if (auth.cimdSupported() && cimd != null && cimdServes(cimd, redirectUri)) {
            return new RegisteredClient(cimd, null, CIMD);
        }
        // 3. L'inscription dynamique, gardée par émetteur ; un éditeur qui la refuse mène à l'étape de l'administrateur.
        if (auth.registrationEndpoint() != null) return dynamic(auth, redirectUri);
        throw new NoClient("This tool doesn't let TaskForce register on its own: its admin has to set up an app.");
    }

    /**
     * Le client d'un outil servi par l'API de son éditeur (Google, Microsoft), qui n'offre ni CIMD ni inscription
     * dynamique : celui de l'entreprise, sinon le nôtre, lu dans {@code <préfixe>_CLIENT_ID} et
     * {@code <préfixe>_CLIENT_SECRET} ({@code TF_GOOGLE}, {@code TF_MICROSOFT} ; jamais dans le dépôt) ; sinon
     * {@link NoClient}.
     */
    @Transactional(readOnly = true, noRollbackFor = NoClient.class)
    public RegisteredClient clientForApi(Long workspaceId, String connectorKey, String envPrefix) {
        ConnectorApp company = connectorKey == null ? null
            : apps.findByWorkspaceIdAndConnectorKey(workspaceId, connectorKey).orElse(null);
        if (company != null) {
            return new RegisteredClient(company.getClientId(), blankToNull(company.getClientSecret()), COMPANY);
        }
        String id = envPrefix == null ? null : blankToNull(environment.getProperty(envPrefix + "_CLIENT_ID"));
        if (id == null) {
            throw new NoClient("TaskForce's app for this tool isn't set up on this instance: its admin has to set it up.");
        }
        return new RegisteredClient(id, blankToNull(environment.getProperty(envPrefix + "_CLIENT_SECRET")), OURS);
    }

    /** L'identifiant de notre client chez un éditeur servi par son API, quand l'instance l'a ; nul sinon. */
    public String ourClientId(String envPrefix) {
        return envPrefix == null ? null : blankToNull(environment.getProperty(envPrefix + "_CLIENT_ID"));
    }

    /** Notre client enregistré chez l'éditeur, s'il est configuré pour cette clé. */
    RegisteredClient ours(String connectorKey) {
        if (connectorKey == null || connectorKey.isBlank()) return null;
        String prefix = "TF_MCP_" + connectorKey.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "_");
        String id = blankToNull(environment.getProperty(prefix + "_CLIENT_ID"));
        if (id == null) return null;
        return new RegisteredClient(id, blankToNull(environment.getProperty(prefix + "_CLIENT_SECRET")), OURS);
    }

    /**
     * Épingle sur l'application de l'entreprise l'émetteur d'une connexion qui a abouti par elle, pour un outil sans
     * serveur officiel, quand elle n'en a pas encore : les connexions suivantes ne la présentent qu'à lui.
     */
    @Transactional
    public void pinCompanyIssuer(Long workspaceId, String connectorKey, String issuer) {
        if (issuer == null || issuer.isBlank()) return;
        apps.findByWorkspaceIdAndConnectorKey(workspaceId, connectorKey)
            .filter(app -> app.getIssuer() == null)
            .ifPresent(app -> {
                app.setIssuer(issuer);
                apps.save(app);
            });
    }

    /** Deux adresses d'émetteur désignent-elles le même, aux barres finales près ? */
    static boolean sameIssuer(String a, String b) {
        if (a == null || b == null) return false;
        return trailingSlashes(a).equals(trailingSlashes(b));
    }

    private static String trailingSlashes(String url) {
        String v = url.strip();
        int end = v.length();
        while (end > 0 && v.charAt(end - 1) == '/') end--;
        return v.substring(0, end);
    }

    /** Oublie une inscription dynamique que le serveur ne reconnaît plus (elle se refait à la connexion suivante). */
    @Transactional
    public void forget(String issuer, String redirectUri) {
        registrations.deleteByIssuerAndRedirectUri(issuer, redirectUri);
    }

    // -------------------------------------------------------------------------

    private RegisteredClient dynamic(DiscoveredAuth auth, String redirectUri) {
        McpOAuthRegistration known = registrations.findByIssuerAndRedirectUri(auth.issuer(), redirectUri).orElse(null);
        if (known != null) return new RegisteredClient(known.getClientId(), blankToNull(known.getClientSecret()), DCR);
        JsonNode reg;
        try {
            reg = client.postJson(auth.registrationEndpoint(), dcrBody(redirectUri));
        } catch (BusinessException refused) {
            // L'éditeur refuse d'inscrire TaskForce (Dropbox, 16/11/2026 : HTTP 403 « registration_not_supported ») :
            // comme sans inscription possible, l'étape de l'administrateur (R204). Une réponse sans identifiant reste
            // REGISTRATION_REFUSED, plus bas : l'éditeur a accepté, et sa réponse est fausse.
            if (!refusesToRegister(refused)) throw refused;
            log.info("Inscription dynamique refusée par {} : l'étape de l'administrateur à la place ({})",
                LogSafe.of(auth.issuer()), LogSafe.of(refused.getMessage()));
            throw new NoClient("This tool refuses to let TaskForce register on its own: its admin has to set up an app.");
        }
        String clientId = reg.path("client_id").asText(null);
        if (clientId == null || clientId.isBlank()) {
            throw ConnectFailure.of(ConnectFailure.REGISTRATION_REFUSED, "The DCR response has no client_id");
        }
        String secret = blankToNull(reg.path("client_secret").asText(null));
        registrations.save(McpOAuthRegistration.builder().issuer(auth.issuer()).redirectUri(redirectUri)
            .clientId(clientId).clientSecret(secret).build());
        return new RegisteredClient(clientId, secret, DCR);
    }

    /**
     * L'éditeur refuse-t-il d'inscrire TaskForce, plutôt que de refuser cette demande-là (relecture R159 de la PR #548) : un
     * 401 ou un 403, ou l'erreur {@code registration_not_supported}. Une autre erreur (une adresse de retour refusée, des
     * métadonnées invalides) reste un échec de l'inscription, que l'écran dit comme tel.
     */
    private static boolean refusesToRegister(BusinessException refused) {
        if (!ConnectFailure.REGISTRATION_REFUSED.equals(refused.getErrorCode())) return false;
        if (!(refused instanceof McpOAuthClient.OAuthError error)) return false;
        return error.status() == 401 || error.status() == 403 || "registration_not_supported".equals(error.error());
    }

    /** Le corps de l'inscription : un client public (PKCE), du type de l'app qui le présente (norme MCP). */
    Map<String, Object> dcrBody(String redirectUri) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("client_name", settings.clientName());
        m.put("redirect_uris", List.of(redirectUri));
        m.put("grant_types", List.of("authorization_code", "refresh_token"));
        m.put("response_types", List.of("code"));
        m.put("token_endpoint_auth_method", "none");
        m.put("application_type", settings.applicationType());
        return m;
    }

    /**
     * Notre document CIMD répond-il, avec son adresse pour identifiant et cette adresse de retour ? Sinon le serveur
     * d'autorisation le refuserait au retour du navigateur : mieux vaut passer à l'inscription dynamique. Sur l'app
     * desktop, le document est un fichier du site, qu'un essai garde égal à ce que le serveur publierait
     * (DesktopClientDocumentTest) : le backend ne le lit pas, et l'app ne joint aucun serveur de TaskForce. Seule
     * l'adresse de retour doit être l'une de celles qu'il liste.
     */
    private boolean cimdServes(String cimdUrl, String redirectUri) {
        if (settings.desktop()) return McpOAuthSettings.desktopRedirectUris().contains(redirectUri);
        String key = cimdUrl + " " + redirectUri;
        Long at = cimdChecked.get(key);
        if (at != null && System.currentTimeMillis() - at < CIMD_CHECK_TTL_MS) return true;
        JsonNode doc = client.getJsonOrNull(cimdUrl);
        boolean ok = doc != null && cimdUrl.equals(doc.path("client_id").asText(null));
        if (ok) {
            boolean listed = false;
            for (JsonNode uri : doc.path("redirect_uris")) listed |= redirectUri.equals(uri.asText());
            ok = listed;
        }
        if (ok) cimdChecked.put(key, System.currentTimeMillis());
        else log.info("Document CIMD {} indisponible pour {} : inscription dynamique a la place", LogSafe.of(cimdUrl),
            LogSafe.of(redirectUri));
        return ok;
    }

    private static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s;
    }
}
