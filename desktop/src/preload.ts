import { contextBridge, ipcRenderer } from "electron";

/**
 * Pont de la fenêtre principale : l'interface y lit le jeton de lancement de l'API locale (à la place d'une connexion)
 * et y demande les actions de la coque. Rien d'autre de la coque n'est exposé à la page.
 */
interface Bootstrap {
  launchToken: string;
  version: string;
  platform: string;
  email: string;
  signedIn: boolean;
  onboardedOnline: boolean;
  updates: "app" | "store";
  voice: boolean;
  accounts: boolean;
}

const bootstrap = ipcRenderer.sendSync("desktop:bootstrap") as Bootstrap;

contextBridge.exposeInMainWorld("taskforceDesktop", {
  launchToken: bootstrap.launchToken,
  version: bootstrap.version,
  platform: bootstrap.platform,
  email: bootstrap.email,
  // Un compte connecté au lancement ; `account()` dit l'état du moment.
  signedIn: bootstrap.signedIn === true,
  onboardedOnline: bootstrap.onboardedOnline === true,
  updates: bootstrap.updates === "store" ? "store" : "app",
  // Les comptes en ligne de la coque (online-accounts.ts) ; l'interface ne les montre que si sa construction les allume.
  accounts: bootstrap.accounts === true,
  signOut: (): Promise<void> => ipcRenderer.invoke("desktop:sign-out"),
  // Sans compte jusque-là : la connexion dans le navigateur relie un compte au travail de ce poste, puis l'app se relance.
  // Le travail fait sans compte, ou d'un autre compte, ne se relie qu'avec l'accord de la personne : la connexion rend
  // alors une question, et la réponse part par `answerSignIn`.
  signIn: (signUp: boolean): Promise<unknown> => ipcRenderer.invoke("desktop:sign-in", signUp === true),
  answerSignIn: (answer: "link" | "separate" | "cancel"): Promise<unknown> =>
    ipcRenderer.invoke("desktop:sign-in-answer", answer),
  account: (): Promise<unknown> => ipcRenderer.invoke("desktop:account"),
  // Les profils du poste : le travail ouvert, et celui des autres personnes ou comptes, à rouvrir.
  profiles: (): Promise<unknown> => ipcRenderer.invoke("desktop:profiles"),
  openProfile: (profileId: string): Promise<unknown> => ipcRenderer.invoke("desktop:open-profile", profileId),
  openAccountPage: (): Promise<void> => ipcRenderer.invoke("desktop:account-page"),
  // Payer l'équipe : la page de paiement de Stripe, ou son portail client, s'ouvre dans le navigateur ; la licence se
  // relit ensuite à la demande, le temps que le paiement arrive au service.
  billing: {
    checkout: (choice: { interval: "MONTH" | "YEAR"; seats: number; team?: string }): Promise<unknown> =>
      ipcRenderer.invoke("desktop:billing-checkout", choice),
    portal: (): Promise<unknown> => ipcRenderer.invoke("desktop:billing-portal"),
    prices: (): Promise<unknown> => ipcRenderer.invoke("desktop:billing-prices"),
    refreshLicense: (): Promise<unknown> => ipcRenderer.invoke("desktop:license-refresh"),
  },
  checkForUpdates: (): Promise<unknown> => ipcRenderer.invoke("desktop:check-updates"),
  // Mise à jour : son état (téléchargement, prête), reçu à chaque changement, et le redémarrage sur la nouvelle version.
  updater: {
    state: (): Promise<unknown> => ipcRenderer.invoke("desktop:update-state"),
    install: (): Promise<void> => ipcRenderer.invoke("desktop:install-update"),
    onState: (callback: (state: unknown) => void): (() => void) => {
      const listener = (_event: unknown, state: unknown) => callback(state);
      ipcRenderer.on("desktop:update-state", listener);
      return () => {
        ipcRenderer.removeListener("desktop:update-state", listener);
      };
    },
  },
  openLogs: (): Promise<void> => ipcRenderer.invoke("desktop:open-logs"),
  // Le dossier où TaskForce range ce qu'il écrit (R156) ; null quand la personne ferme la boîte sans choisir.
  storage: {
    chooseFolder: (): Promise<string | null> => ipcRenderer.invoke("desktop:choose-folder"),
  },
  openBackups: (): Promise<void> => ipcRenderer.invoke("desktop:open-backups"),
  // Événement reçu pendant que la fenêtre n'est pas au premier plan : notification du système, qui ramène sur sa page.
  notify: (input: { title: string; body?: string; path?: string }): void => ipcRenderer.send("desktop:notify", input),
  onNavigate: (callback: (path: string) => void): (() => void) => {
    const listener = (_event: unknown, path: unknown) => {
      if (typeof path === "string") callback(path);
    };
    ipcRenderer.on("desktop:navigate", listener);
    return () => {
      ipcRenderer.removeListener("desktop:navigate", listener);
    };
  },
  // La licence relue par la coque (chaque jour, au retour du réseau, au réveil du poste) : l'interface relit son état.
  onLicenseChanged: (callback: () => void): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on("desktop:license-changed", listener);
    return () => {
      ipcRenderer.removeListener("desktop:license-changed", listener);
    };
  },
  // Le bouton « Return to TaskForce » d'une page de Stripe : la fenêtre est revenue, l'interface relit l'offre.
  onBillingReturn: (callback: () => void): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on("desktop:billing-return", listener);
    return () => {
      ipcRenderer.removeListener("desktop:billing-return", listener);
    };
  },
  // Le haut de la fenêtre est dessiné par l'interface : les boutons du système prennent les couleurs de son thème.
  setTitleBarTheme: (dark: boolean, height?: number): void => ipcRenderer.send("desktop:title-bar-theme", { dark, height }),
  // IA : fournisseur choisi et état ; la clé d'API part vers le trousseau et ne revient jamais à la page.
  ai: {
    get: (): Promise<unknown> => ipcRenderer.invoke("desktop:ai-get"),
    save: (input: unknown): Promise<unknown> => ipcRenderer.invoke("desktop:ai-save", input),
  },
  // Outils de la personne pour les tâches de Claude Code (Claude Code, git, GitHub CLI).
  tools: {
    status: (): Promise<unknown> => ipcRenderer.invoke("desktop:tools-status"),
  },
  // L'alerte de la porte du runner : les clés des réglages qu'elle a vues changer, jamais leurs valeurs, et l'accepter.
  runner: {
    gateHold: (): Promise<unknown> => ipcRenderer.invoke("desktop:runner-gate-hold"),
    acceptSettings: (): Promise<unknown> => ipcRenderer.invoke("desktop:runner-accept-settings"),
  },
  // GitHub par le `gh` de la personne : son jeton ne passe jamais par la page.
  github: {
    repos: (): Promise<unknown> => ipcRenderer.invoke("desktop:github-repos"),
    repo: (fullName: string): Promise<unknown> => ipcRenderer.invoke("desktop:github-repo", fullName),
    createRepo: (input: { name: string; private: boolean }): Promise<unknown> =>
      ipcRenderer.invoke("desktop:github-create-repo", input),
    signIn: (): Promise<unknown> => ipcRenderer.invoke("desktop:github-sign-in"),
    openSignInPage: (): Promise<void> => ipcRenderer.invoke("desktop:github-sign-in-page"),
    waitForSignIn: (): Promise<unknown> => ipcRenderer.invoke("desktop:github-sign-in-wait"),
    cancelSignIn: (): Promise<void> => ipcRenderer.invoke("desktop:github-sign-in-cancel"),
  },
  // La voix transcrite sur la machine (voice.ts) : absente là où le moteur n'est pas embarqué. Rien n'en sort.
  voice: bootstrap.voice
    ? {
        status: (): Promise<unknown> => ipcRenderer.invoke("desktop:voice-get-status"),
        download: (): Promise<unknown> => ipcRenderer.invoke("desktop:voice-download"),
        onStatus: (callback: (status: unknown) => void): (() => void) => {
          const listener = (_event: unknown, status: unknown) => callback(status);
          ipcRenderer.on("desktop:voice-status", listener);
          return () => {
            ipcRenderer.removeListener("desktop:voice-status", listener);
          };
        },
        prepare: (): void => ipcRenderer.send("desktop:voice-prepare"),
        transcribe: (samples: Float32Array): Promise<unknown> => ipcRenderer.invoke("desktop:voice-transcribe", samples),
      }
    : undefined,
  // Claude Code de la personne branché sur TaskForce (serveur MCP de l'espace) : le jeton va de la page à `claude`.
  claude: {
    mcpStatus: (slug: string): Promise<unknown> => ipcRenderer.invoke("desktop:claude-mcp-status", slug),
    connectMcp: (input: { slug: string; token: string }): Promise<unknown> => ipcRenderer.invoke("desktop:claude-mcp-connect", input),
    disconnectMcp: (slug: string): Promise<unknown> => ipcRenderer.invoke("desktop:claude-mcp-disconnect", slug),
  },
});
