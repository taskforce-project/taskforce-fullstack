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
 * Un profil du poste (cf. `desktop/src/profiles.ts`) : le travail d'une personne, avec ou sans compte. Plusieurs
 * personnes, ou plusieurs comptes, peuvent avoir le leur sur le même ordinateur.
 */
export interface DesktopProfileSummary {
  id: string;
  /** Le nom donné à l'accueil, sinon celui du compte relié. */
  name: string;
  /** L'adresse du compte relié au profil, ou qui l'a été ; vide s'il n'en a jamais eu. */
  email: string;
  /** Sa dernière ouverture (ISO 8601) ; vide si la coque ne la connaît pas. */
  lastOpened: string;
  /**
   * Relié à un compte : il ne se rouvre qu'en se connectant à ce compte, jamais sous son identité sans elle ; sinon il
   * s'ouvre sous son nom, sans compte (R159, second tour de #568). Absent d'une coque plus ancienne.
   */
  needsSignIn?: boolean;
}

/** Les profils du poste : celui qui est ouvert, et les autres. */
export interface DesktopProfiles {
  current: DesktopProfileSummary | null;
  /** Comptes éteints, le travail d'une version d'avant que la coque a lu y est aussi, relié à son compte. */
  others: DesktopProfileSummary[];
  /** Comptes éteints : du travail d'une version d'avant est sur le poste, et la coque n'a pas pu le lire. */
  earlierUnreadable?: boolean;
}

/**
 * Ce qu'une connexion demande avant d'ouvrir le travail trouvé sur le poste (R159, B1, M1 et M3 de la PR 1) :
 * - `unlinked` : le travail ouvert a été commencé sans compte, peut-être par une autre personne ;
 * - `same-email` : un travail est relié à la même adresse, peut-être d'une autre personne ;
 * - `other-account` : le travail ouvert est relié à un autre compte ; celui-ci ouvrira un espace à part.
 */
export interface DesktopSignInQuestion {
  kind: "unlinked" | "same-email" | "other-account";
  /** L'adresse du compte qui vient de se connecter. */
  email: string;
  /** Le nom du travail trouvé. */
  workName: string;
  /** L'adresse du compte auquel ce travail est relié ; vide s'il n'en a jamais eu. */
  workEmail: string;
  /** Sa dernière ouverture (ISO 8601) ; vide si la coque ne la connaît pas. */
  lastOpened: string;
}

/** La réponse de la personne : relier le travail trouvé, ouvrir un espace à part, ou renoncer à la connexion. */
export type DesktopSignInAnswer = "link" | "separate" | "cancel";

/** Ce que rend une connexion : faite (l'app se relance), une question à poser, ou l'échec dit pour la personne. */
export type DesktopSignInResult =
  | { ok: true; question?: DesktopSignInQuestion }
  | { ok: false; error: string };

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

/** La période d'un abonnement d'équipe : chaque mois, ou chaque année. */
export type DesktopBillingInterval = "MONTH" | "YEAR";

/**
 * Ce que coûte un siège de l'offre Équipe, tel que Stripe le facture (cf. `desktop/src/account.ts`, `billingPrices`) :
 * la devise (ISO 4217, en minuscules), le prix d'un siège par mois et par an dans la plus petite unité de la devise (des
 * centimes), et la TVA : ajoutée, comprise, ou `null` quand l'app n'en sait rien.
 */
export interface DesktopBillingPrices {
  currency: string;
  monthly: number;
  yearly: number;
  vat: "ADDED" | "INCLUDED" | null;
}

/** Les prix que la coque rend, s'ils en ont la forme ; sinon `null`, comme sans prix. */
export function readBillingPrices(value: unknown): DesktopBillingPrices | null {
  if (typeof value !== "object" || value === null) return null;
  const { currency, monthly, yearly, vat } = value as Record<string, unknown>;
  const amount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
  if (typeof currency !== "string" || !/^[a-z]{3}$/.test(currency) || !amount(monthly) || !amount(yearly)) return null;
  if (vat !== null && vat !== "ADDED" && vat !== "INCLUDED") return null;
  return { currency, monthly, yearly, vat };
}

/**
 * Ce que l'app demande pour payer son équipe (cf. `desktop/src/account.ts`, `readCheckoutChoice`) : la période, les
 * sièges (2 à 9999), et le nom de l'équipe à créer quand la personne n'en a pas.
 */
export interface DesktopCheckoutChoice {
  interval: DesktopBillingInterval;
  seats: number;
  team?: string;
}

