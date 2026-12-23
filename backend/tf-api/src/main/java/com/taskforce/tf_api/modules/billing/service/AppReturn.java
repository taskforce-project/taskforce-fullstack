package com.taskforce.tf_api.modules.billing.service;

import java.util.Set;

/**
 * Le chemin du navigateur vers l'app desktop, après une page de Stripe : le port où la coque écoute sur 127.0.0.1, et la
 * clé qu'elle a tirée pour cette page. Le service les reçoit de l'app, ne les accepte que dans ces formes, et ne fait que
 * les ajouter à ses propres pages de retour, qui construisent elles-mêmes l'adresse de la boucle locale : il ne prend
 * jamais une adresse de l'app. Ils ne permettent que de ramener la fenêtre de l'app et de relire l'offre. La clé n'entre
 * pas au journal ({@link #toString()}).
 */
public record AppReturn(int port, String key) {

    /**
     * Les ports où la coque écoute (desktop/src/billing-return.ts) : à part de ceux de la connexion au compte
     * ({@code DesktopSessionService.CALLBACK_PORTS}) et de la connexion aux outils (MCP).
     */
    public static final Set<Integer> PORTS = Set.of(47820, 47821, 47822, 47823);

    /** 32 octets tirés au hasard, en base64url sans remplissage. */
    public static final String KEY = "[A-Za-z0-9_-]{43}";

    public AppReturn {
        if (!PORTS.contains(port) || key == null || !key.matches(KEY)) {
            throw new IllegalArgumentException("Not a way back to the app");
        }
    }

    /** Ce que l'app envoie : les deux valeurs, valables, ou aucune ; une seule, ou une autre forme, ne vaut pas. */
    public static boolean acceptable(Integer port, String key) {
        if (port == null && key == null) {
            return true;
        }
        return port != null && PORTS.contains(port) && key != null && key.matches(KEY);
    }

    /** Le chemin envoyé par l'app, ou {@code null} sans lui. */
    public static AppReturn of(Integer port, String key) {
        return port == null || key == null ? null : new AppReturn(port, key);
    }

    /** Les paramètres à ajouter à une page de retour du service ; rien sans chemin vers l'app. */
    public static String query(AppReturn back) {
        return back == null ? "" : "?port=" + back.port + "&key=" + back.key;
    }

    @Override
    public String toString() {
        return "AppReturn[port=" + port + "]";
    }
}
