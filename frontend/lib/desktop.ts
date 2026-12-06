/**
 * App desktop : l'interface tourne dans la fenêtre de la coque Electron (`desktop/`), qui lui expose
 * `window.taskforceDesktop` (cf. `desktop/src/preload.ts`). L'interface et l'API y partagent l'origine de la fenêtre
 * (proxy local de la coque) ; la session est le jeton de lancement que donne la coque. Le compte TaskForce est
 * facultatif (le CEO, 06/12/2026) : sa connexion, son mot de passe, sa double authentification et sa suppression se
 * gèrent en ligne.
 */

/** Vrai dans le build desktop de l'interface (`NEXT_PUBLIC_DESKTOP=true`), figé au build comme toute `NEXT_PUBLIC_*`. */
export const IS_DESKTOP = process.env.NEXT_PUBLIC_DESKTOP === "true";

/**
 * Domaine de l'adresse d'un profil sans compte (cf. `desktop/src/profiles.ts`) : le backend local reconnaît la personne
 * à son adresse, celle-ci n'en est pas une vraie (`.invalid`, RFC 2606). L'interface ne la montre pas.
 */
const LOCAL_DOMAIN = "@local.invalid";

/** L'adresse d'un profil de l'app desktop qui n'a jamais eu de compte. */
export function isLocalAddress(email: string | null | undefined): boolean {
  return typeof email === "string" && email.toLowerCase().endsWith(LOCAL_DOMAIN);
}

/** Le compte de l'app desktop, lu à l'instant dans la coque. */
export interface DesktopAccountState {
  signedIn: boolean;
  /** Adresse du compte connecté ; vide sans compte. */
  email: string;
}

/**
 * App desktop : la connexion de GitHub et de Slack par OAuth n'y marche pas encore (PC-060) ; la pilule de l'accueil
 * ne les propose pas (R12). Masqués avec revue au 30/11/2026 ; d'ici là, GitHub passe par le GitHub CLI de la personne.
 * Le catalogue des intégrations, lui, les montre avec leur état (rejeu de la 1.8.0) : GitHub par le GitHub CLI, Slack
 * sans geste de connexion.
 */
export const DESKTOP_HIDDEN_CONNECTORS: ReadonlySet<string> = new Set(["github", "slack"]);

/** Fournisseur d'IA choisi sur cet ordinateur (cf. `desktop/src/ai.ts`). Un modèle vide est choisi automatiquement. */
export interface DesktopAiSettings {
  provider: "ollama" | "custom" | "anthropic" | "off";
  baseUrl: string;
  model: string;
  modelFast: string;
  embedModel: string;
}

/** État lu chez le fournisseur par le backend : joignable ou non, modèles installés, modèles retenus. */
export interface DesktopAiState {
  configured: boolean;
  reachable: boolean;
  models: string[];
  /** Modèles du fournisseur des vecteurs (Ollama sur l'ordinateur quand la conversation passe par Anthropic). */
  embedModels?: string[];
  chat: { model: string | null; model_fast: string | null; available: boolean };
  embeddings: { model: string | null; dimensions: number; available: boolean };
}

/** Réglages d'IA tels que l'écran les montre. La clé d'API n'en sort jamais : on sait seulement qu'elle existe. */
export interface DesktopAiView {
  settings: DesktopAiSettings;
  hasApiKey: boolean;
  state: DesktopAiState;
}

export type DesktopAiSaveResult = { ok: true; view: DesktopAiView } | { ok: false; error: string };

/** Réponse d'une action de la coque : la valeur, ou le message à montrer. */
export type DesktopResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Outils de la personne pour les tâches de Claude Code (cf. `desktop/src/tools.ts`). `claude.signedIn` vaut `null`
 * quand la version installée ne sait pas le dire.
 */
export interface DesktopToolsStatus {
  claude: { installed: boolean; version: string | null; signedIn: boolean | null };
  git: { installed: boolean; version: string | null };
  github: { installed: boolean; signedIn: boolean; login: string | null };
}

/** Claude Code de la personne branché sur le serveur MCP d'un espace (mode interactif). */
export interface DesktopMcpConnection {
  connected: boolean;
  /** Il vise l'adresse actuelle de l'app ; sinon l'app a changé de port et il faut le rebrancher. */
  current: boolean;
}

/** Projet de la webapp, que l'app peut apporter sur l'ordinateur. */
export interface DesktopWebProject {
  id: number;
  name: string;
  identifier: string;
  issueCount: number;
}

/** Espace de la personne dans la webapp, avec les projets qu'elle y voit. */
export interface DesktopWebWorkspace {
  slug: string;
  name: string;
  projects: DesktopWebProject[];
}

/** Projet créé de l'autre côté ; `url` : son adresse dans la webapp, pour un projet envoyé en ligne. */
export interface DesktopMovedProject {
  id: number;
  name: string;
  workspace: string;
  url?: string;
}