/**
 * Ce que la coque rend d'une page de Stripe demandée. Refusée, la raison que le service nomme, quand il en nomme une :
 * `PAYMENT_PENDING` dit que la page précédente est payée et que son abonnement n'est pas encore arrivé.
 */
export type DesktopBillingResult = { ok: true } | { ok: false; error: string; refusal?: string };

/**
 * Ce que la coque a pu faire de la relecture de la licence en ligne : relue, hors ligne (ou le service muet), refusée
 * pour trop de demandes (plus tard, la licence gardée reste), ou la session fermée.
 */
export type DesktopLicenseRefresh = "renewed" | "offline" | "limited" | "ended";

/** La réponse de la coque, lue : ce qu'elle ne dit pas (une coque d'avant) compte comme hors ligne. */
export function readLicenseRefresh(value: unknown): DesktopLicenseRefresh {
  return value === "renewed" || value === "limited" || value === "ended" ? value : "offline";
}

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
  /**
   * Les comptes en ligne de la coque (desktop/src/online-accounts.ts) ; absents d'une coque plus ancienne. L'interface ne
   * les montre que si sa construction les allume aussi (lib/desktop-accounts.ts).
   */
  readonly accounts?: boolean;
  /** Déconnecte le compte de cet ordinateur : la coque oublie la session, l'app se relance sur le même travail. */
  signOut(): Promise<void>;
  /**
   * Sans compte jusque-là : la connexion (ou la création du compte, `signUp`) dans le navigateur relie un compte au
   * travail de cet ordinateur, puis l'app se relance. Absent d'une coque plus ancienne.
   */
  signIn?(signUp: boolean): Promise<DesktopSignInResult>;
  /** La réponse à la question d'une connexion ; à `link` ou `separate`, l'app se relance. Absent d'une coque plus ancienne. */
  answerSignIn?(answer: DesktopSignInAnswer): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Le compte du moment : une session fermée en ligne l'a peut-être détaché depuis le lancement. */
  account?(): Promise<DesktopAccountState>;
  /** Les profils du poste. Absent d'une coque plus ancienne. */
  profiles?(): Promise<DesktopProfiles>;
  /** Rouvre le travail d'un autre profil du poste : le compte connecté se détache, l'app se relance. */
  openProfile?(profileId: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Ouvre le compte TaskForce en ligne (mot de passe, double authentification, suppression) dans le navigateur. */
  openAccountPage(): Promise<void>;
  /**
   * Payer l'équipe : la page de paiement de Stripe, ou son portail client, s'ouvre dans le navigateur, avec la session de
   * l'ordinateur ; la licence se relit à la demande pendant que le paiement arrive au service. Absent d'une coque plus
   * ancienne.
   */
  readonly billing?: {
    checkout(choice: DesktopCheckoutChoice): Promise<DesktopBillingResult>;
    portal(): Promise<DesktopBillingResult>;
    refreshLicense(): Promise<unknown>;
    /** Ce que coûte un siège, lu par la coque au service ; absent d'une coque plus ancienne. */
    prices?(): Promise<unknown>;
  };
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
   * La coque a relu la licence du poste (chaque jour, au retour du réseau, au réveil du poste) ; rend de quoi arrêter
   * l'écoute. Absent d'une coque d'avant le renouvellement quotidien.
   */
  onLicenseChanged?(callback: () => void): () => void;
  /** Le bouton « Return to TaskForce » d'une page de Stripe a ramené la fenêtre : l'interface relit l'offre. */
  onBillingReturn?(callback: () => void): () => void;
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
  /**
   * L'alerte de la porte du runner (cf. `desktop/src/runner-gate.ts`) : ce qu'elle a vu changer, et l'accepter comme le
   * fait `npm run accept-settings`. Absent d'une coque plus ancienne.
   */
  readonly runner?: {
    gateHold(): Promise<DesktopGateHold | null>;
    /** Vrai quand l'alerte est levée. */
    acceptSettings(): Promise<DesktopResult<boolean>>;
  };
}

/**
 * L'alerte de la porte du runner qui tient, celle du compte de l'ordinateur : la mission arrêtée (son numéro, et la clé de
 * son issue ; absente d'une coque plus ancienne), quand elle a été posée, les clés des réglages de Claude Code qui ont
 * changé (jamais leurs valeurs), et si c'est la politique du registre de Windows. Posée ailleurs sur l'ordinateur, dans
 * un autre profil ou par un runner lancé à la main, elle n'a ni numéro ni issue ici : `run` est null (F1, #571).
 */
export interface DesktopGateHold {
  run: number | null;
  issue?: string | null;
  at?: string | null;
  keys: string[];
  policy: boolean;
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
