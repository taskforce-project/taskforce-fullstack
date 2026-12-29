package com.taskforce.tf_api.core.service.mcp;

import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

import org.springframework.core.Ordered;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.core.enums.ConnectionState;
import com.taskforce.tf_api.core.model.ConnectorApp;
import com.taskforce.tf_api.core.model.ConnectorConnection;
import com.taskforce.tf_api.core.repository.ConnectorAppRepository;
import com.taskforce.tf_api.core.repository.ConnectorConnectionRepository;
import com.taskforce.tf_api.core.service.integration.ConnectorCatalog;
import com.taskforce.tf_api.core.service.integration.ConnectorPreset;
import com.taskforce.tf_api.shared.util.LogSafe;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Gestion des tokens OAuth d'une connexion MCP (TF-MCP-02, séance n°22 R158) : stockage (au callback),
 * <b>refresh automatique</b> (avant expiration) et <b>révocation</b> chez l'éditeur (RFC 7009). Les tokens vivent
 * dans le {@code config} JSON <b>chiffre</b> de la {@link ConnectorConnection}, avec l'émetteur qui les a rendus :
 * ils ne servent qu'au serveur pour lequel ils ont été obtenus, et le renouvellement passe par l'endpoint de cet
 * émetteur. Le secret d'un client enregistré d'avance (celui de l'entreprise, ou le nôtre) ne part, au renouvellement
 * comme à la révocation, que vers l'émetteur épinglé ({@link #secretGoesTo}).
 *
 * <p>Un renouvellement garde le nouveau jeton de renouvellement quand l'éditeur le fait tourner (norme MCP : un client
 * public doit suivre la rotation). Deux renouvellements de la même connexion ne se croisent pas, sinon le second
 * présenterait un jeton déjà tourné ; un renouvellement et une reconnexion non plus : chacun lit la connexion telle que
 * le précédent l'a écrite, et l'écrit à son tour. Un refus de l'éditeur ({@code invalid_grant}, {@code invalid_client}, une demande
 * qu'il n'accepte pas) passe la connexion à {@link ConnectionState#NEEDS_RECONNECT} : la personne voit « Needs
 * reconnecting », et un bouton pour la refaire. Une panne passagère (5xx, réseau coupé) garde le jeton courant.</p>
 *
 * <p>Service <b>feuille</b> (deps : client HTTP + repo connexions) pour que {@code WorkspaceMcpService}
 * et {@code McpOAuthService} l'utilisent sans cycle.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class McpTokenService {

    // Cles dans le config JSON de la connexion. mcpUrl est deja pose par WorkspaceMcpService.
    static final String K_OAUTH_ISSUER = "mcpOAuthIssuer";
    static final String K_ACCESS       = "mcpAccessToken";
    static final String K_REFRESH      = "mcpRefreshToken";
    static final String K_EXPIRES      = "mcpExpiresAt";     // epoch millis
    static final String K_CLIENT_ID    = "mcpClientId";
    static final String K_CLIENT_SECRET = "mcpClientSecret";
    static final String K_TOKEN_EP     = "mcpTokenEndpoint";
    static final String K_REVOKE_EP    = "mcpRevocationEndpoint";
    static final String K_CLIENT_SOURCE = "mcpClientSource";
    static final String K_RESOURCE     = "mcpResource";      // = resource (RFC 8707), tel que la PRM le declare
    static final String K_MCP_URL      = "mcpUrl";
    /** Un outil servi par l'API de son éditeur (Google Drive, Microsoft Graph) : pas de {@code resource}, et ses portées. */
    static final String K_API          = "apiKind";
    /** L'écriture choisie à la connexion ({@code true}, {@code false}) : une reconnexion la propose sans la cocher. */
    static final String K_WRITES       = "mcpWrites";
    /** Les portées que l'éditeur a accordées, parmi celles que la personne a demandées (K_ASKED). */
    static final String K_GRANTED      = "apiScope";
    /** Les portées que la personne a demandées à sa dernière connexion : rien d'autre ne se garde. */
    static final String K_ASKED        = "apiAsked";
    // Clés de WorkspaceMcpService : nom d'un serveur personnalisé, jeton collé et son en-tête.
    static final String K_MCP_NAME      = WorkspaceMcpService.CONFIG_NAME;
    static final String K_PASTED_TOKEN  = WorkspaceMcpService.CONFIG_TOKEN;
    static final String K_PASTED_HEADER = WorkspaceMcpService.CONFIG_HEADER;

    /** On rafraichit 60 s avant l'expiration reelle (marge d'horloge + latence). */
    private static final long REFRESH_SKEW_MS = 60_000;

    private final McpOAuthClient client;
    private final ConnectorConnectionRepository repository;
    private final ObjectMapper objectMapper;
    private final ConnectorCatalog catalog;
    private final ConnectorAppRepository apps;

    /**
     * Un verrou par connexion, tenu jusqu'à la fin de la transaction qui l'a pris : deux renouvellements ne présentent
     * jamais le même jeton tourné, et une reconnexion ne se perd pas sous un renouvellement parti avant elle.
     */
    private final Map<Long, ReentrantLock> locks = new ConcurrentHashMap<>();
    /**
     * Le temps qu'un renouvellement ou une reconnexion attend une connexion tenue par un autre, qui la tient le temps d'un
     * appel au point de jeton au plus ({@link McpOAuthClient} : 10 s pour joindre l'éditeur, 15 s pour sa réponse).
     */
    private static final long WAIT_SECONDS = 30;
    /** Le dernier jeton rendu par un renouvellement, par connexion, pour qui attendait le verrou. */
    private final Map<Long, Fresh> fresh = new ConcurrentHashMap<>();

    private record Fresh(String config, long expiresAt) {}

    /**
     * L'issue d'un renouvellement. Après un refus du serveur (401), c'est elle qui décide de la suite, pas le jeton
     * rendu : un éditeur peut renouveler en rendant le même jeton, et une panne rend aussi le jeton courant.
     *
     * @param token le jeton à présenter : le nouveau ({@link Outcome#RENEWED}), le courant ({@link Outcome#KEPT},
     *              {@link Outcome#OUTAGE}), nul ({@link Outcome#RECONNECT})
     */
    public record Renewal(Outcome outcome, String token) {

        public enum Outcome {
            /** Rien à renouveler : le jeton gardé est encore bon. {@link #renew} ne le rend jamais. */
            KEPT,
            /** L'éditeur a rendu des jetons : l'appel refusé se refait une fois avec celui-ci. */
            RENEWED,
            /** L'éditeur n'a pas répondu (5xx, 408, 429, réseau coupé) : la connexion reste branchée. */
            OUTAGE,
            /** Renouvellement refusé ou impossible : la connexion est à refaire. */
            RECONNECT
        }

        public static Renewal renewed(String token) {
            return new Renewal(Outcome.RENEWED, token);
        }

        public static Renewal outage(String current) {
            return new Renewal(Outcome.OUTAGE, current);
        }

        public static Renewal reconnect() {
            return new Renewal(Outcome.RECONNECT, null);
        }
    }

    /** La connexion est-elle branchee via OAuth (access token gere) ? */
    public boolean isOAuth(Map<String, String> config) {
        return config != null && config.get(K_OAUTH_ISSUER) != null && config.get(K_ACCESS) != null;
    }

    /**
     * Access token valide pour une connexion OAuth : rafraichi (et persiste) s'il est expire ou proche de l'etre.
     * Renvoie {@code null} si la connexion n'est pas OAuth, ou si l'éditeur refuse le renouvellement (la connexion est
     * alors à refaire). Sur une panne passagère du renouvellement, le token courant.
     *
     * <p>Sans transaction à elle : l'appel à l'éditeur ne garde aucune connexion à la base, et la connexion s'écrit dans
     * la transaction courte du dépôt, ou dans celle de l'appelant.</p>
     */
    public String validAccessToken(ConnectorConnection conn) {
        return token(conn, false).token();
    }

    /**
     * Renouvelle tout de suite, quel que soit l'âge du jeton : le serveur vient de le refuser (401). Sans
     * renouvellement possible (ni jeton de renouvellement, ni point de jeton gardé), ou sur un refus de l'éditeur, la
     * connexion passe à « Needs reconnecting ». Jamais {@link Renewal.Outcome#KEPT}. Sans transaction à lui, comme
     * {@link #validAccessToken}.
     */
    public Renewal renew(ConnectorConnection conn) {
        return token(conn, true);
    }

    private Renewal token(ConnectorConnection conn, boolean force) {
        Map<String, String> config = read(conn.getConfig());
        if (!isOAuth(config)) return Renewal.reconnect();
        if (!force && stillValid(config)) return new Renewal(Renewal.Outcome.KEPT, config.get(K_ACCESS));
        // Tenue trop longtemps par un autre : le jeton courant, comme sur une panne passagère.
        if (!hold(conn.getId())) return Renewal.outage(config.get(K_ACCESS));
        try {
            // La connexion telle qu'elle est maintenant, et non telle que l'appelant l'a lue : une reconnexion ou un autre
            // renouvellement a pu l'écrire entre-temps. Le renouvellement part d'elle, et c'est elle qui s'écrit.
            ConnectorConnection row = current(conn);
            if (row != conn) {
                config = read(row.getConfig());
                if (!isOAuth(config)) return Renewal.reconnect();
                if (!force && stillValid(config)) {
                    conn.setConfig(row.getConfig());
                    return new Renewal(Renewal.Outcome.KEPT, config.get(K_ACCESS));
                }
            }
            // Un autre appel vient peut-être de renouveler : on reprend son résultat plutôt que de re-présenter
            // un jeton de renouvellement déjà tourné.
            Fresh latest = row != conn || conn.getId() == null ? null : fresh.get(conn.getId());
            if (!force && latest != null && latest.expiresAt() - System.currentTimeMillis() > REFRESH_SKEW_MS) {
                conn.setConfig(latest.config());
                return new Renewal(Renewal.Outcome.KEPT, read(latest.config()).get(K_ACCESS));
            }
            if (latest != null) config = read(latest.config());
            String refresh = config.get(K_REFRESH);
            if (refresh == null || refresh.isBlank() || config.get(K_TOKEN_EP) == null || config.get(K_TOKEN_EP).isBlank()) {
                // Pas de renouvellement possible : on tente le jeton courant, sauf s'il vient d'être refusé.
                if (!force) return new Renewal(Renewal.Outcome.KEPT, config.get(K_ACCESS));
                persist(conn, row, null, ConnectionState.NEEDS_RECONNECT);
                return Renewal.reconnect();
            }
            try {
                JsonNode tok = client.postForm(config.get(K_TOKEN_EP), refreshForm(conn, config, refresh));
                applyTokens(config, tok, refresh);
                String written = write(config);
                persist(conn, row, written, ConnectionState.CONNECTED);
                if (conn.getId() != null) fresh.put(conn.getId(), new Fresh(written, parseLong(config.get(K_EXPIRES))));
                return Renewal.renewed(config.get(K_ACCESS));
            } catch (McpOAuthClient.OAuthError e) {
                if (!e.needsReconnect()) {
                    log.warn("Refresh token MCP '{}' echoue : {}", LogSafe.of(conn.getConnectorKey()), LogSafe.of(e.getMessage()));
                    return Renewal.outage(config.get(K_ACCESS));
                }
                log.warn("Refresh token MCP '{}' refuse : connexion a refaire ({})", LogSafe.of(conn.getConnectorKey()),
                    LogSafe.of(e.error()));
                persist(conn, row, null, ConnectionState.NEEDS_RECONNECT);
                return Renewal.reconnect();
            } catch (Exception e) {
                log.warn("Refresh token MCP '{}' echoue : {}", LogSafe.of(conn.getConnectorKey()), LogSafe.of(e.getMessage()));
                return Renewal.outage(config.get(K_ACCESS));
            }
        } finally {
            release(conn.getId());
        }
    }

    /** La connexion telle qu'elle est en base ; celle de l'appelant quand elle n'y est pas encore. */
    private ConnectorConnection current(ConnectorConnection conn) {
        if (conn.getId() == null) return conn;
        return repository.findById(conn.getId()).orElse(conn);
    }

    /** Écrit la connexion telle qu'elle est maintenant ({@code config} nul : la sienne), et la rend à l'appelant. */
    private void persist(ConnectorConnection conn, ConnectorConnection row, String config, ConnectionState state) {
        if (config != null) row.setConfig(config);
        row.setState(state);
        repository.save(row);
        conn.setConfig(row.getConfig());
        conn.setState(state);
    }

    /**
     * Prend la connexion pour ce fil : dans une transaction, jusqu'à sa validation, pour que le suivant la lise une fois
     * écrite, ou jusqu'à son annulation ; hors transaction, jusqu'à {@link #release}. Faux si elle reste tenue au-delà de
     * l'attente.
     */
    private boolean hold(Long id) {
        if (id == null) return true;
        ReentrantLock lock = locks.computeIfAbsent(id, key -> new ReentrantLock());
        try {
            if (!lock.tryLock(WAIT_SECONDS, TimeUnit.SECONDS)) return false;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                private boolean held = true;

                // Rendue avant ce qui suit la validation dans sa propre transaction (le journal) : ce fil ne tient jamais
                // la connexion en attendant une autre connexion à la base.
                @Override
                public int getOrder() {
                    return Ordered.HIGHEST_PRECEDENCE;
                }

                @Override
                public void afterCommit() {
                    unlock();
                }

                @Override
                public void afterCompletion(int status) {
                    unlock();
                }

                private void unlock() {
                    if (held) {
                        held = false;
                        lock.unlock();
                    }
                }
            });
        }
        return true;
    }

    /** Rend la connexion prise hors transaction ; dans une transaction, c'est sa fin qui la rend. */
    private void release(Long id) {
        if (id == null || TransactionSynchronizationManager.isSynchronizationActive()) return;
        ReentrantLock lock = locks.get(id);
        if (lock != null && lock.isHeldByCurrentThread()) lock.unlock();
    }

    /**
     * Stocke, au callback, les tokens + les infos necessaires au refresh et a la revocation ulterieurs (+ mcpUrl si
     * neuf, + nom d'un serveur personnalise). Un jeton colle et son en-tete, laisses par une connexion precedente, sont
     * retires : l'OAuth les remplace.
     */
    @Transactional
    public void storeInitialTokens(ConnectorConnection conn, JsonNode tokenResponse, OAuthGrant grant) {
        if (!hold(conn.getId())) throw new IllegalStateException("connexion tenue par un renouvellement");
        try {
            Map<String, String> config = read(conn.getConfig());
            if (grant.mcpUrl() != null && !grant.mcpUrl().isBlank()) config.put(K_MCP_URL, grant.mcpUrl());
            if (grant.name() != null && !grant.name().isBlank()) config.put(K_MCP_NAME, grant.name());
            config.remove(K_PASTED_TOKEN);
            config.remove(K_PASTED_HEADER);
            config.remove(K_REFRESH);
            config.remove(K_EXPIRES);
            // Les portées d'une connexion précédente ne passent pas à celle-ci : markApi pose les siennes.
            config.remove(K_GRANTED);
            config.remove(K_ASKED);
            config.put(K_OAUTH_ISSUER, grant.issuer());
            config.put(K_CLIENT_ID, grant.clientId());
            if (grant.clientSecret() != null && !grant.clientSecret().isBlank()) config.put(K_CLIENT_SECRET, grant.clientSecret());
            else config.remove(K_CLIENT_SECRET);
            config.put(K_TOKEN_EP, grant.tokenEndpoint());
            putOrRemove(config, K_REVOKE_EP, grant.revocationEndpoint());
            putOrRemove(config, K_CLIENT_SOURCE, grant.clientSource());
            putOrRemove(config, K_RESOURCE, grant.resource());
            config.put(K_WRITES, String.valueOf(grant.writes()));
            applyTokens(config, tokenResponse, null);
            conn.setConfig(write(config));
            conn.setState(ConnectionState.CONNECTED);
            repository.save(conn);
            if (conn.getId() != null) fresh.remove(conn.getId());
        } finally {
            release(conn.getId());
        }
    }

    /**
     * Marque une connexion servie par l'API de son éditeur ({@code kind}), avec les portées que la personne a demandées
     * ({@code asked}) et, parmi elles, celles que l'éditeur a vraiment accordées ({@code granted}) : l'écriture chez
     * Microsoft dépend de ce que la personne, ou son administrateur, a accepté.
     */
    @Transactional
    public void markApi(ConnectorConnection conn, String kind, String asked, String granted) {
        if (!hold(conn.getId())) throw new IllegalStateException("connexion tenue par un renouvellement");
        try {
            Map<String, String> config = read(conn.getConfig());
            config.put(K_API, kind);
            putOrRemove(config, K_ASKED, asked);
            putOrRemove(config, K_GRANTED, keptScopes(granted, asked));
            conn.setConfig(write(config));
            repository.save(conn);
            if (conn.getId() != null) fresh.remove(conn.getId());
        } finally {
            release(conn.getId());
        }
    }

    /** L'outil de cette connexion est-il servi par l'API de son éditeur ? Son genre, sinon nul. */
    public static String apiKind(Map<String, String> config) {
        return config == null ? null : config.get(K_API);
    }

    /** Les portées que l'éditeur a accordées à cette connexion, séparées par des espaces ; vide s'il ne l'a pas dit. */
    public String grantedScope(ConnectorConnection conn) {
        return read(conn.getConfig()).getOrDefault(K_GRANTED, "");
    }

    /**
     * Les portées que l'éditeur dit accordées, parmi celles demandées ; nul s'il n'en reste aucune. Une reconnexion garde
     * ce que la personne a choisi : un éditeur dont l'accord s'additionne (Microsoft Entra) redit aussi, à la connexion
     * comme à chaque renouvellement, des portées qu'elle n'a pas demandées cette fois. Une portée se compare sans casse,
     * et sans l'adresse qui la précède.
     */
    static String keptScopes(String granted, String asked) {
        if (granted == null || granted.isBlank()) return null;
        Set<String> wanted = new HashSet<>();
        for (String s : (asked == null ? "" : asked).split("\\s+")) if (!s.isBlank()) wanted.add(scopeName(s));
        StringBuilder kept = new StringBuilder();
        for (String s : granted.split("\\s+")) {
            if (s.isBlank() || !wanted.contains(scopeName(s))) continue;
            if (!kept.isEmpty()) kept.append(' ');
            kept.append(s);
        }
        return kept.isEmpty() ? null : kept.toString();
    }

    private static String scopeName(String scope) {
        return scope.substring(scope.lastIndexOf('/') + 1).toLowerCase(Locale.ROOT);
    }

    /** Ce que le retour du navigateur a obtenu, à garder avec les jetons. */
    public record OAuthGrant(String mcpUrl, String name, String issuer, String clientId, String clientSecret,
                             String tokenEndpoint, String revocationEndpoint, String clientSource, String resource,
                             boolean writes) {}

    /**
     * Révoque les jetons d'une connexion OAuth chez l'éditeur (RFC 7009), quand il offre la révocation : le jeton de
     * renouvellement d'abord (sa révocation emporte les jetons d'accès), puis le jeton d'accès. Vrai si l'éditeur a
     * accepté ; faux s'il n'offre pas la révocation, si la connexion n'est pas OAuth, ou s'il ne répond pas.
     */
    public boolean revoke(ConnectorConnection conn) {
        Map<String, String> config = read(conn.getConfig());
        String endpoint = config.get(K_REVOKE_EP);
        if (!isOAuth(config) || endpoint == null || endpoint.isBlank()) return false;
        boolean revoked = false;
        String refresh = config.get(K_REFRESH);
        if (refresh != null && !refresh.isBlank()) revoked = revokeOne(endpoint, conn, config, refresh, "refresh_token");
        revoked |= revokeOne(endpoint, conn, config, config.get(K_ACCESS), "access_token");
        if (conn.getId() != null) fresh.remove(conn.getId());
        return revoked;
    }

    /**
     * Le secret gardé avec la connexion part-il vers son serveur d'autorisation ? Celui de l'entreprise ou le nôtre,
     * seulement vers l'émetteur épinglé : celui du serveur officiel du préréglage, ou l'émetteur de l'API de l'éditeur que
     * TaskForce sert ; pour un serveur que l'entreprise tient, celui épinglé sur son application, et pour une connexion
     * faite avant cet épinglage, l'émetteur qu'elle a gardé à sa connexion. Un secret d'inscription dynamique est celui que
     * cet émetteur a lui-même rendu.
     */
    boolean secretGoesTo(ConnectorConnection conn, Map<String, String> config) {
        String source = config.get(K_CLIENT_SOURCE);
        if (!McpClientRegistrar.COMPANY.equals(source) && !McpClientRegistrar.OURS.equals(source)) return true;
        ConnectorPreset preset = catalog.preset(conn.getConnectorKey()).orElse(null);
        if (preset == null) return false;
        if (config.get(K_API) != null) return preset.api() != null && preset.api().kind().equals(config.get(K_API));
        if (preset.hasOfficialServer()) return preset.serves(config.get(K_MCP_URL));
        if (!McpClientRegistrar.COMPANY.equals(source)) return false;
        String recorded = config.get(K_OAUTH_ISSUER);
        String pinned = conn.getWorkspace() == null ? null : apps
            .findByWorkspaceIdAndConnectorKey(conn.getWorkspace().getId(), conn.getConnectorKey())
            .map(ConnectorApp::getIssuer).orElse(null);
        return McpClientRegistrar.sameIssuer(pinned != null ? pinned : recorded, recorded);
    }

    private void putSecret(Map<String, String> form, ConnectorConnection conn, Map<String, String> config) {
        String secret = config.get(K_CLIENT_SECRET);
        if (secret == null) return;
        if (secretGoesTo(conn, config)) {
            form.put("client_secret", secret);
        } else {
            log.warn("Secret du client de '{}' non envoye : il ne part que vers l'emetteur epingle",
                LogSafe.of(conn.getConnectorKey()));
        }
    }

    /** Peut-on révoquer cette connexion chez l'éditeur ? */
    public boolean canRevoke(Map<String, String> config) {
        String endpoint = config == null ? null : config.get(K_REVOKE_EP);
        return isOAuth(config) && endpoint != null && !endpoint.isBlank();
    }

    // -------------------------------------------------------------------------

    private boolean revokeOne(String endpoint, ConnectorConnection conn, Map<String, String> config, String token,
                              String hint) {
        if (token == null || token.isBlank()) return false;
        Map<String, String> f = new LinkedHashMap<>();
        f.put("token", token);
        f.put("token_type_hint", hint);
        if (config.get(K_CLIENT_ID) != null) f.put("client_id", config.get(K_CLIENT_ID));
        putSecret(f, conn, config);
        int status = client.postFormStatus(endpoint, f);
        return status / 100 == 2;
    }

    private static boolean stillValid(Map<String, String> config) {
        long exp = parseLong(config.get(K_EXPIRES));
        return exp <= 0 || exp - System.currentTimeMillis() > REFRESH_SKEW_MS;
    }

    private void applyTokens(Map<String, String> config, JsonNode tok, String fallbackRefresh) {
        String access = tok.path("access_token").asText(null);
        if (access != null && !access.isBlank()) config.put(K_ACCESS, access);
        // Rotation : un nouveau jeton de renouvellement remplace l'ancien, qui ne doit plus servir.
        String refresh = tok.path("refresh_token").asText(null);
        if (refresh != null && !refresh.isBlank()) config.put(K_REFRESH, refresh);
        else if (fallbackRefresh != null) config.put(K_REFRESH, fallbackRefresh);
        // Les portées accordées, que l'éditeur redit au renouvellement (Microsoft) : seulement pour une API d'éditeur, et
        // seulement parmi celles que la personne a demandées. Une connexion qui ne les a pas gardées ne va pas au-delà de
        // ce qu'elle tenait déjà : sa lecture reste, et aucune écriture ne s'ajoute.
        String granted = tok.path("scope").asText(null);
        if (config.containsKey(K_API) && granted != null && !granted.isBlank()) {
            String asked = config.containsKey(K_ASKED) ? config.get(K_ASKED) : config.get(K_GRANTED);
            putOrRemove(config, K_GRANTED, keptScopes(granted, asked));
        }
        long expiresIn = tok.path("expires_in").asLong(0);
        if (expiresIn > 0) {
            config.put(K_EXPIRES, String.valueOf(System.currentTimeMillis() + expiresIn * 1000));
        } else {
            config.remove(K_EXPIRES);
        }
    }

    private Map<String, String> refreshForm(ConnectorConnection conn, Map<String, String> config, String refresh) {
        Map<String, String> f = new LinkedHashMap<>();
        f.put("grant_type", "refresh_token");
        f.put("refresh_token", refresh);
        if (config.get(K_CLIENT_ID) != null) f.put("client_id", config.get(K_CLIENT_ID));
        putSecret(f, conn, config);
        // L'API d'un éditeur (Google, Entra) refuse le paramètre resource (RFC 8707) : seulement pour un serveur MCP.
        if (config.get(K_API) == null) {
            String resource = config.get(K_RESOURCE) != null ? config.get(K_RESOURCE) : config.get(K_MCP_URL);
            if (resource != null) f.put("resource", resource);
        }
        return f;
    }

    private static void putOrRemove(Map<String, String> config, String key, String value) {
        if (value != null && !value.isBlank()) config.put(key, value);
        else config.remove(key);
    }

    private Map<String, String> read(String json) {
        if (json == null || json.isBlank()) return new LinkedHashMap<>();
        try {
            return objectMapper.readValue(json, new TypeReference<LinkedHashMap<String, String>>() {});
        } catch (Exception e) {
            return new LinkedHashMap<>();
        }
    }

    private String write(Map<String, String> config) {
        try {
            return objectMapper.writeValueAsString(config);
        } catch (Exception e) {
            return "{}";
        }
    }

    private static long parseLong(String s) {
        try {
            return s == null ? 0L : Long.parseLong(s);
        } catch (NumberFormatException e) {
            return 0L;
        }
    }
}