/** Espace créé de l'autre côté, avec son Brain OS et ses projets ; `url` : son adresse dans la webapp. */
export interface DesktopMovedWorkspace {
  slug: string;
  name: string;
  url?: string;
}

/** Déplacement d'un projet : l'espace et le projet d'origine, l'espace qui le reçoit de l'autre côté. */
export interface DesktopProjectMove {
  workspace: string;
  projectId: number;
  target: string;
}

/** Dépôt GitHub tel que le `gh` de la personne le voit. */
export interface DesktopGitHubRepo {
  fullName: string;
  private: boolean;
  /** La personne peut y pousser une branche : condition pour que Claude Code y ouvre une pull request. */
  canPush: boolean;
}

/**
 * Vérification des mises à jour : à jour, nouvelle version en cours de téléchargement (installée à la fermeture),
 * impossible pour l'instant (hors ligne), app lancée depuis les sources, ou version du Microsoft Store (mise à jour par
 * le Store).
 */
export type DesktopUpdateCheck =
  | { status: "up-to-date" | "downloading" | "ready"; version: string }
  | { status: "unavailable" | "development" | "store" };

/**
 * État de la mise à jour, envoyé par la coque à chaque changement (cf. `desktop/src/update-state.ts`) : le toast de la
 * mise à jour en montre l'avancement, puis le bouton de redémarrage. `retry` : cette version devait déjà s'installer au
 * dernier arrêt, et l'app tourne encore sur la précédente (l'installeur tourne sans fenêtre, c'est le toast qui le dit).
 */
export type DesktopUpdateState =
  | { status: "idle" }
  | { status: "installed"; version: string; from: string }
  | { status: "downloading"; version: string; percent: number }
  | { status: "ready"; version: string; retry?: boolean }
  | { status: "failed"; version: string; message: string };

/** État du modèle de la voix (cf. `desktop/src/voice.ts`) : sa taille, et ce qui en est déjà sur l'ordinateur. */
export type DesktopVoiceStatus =
  | { state: "missing"; bytes: number; received: number }
  | { state: "downloading"; bytes: number; received: number }
  | { state: "ready"; bytes: number };

export type DesktopVoiceError = "model" | "engine" | "network" | "checksum" | "disk" | "cancelled";
export type DesktopVoiceResult<T> = { ok: true; value: T } | { ok: false; error: DesktopVoiceError };

/** Ce que la coque expose à la fenêtre de l'app. */
export interface DesktopBridge {
  /** Jeton de la session de l'app, valable tant qu'elle reste ouverte. */
  readonly launchToken: string;
  readonly version: string;
  readonly platform: string;
  readonly email: string;
  /** Un compte était connecté au lancement ; `account()` dit l'état du moment. Absent d'une coque plus ancienne. */
  readonly signedIn?: boolean;
  /** Compte déjà configuré sur la webapp (onboarding fait en ligne) : l'app en a repris les réglages. */
  readonly onboardedOnline?: boolean;
  /** Qui installe les mises à jour : l'app elle-même, ou le Microsoft Store pour sa version Store. Absent : l'app. */
  readonly updates?: "app" | "store";
  /** Déconnecte le compte de cet ordinateur : la coque oublie la session, l'app se relance sur le même travail. */
  signOut(): Promise<void>;
  /**
   * Sans compte jusque-là : la connexion (ou la création du compte, `signUp`) dans le navigateur relie un compte au
   * travail de cet ordinateur, puis l'app se relance. Absent d'une coque plus ancienne.
   */
  signIn?(signUp: boolean): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Le compte du moment : une session fermée en ligne l'a peut-être détaché depuis le lancement. */
  account?(): Promise<DesktopAccountState>;
  /** Ouvre le compte TaskForce en ligne (mot de passe, double authentification, suppression) dans le navigateur. */
  openAccountPage(): Promise<void>;
  checkForUpdates(): Promise<DesktopUpdateCheck>;
  /** Mise à jour de l'app : son état, reçu à chaque changement, et le redémarrage sur la version téléchargée. */
  readonly updater?: {
    state(): Promise<DesktopUpdateState>;
    install(): Promise<void>;
    /** Rend de quoi arrêter l'écoute. */
    onState(callback: (state: DesktopUpdateState) => void): () => void;
  };
  /** Ouvre le dossier des journaux de l'app (à joindre à un signalement). */
  openLogs(): Promise<void>;
  /**
   * Le dossier où TaskForce range ce qu'il écrit (R156), choisi dans la boîte du système ; null quand la personne la
   * ferme. Absent d'une coque plus ancienne.
   */
  readonly storage?: {
    chooseFolder(): Promise<string | null>;
  };
  /** Ouvre le dossier des copies de la base faites avant chaque mise à jour. */
  openBackups(): Promise<void>;
  /**
   * Notification du système, montrée par la coque seulement quand la fenêtre n'est pas au premier plan ; un clic ramène
   * l'app sur `path`, une page de l'app.
   */
  notify(input: { title: string; body?: string; path?: string }): void;
  /** Page demandée par la coque (clic sur une notification du système) ; rend de quoi arrêter l'écoute. */
  onNavigate(callback: (path: string) => void): () => void;
  /**
   * Boutons du système (réduire, agrandir, fermer), posés sur la barre du haut de l'interface : couleurs du thème, et
   * hauteur de cette barre depuis le haut de la fenêtre.
   */
  setTitleBarTheme(dark: boolean, height?: number): void;
  /** IA de l'app : `apiKey` absente garde la clé enregistrée, `null` l'efface. */
  ai: {
    get(): Promise<DesktopAiView>;
    save(input: { settings: DesktopAiSettings; apiKey?: string | null }): Promise<DesktopAiSaveResult>;
  };
  tools: {
    status(): Promise<DesktopToolsStatus>;
  };
  /** GitHub par le GitHub CLI de la personne : son jeton reste dans le trousseau du système, jamais dans la page. */
  github: {
    repos(): Promise<DesktopResult<DesktopGitHubRepo[]>>;
    /** Le dépôt, ou `null` s'il n'existe pas ou que la personne n'y a pas accès. */
    repo(fullName: string): Promise<DesktopResult<DesktopGitHubRepo | null>>;
    /** Crée le dépôt (avec un README) et rend son `owner/name`. */
    createRepo(input: { name: string; private: boolean }): Promise<DesktopResult<string>>;
    /** Lance la connexion et rend le code à usage unique à saisir sur github.com. */
    signIn(): Promise<DesktopResult<string>>;
    openSignInPage(): Promise<void>;
    waitForSignIn(): Promise<{ ok: true } | { ok: false; error: string }>;
    cancelSignIn(): Promise<void>;
  };
  /**
   * Projets entre la webapp et cet ordinateur : la coque joint la webapp avec la session de l'app, qui ne passe jamais
   * par la page. Le projet est copié ; l'original reste où il était.
   */
  projects: {
    web(): Promise<DesktopResult<DesktopWebWorkspace[]>>;
    /** Copie un projet de la webapp (`workspace`, `projectId`) dans un espace de cet ordinateur (`target`). */
    bring(move: DesktopProjectMove): Promise<DesktopResult<DesktopMovedProject>>;
    /** Copie un projet de cet ordinateur dans un espace de la webapp (`target`). */
    send(move: DesktopProjectMove): Promise<DesktopResult<DesktopMovedProject>>;
    /** Copie un espace entier de la webapp (Brain OS et projets) sur cet ordinateur, comme un nouvel espace. */
    bringWorkspace(input: { workspace: string }): Promise<DesktopResult<DesktopMovedWorkspace>>;
    /** Copie un espace entier de cet ordinateur dans la webapp, comme un nouvel espace. */
    sendWorkspace(input: { workspace: string }): Promise<DesktopResult<DesktopMovedWorkspace>>;
    /** Ouvre une adresse de la webapp dans le navigateur. */
    openWeb(url: string): Promise<void>;
  };
  /** La voix transcrite sur l'ordinateur (R80, R132). Absente là où le moteur n'est pas embarqué (version du Store). */
  readonly voice?: {
    status(): Promise<DesktopVoiceStatus>;
    /** Rejoint la préparation du modèle, ou la lance : il se télécharge seul, une fois, peu après l'ouverture de l'app. */
    download(): Promise<DesktopVoiceResult<void>>;
    /** Avancement du téléchargement ; rend de quoi arrêter l'écoute. */
    onStatus(callback: (status: DesktopVoiceStatus) => void): () => void;
    /** Charge le modèle pendant que la personne parle. */
    prepare(): void;
    /** Échantillons mono à 16 kHz ; rend le texte dit. */
    transcribe(samples: Float32Array): Promise<DesktopVoiceResult<string>>;
  };
  /** Claude Code de la personne et le serveur MCP d'un espace : le jeton personnel va de la page à `claude`. */
  claude: {
    mcpStatus(slug: string): Promise<DesktopResult<DesktopMcpConnection>>;
    connectMcp(input: { slug: string; token: string }): Promise<DesktopResult<void>>;
    disconnectMcp(slug: string): Promise<DesktopResult<void>>;
  };
}

/** Le pont de la coque, ou `null` hors de l'app desktop (build web, rendu serveur, navigateur ordinaire). */
export function desktopBridge(): DesktopBridge | null {
  if (!IS_DESKTOP || globalThis.window === undefined) return null;
  return (globalThis.window as Window & { taskforceDesktop?: DesktopBridge }).taskforceDesktop ?? null;
}

/**
 * Notification du système pour un événement reçu dans l'app desktop (la coque ne la montre que si la fenêtre n'est pas
 * au premier plan). Sans effet sur la webapp.
 */
export function notifySystem(input: { title: string; body?: string | null; path?: string | null }): void {
  desktopBridge()?.notify?.({
    title: input.title,
    ...(input.body ? { body: input.body } : {}),
    ...(input.path ? { path: input.path } : {}),
  });
}
