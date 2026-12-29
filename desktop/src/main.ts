import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  screen,
  session,
  shell,
} from "electron";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  ACCOUNT_SERVER,
  accountPageUrl,
  type BillingPage,
  billingError,
  billingPortal,
  billingPrices,
  checkout,
  KNOWN_ACCOUNT_SERVERS,
  license,
  readCheckoutChoice,
  refresh,
  revoke,
  ServiceRefusal,
  SessionEndedError,
  signIn,
  signInError,
} from "./account";
import { aiEnvironment, keySlot, parseAiInput, type AiState } from "./ai";
import { BillingReturn, type AppReturn } from "./billing-return";
import { BACKUPS } from "./backup";
import { connectMcp, disconnectMcp, isPersonalToken, isWorkspaceSlug, mcpConnection } from "./claude";
import { createRepo, DEVICE_PAGE, findRepo, GitHubSignIn, isNewRepoName, isRepoFullName, listRepos } from "./github";
import { licenseFile, licenseKeys, refreshWithLicense, removeLicense, renewLicense, type LicenseOutcome } from "./license";
import { initLog, log } from "./log";
import { APP_ID, readNotice } from "./notify";
import { earlierFolders, findEarlierWork, USERS_QUERY, type EarlierWork } from "./earlier-work";
import { accountsDir, appLogDir, earlierAccountWork, fromStore, profileDataDir, storeDataDir } from "./paths";
import { EmbeddedPostgres } from "./postgres";
import { applyPermissions } from "./permissions";
import {
  linkedAccount,
  listOpening,
  needsAnswer,
  opensWith,
  profileSummary,
  readName,
  signInQuestion,
  type Profile,
  type SignInAnswer,
} from "./profiles";
import { ACCOUNTS_OFF, accountsOn } from "./online-accounts";
import { LicenseRenewal, type RenewalOutcome } from "./renewal";
import { runnerScript } from "./runner";
import { acceptRunnerSettings, gateHome, registerRunnerGate, runnerHome } from "./runner-gate";
import { settings, type Account } from "./settings";
import { signOutOnce } from "./sign-out";
import { keepSpellcheckLocal } from "./spellcheck";
import { AddressTakenError } from "./backend";
import { startStack, type Stack } from "./stack";
import { toolsStatus } from "./tools";
import {
  centeredIn,
  failedStartScreen,
  firstScreen,
  isScreenAction,
  placeFromArgs,
  relaunchArgs,
  SCREEN_SIZE,
  screenHash,
  SCREENS,
  withNote,
  type Point,
  type ScreenState,
} from "./screen";
import { pendingOutcome, readPending, updateScreenRect } from "./update-pending";
import {
  announceInstalled,
  check,
  installNow,
  releaseUpdateScreenOnFirstWindow,
  restartApp,
  SETTLE_MS,
  startUpdater,
  updateState,
  type RestartScreen,
} from "./updater";
import { prepareVoiceInBackground, registerVoice, voiceAvailable } from "./voice";
import {
  integratedTitleBar,
  MAIN_TITLE_BAR_HEIGHT,
  SIGNIN_TITLE_BAR_HEIGHT,
  titleBarHeight,
  screenBackground,
  titleBarOptions,
  titleBarOverlay,
  windowBackground,
} from "./window-chrome";

/**
 * Coque de l'app desktop : le profil de la personne, avec ou sans compte TaskForce (profiles.ts), puis base, backend et
 * interface sur la machine, dans une fenêtre. Une seule instance : relancer l'app ramène la fenêtre ouverte.
 */

let stack: Stack | null = null;
let mainWindow: BrowserWindow | null = null;
/** Le renouvellement de la licence tant que l'app tourne, avec un compte connecté (cf. renewal.ts). */
let renewal: LicenseRenewal | null = null;
/** L'écran de la coque ouvert, s'il y en a un : démarrage, mise à jour, déconnexion, ou leur échec. */
let screenWin: BrowserWindow | null = null;
let quitting = false;
const githubSignIn = new GitHubSignIn();
/**
 * Une connexion depuis les réglages qui attend la réponse de la personne (profiles.ts, `needsAnswer`) : le compte et sa
 * session, gardés le temps de la question.
 */
let pendingSignIn: { account: Account; sessionToken: string } | null = null;

const staticPage = (name: string): string => join(__dirname, "..", "static", name);

/** Les comptes en ligne (cf. online-accounts.ts) : éteints, la coque n'appelle jamais notre service. */
const ACCOUNTS = accountsOn(process.env, app.isPackaged);

// Développement : `TF_DESKTOP_USER_DATA` isole les réglages et les données d'essai de ceux de l'app installée.
if (!app.isPackaged && process.env.TF_DESKTOP_USER_DATA) app.setPath("userData", process.env.TF_DESKTOP_USER_DATA);
// Version du Microsoft Store : réglages et données dans le dossier du paquet (cf. storeDataDir), avant le verrou
// d'instance unique, qui en dépend.
const storeData = fromStore() ? storeDataDir(process.execPath, process.env.LOCALAPPDATA) : null;
if (storeData) app.setPath("userData", storeData);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", bringToFront);
  app.whenReady().then(main).catch(fatal);
}

/** La fenêtre de l'app, ou l'écran de la coque tant qu'elle n'est pas là, au premier plan. */
function bringToFront(): void {
  const window = mainWindow ?? BrowserWindow.getAllWindows()[0];
  if (window) {
    if (window.isMinimized()) window.restore();
    window.focus();
  }
}

/**
 * Le retour d'une page de Stripe, par son bouton « Return to TaskForce » : la fenêtre de l'app revient au premier plan,
 * et l'interface relit l'offre en ligne. Windows ne laisse une app revenir devant le navigateur que si elle passe un
 * instant au-dessus des autres fenêtres.
 */
function returnFromStripe(): void {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  log.info("Back from a Stripe page");
  if (window.isMinimized()) window.restore();
  window.setAlwaysOnTop(true);
  window.show();
  window.setAlwaysOnTop(false);
  window.focus();
  window.webContents.send("desktop:billing-return");
}

/** Le retour des pages de Stripe, ouvert à l'ouverture de chacune (cf. billing-return.ts). */
const billingReturn = new BillingReturn(returnFromStripe);

/**
 * Le retour d'une connexion à un outil : la fenêtre de l'app revient au premier plan, sur la page du retour, où l'app,
 * connectée, finit la connexion (seule la personne qui l'a lancée le peut), comme sur le web. Une page de l'app
 * seulement : un chemin sur l'origine de la fenêtre.
 */
function returnFromTool(path: string | null): void {
  bringToFront();
  if (!path || !path.startsWith("/") || path.startsWith("//") || !stack || !mainWindow || mainWindow.isDestroyed()) return;
  void mainWindow.loadURL(stack.origin + path);
}

async function main(): Promise<void> {
  initLog(appLogDir());
  log.info(`TaskForce ${app.getVersion()} starting (${process.platform}, Electron ${process.versions.electron})`);
  // Le paquet du Store porte déjà l'identité de l'app : la remplacer enverrait les notifications au nom d'une app sans
  // raccourci dans le menu Démarrer, et Windows les ignorerait.
  if (process.platform === "win32" && !fromStore()) app.setAppUserModelId(APP_ID);
  Menu.setApplicationMenu(buildMenu());
  registerIpc();
  registerVoice(() => mainWindow);
  releaseUpdateScreenOnFirstWindow();
  // Micro pour la seule origine de la fenêtre ; ce que l'interface n'utilise pas est refusé (cf. permissions.ts).
  applyPermissions(session.defaultSession, () => stack?.origin ?? null, voiceAvailable());
  // Le correcteur d'orthographe ne télécharge aucun dictionnaire (cf. spellcheck.ts).
  keepSpellcheckLocal(session.defaultSession);

  // La première fenêtre s'ouvre là où était l'écran d'avant, et dit d'abord ce qu'il disait : celui de l'installeur qui
  // passe la main après une mise à jour, ou celui de l'instance qui s'est relancée.
  const place = initialPlace();
  const pending = readPending(app.getPath("userData"));
  const first = firstScreen(pending && { outcome: pendingOutcome(pending, app.getVersion()), version: pending.version });

  // Le profil du poste, et son compte s'il y en a un. Un compte connecté par un autre service de comptes (développement,
  // changement d'adresse) se détache : le travail reste, une connexion le relie de nouveau.
  let profile = settings.profile();
  let account = settings.account();
  if (account && account.issuer !== ACCOUNT_SERVER) {
    log.info("The account comes from another account service: signed out of this computer, the work stays");
    forgetLicense(profile?.id);
    settings.unlinkAccount();
    account = undefined;
  }
  let welcome: BrowserWindow | null = null;
  // La relecture du lancement, pendant que l'app démarre, est le premier renouvellement (cf. `startRenewal`) : la
  // déconnexion l'attend comme les suivants. Elle a pu finir après la première lecture de la fenêtre (un réseau lent) :
  // comme après chacun, l'interface relit ce que vaut la licence, et voit par exemple l'horloge remise d'accord par la
  // licence neuve.
  let refreshed: Promise<void> = Promise.resolve();
  if (!ACCOUNTS) {
    // Comptes éteints : le profil s'ouvre avec le compte qu'il garde, comme hors ligne, sans rien demander au service.
    if (!profile) ({ profile, account, window: welcome } = await welcomeWindow(place));
    log.info("Online accounts are off: the account service is never called");
  } else if (!profile) {
    ({ profile, account, window: welcome } = await welcomeWindow(place));
    // Connecté à l'accueil : la licence de son équipe se demande tout de suite, pendant que l'app démarre.
    if (account) refreshed = startRenewal(profile);
  } else if (account && (!account.profile || account.avatarUrl === undefined)) {
    // Compte connecté par une version qui ne gardait pas les réglages ou la photo du compte en ligne : on les relit
    // avant de démarrer, pour que l'app les reprenne dès ce lancement (hors ligne, elle démarre sans).
    const state = await refreshAccount(profile, account);
    if (state === "ended") {
      sessionEnded();
      account = undefined;
    } else {
      account = settings.account() ?? account;
      void startRenewal(profile, state === "valid" ? "renewed" : "offline");
    }
  } else if (account) {
    refreshed = startRenewal(profile);
  }
  settings.touch(profile.id);
  if (!(await openApp(profile, account, welcome, first, place))) {
    // La pile n'a pas démarré : rien ne se renouvelle derrière l'écran de l'échec. La relecture du lancement finit, et
    // « continuer sans le compte » l'attend avant d'effacer la licence.
    void renewal?.stop();
    return;
  }
  await refreshed;
  powerMonitor.on("resume", () => void renewal?.wake());
  startUpdater();
  prepareVoiceInBackground();
}

/**
 * La place de la première fenêtre, en points : celle que l'instance d'avant a donnée en se relançant (déconnexion, nouvel
 * essai), ou celle de la fenêtre de l'installeur encore à l'écran après une mise à jour. Sinon, centrée.
 */
function initialPlace(): Point | null {
  const given = placeFromArgs(process.argv);
  if (given) return given;
  if (process.platform !== "win32") return null;
  const rect = updateScreenRect(app.getPath("userData"));
  if (!rect) return null;
  const { x, y } = screen.screenToDipRect(null, rect);
  return { x, y };
}

/**
 * Relit le compte en ligne et prolonge sa session ; hors ligne, l'app continue avec le compte connu. `ended` : la
 * session a été fermée en ligne (page du compte, expirée, compte désactivé), le compte se détache du profil.
 * `offline` aussi quand le compte a répondu mais pas la route de la licence : son renouvellement est à refaire.
 */
async function refreshAccount(profile: Profile, account: Account): Promise<"valid" | "ended" | "offline" | "limited"> {
  const sessionToken = settings.secret(profile.id, "sessionToken");
  if (!sessionToken) return "ended";
  return refreshWithLicense(
    () => refresh(sessionToken),
    (fresh) => {
      if (fresh.subject === account.subject) settings.setAccount(fresh);
    },
    () => updateLicense(profile.id, sessionToken),
    (message) => log.warn(message),
  );
}

/**
 * La licence de l'équipe du compte, relue avec lui (cf. license.ts) : rangée dans le dossier du profil si elle s'ouvre
 * avec les clés de l'app, ou effacée quand le compte n'est dans aucune équipe active. Hors ligne, ou le service
 * indisponible, la licence gardée reste : elle vaut 30 jours, puis la grâce.
 */
async function updateLicense(profileId: string, sessionToken: string): Promise<LicenseOutcome> {
  const keys = licenseKeys(process.env, app.isPackaged);
  return renewLicense(licenseFile(profileDataDir(profileId)), () => license(sessionToken), keys, (message) =>
    log.warn(message),
  );
}

/**
 * La licence relue chaque jour tant que l'app tourne, au retour du réseau et au réveil du poste (conception §2.4),
 * avec le compte : l'interface relit ce qu'elle vaut après chaque relecture. Une session fermée en ligne détache le
 * compte et arrête le renouvellement. Sans `first`, il commence par la relecture du lancement, tout de suite, et rend
 * sa fin ; avec, elle est déjà faite et l'a donné.
 */
function startRenewal(profile: Profile, first?: RenewalOutcome): Promise<void> {
  void renewal?.stop();
  renewal = new LicenseRenewal(async () => {
    const account = settings.account();
    if (!account) return "ended";
    const state = await refreshAccount(profile, account);
    if (state === "ended") sessionEnded();
    // Hors ligne, ou le service qui demande d'attendre : rien n'a changé, l'interface n'a rien à relire.
    if (state !== "offline" && state !== "limited") licenseChanged();
    return state === "valid" ? "renewed" : state;
  }, () => net.isOnline());
  return renewal.start(first);
}

/**
 * Ouvre dans le navigateur une page de Stripe demandée au service avec la session du poste, avec le chemin de retour
 * vers l'app que la coque ouvre pour elle (cf. billing-return.ts), fermé si la page ne s'ouvre pas. Une session fermée
 * en ligne se dit par la relecture du compte, comme chaque jour : le compte se détache du poste.
 */
async function openBillingPage(
  what: string,
  kind: BillingPage,
  page: (sessionToken: string, back: AppReturn | null) => Promise<string>,
): Promise<{ ok: true } | { ok: false; error: string; refusal?: string }> {
  const profile = stack?.profile ?? settings.profile();
  const sessionToken = profile && settings.account() ? settings.secret(profile.id, "sessionToken") : undefined;
  if (!sessionToken) return { ok: false, error: "Sign in to your TaskForce account first." };
  const back = await billingReturn.open();
  try {
    await shell.openExternal(await page(sessionToken, back));
    log.info(`${what} opened in the browser${back ? "" : ", without a way back: the return ports are in use"}`);
    return { ok: true };
  } catch (error) {
    void billingReturn.close();
    log.warn(`${what} failed: ${(error as Error).message}`);
    if (error instanceof SessionEndedError) void renewal?.wake();
    // La raison que le service nomme passe à l'interface : un paiement déjà fait s'y attend, au lieu de se refaire.
    const refusal = error instanceof ServiceRefusal ? error.refusal : undefined;
    return { ok: false, error: billingError((error as Error).message, kind), ...(refusal ? { refusal } : {}) };
  }
}

/** L'interface relit ce que vaut la licence (cf. license-store.ts) : la coque vient de la relire, ou de l'effacer. */
function licenseChanged(): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:license-changed");
}

/**
 * Le compte se détache du profil (déconnexion, autre travail, continuer sans le compte) : le renouvellement s'arrête, et
 * la relecture en cours finit d'abord, celle du lancement comprise ; la licence s'efface après elle, qui ne peut plus la
 * réécrire, ni ranger le compte relu dans le profil ouvert ensuite. L'attente est bornée : la session, puis la licence,
 * chacune en 20 secondes au plus (`ANSWER_TIMEOUT_MS`, account.ts).
 */
function stopRenewal(): Promise<void> {
  const stopping = renewal?.stop() ?? Promise.resolve();
  renewal = null;
  return stopping;
}

/** Le compte se détache du profil : sa licence, liée à la session de ce poste, ne vaut plus et s'efface. */
function forgetLicense(profileId: string | undefined): void {
  if (profileId) removeLicense(licenseFile(profileDataDir(profileId)));
}

/**
 * Session fermée en ligne (déconnectée depuis la page du compte, expirée, compte désactivé) : le compte se détache du
 * profil et l'app continue sans compte, sur le même travail ; une connexion depuis les réglages le relie de nouveau.
 */
function sessionEnded(): void {
  log.info("Session ended online: the account is signed out of this computer, the work stays");
  forgetLicense(settings.profile()?.id);
  settings.unlinkAccount();
}

/**
 * Comptes éteints : le travail des versions d'avant, sans profil (earlier-work.ts), lu une fois par lancement, et relu
 * quand l'un d'eux est devenu un profil. Comptes allumés, une connexion le retrouve : rien à lire.
 */
let earlier: Promise<EarlierWork[]> | null = null;

function earlierWork(): Promise<EarlierWork[]> {
  if (ACCOUNTS) return Promise.resolve([]);
  earlier ??= findEarlierWork(earlierFolders(accountsDir(), settings.profiles().map((profile) => profile.id)), {
    openableIds: settings.idsWithDatabaseKey(),
    query: (folder, subject) =>
      new EmbeddedPostgres(join(accountsDir(), folder), settings.secret(subject, "databasePassword") ?? "")
        .readOnce(USERS_QUERY)
        .catch((error: Error) => {
          log.warn(`Work from an earlier version could not be read: ${error.message}`);
          throw error;
        }),
    issuer: ACCOUNT_SERVER,
  }).then((found) => {
    const readable = found.filter((work) => work.account !== undefined).length;
    if (found.length > 0) log.info(`Work from an earlier version on this computer: ${readable} of ${found.length} can open`);
    return found;
  });
  return earlier;
}

/**
 * Le travail d'avant que la personne a confirmé devient un profil du poste, ouvert au prochain lancement : relié au
 * compte lu, sans compte connecté, sans session ni licence (settings.ts, `addEarlierWork`). `undefined` s'il n'est
 * plus là, ou si sa lecture n'a pas trouvé de compte sûr.
 */
async function openEarlierWork(chosen: (work: EarlierWork) => boolean): Promise<Profile | undefined> {
  const work = (await earlierWork()).find((candidate) => candidate.account !== undefined && chosen(candidate));
  if (!work?.account || !settings.addEarlierWork(work.account)) return undefined;
  earlier = null;
  forgetLicense(work.account.subject);
  log.info("Work from an earlier version is now a profile of this computer, linked to its account");
  return settings.switchProfile(work.account.subject);
}

/**
 * L'accueil, au premier lancement sur un poste : commencer sans compte, un nom suffit (le CEO, 06/12/2026 : compte
 * facultatif), ou se connecter. Se résout une fois le profil ouvert, la fenêtre encore ouverte (cf. `openApp`).
 */
function welcomeWindow(place: Point | null): Promise<{ profile: Profile; account: Account | undefined; window: BrowserWindow }> {
  return new Promise((resolve) => {
    // Comme la page de connexion de la webapp : la peinture et l'app à gauche, l'accueil à droite.
    const window = shellWindow({ place, title: "Welcome to TaskForce", preload: "signin-preload.js", controls: true });
    // Un dossier d'avant le compte facultatif, sans profil : la personne l'avait avec un compte. Comptes allumés, une
    // connexion le retrouve. Éteints, l'accueil propose, au-dessus du nom, d'ouvrir celui dont la base nomme le compte,
    // ou dit où écrire (`signin:earlier`).
    const query: Record<string, string> = {};
    if (ACCOUNTS && earlierAccountWork()) query.earlier = "1";
    if (ACCOUNTS) query.accounts = "1";
    void earlierWork();
    void window.loadFile(staticPage("signin.html"), { query });

    ipcMain.removeHandler("signin:earlier");
    ipcMain.handle("signin:earlier", async () => {
      const found = await earlierWork();
      return {
        offers: found.flatMap((work) => (work.account ? [{ folder: work.folder, email: work.account.email }] : [])),
        unreadable: found.some((work) => work.account === undefined),
      };
    });
    ipcMain.removeHandler("signin:open-earlier");
    ipcMain.handle("signin:open-earlier", async (_event, folder: unknown) => {
      const profile = typeof folder === "string" ? await openEarlierWork((work) => work.folder === folder) : undefined;
      if (!profile) return { ok: false, error: "This work is no longer on this computer." };
      resolve({ profile, account: undefined, window });
      return { ok: true };
    });

    ipcMain.removeHandler("signin:local");
    ipcMain.handle("signin:local", (_event, input: unknown) => {
      const name = readName(input);
      if (!name) return { ok: false, error: "Enter your name, up to 60 characters." };
      const profile = settings.startWithoutAccount(name);
      log.info("Started without an account");
      resolve({ profile, account: undefined, window });
      return { ok: true };
    });
    ipcMain.removeHandler("signin:start");
    ipcMain.handle("signin:start", async (_event, signUp: unknown) => {
      if (!ACCOUNTS) return { ok: false, error: ACCOUNTS_OFF };
      try {
        const result = await signIn(openBrowser, signUp === true);
        const profile = settings.signedIn(result.account, result.sessionToken);
        log.info("Signed in");
        resolve({ profile, account: result.account, window });
        return { ok: true };
      } catch (error) {
        log.warn(`Sign-in failed: ${(error as Error).message}`);
        return { ok: false, error: signInError((error as Error).message) };
      }
    });
    window.on("closed", () => {
      if (!settings.profile()) app.quit();
    });
  });
}

/**
 * Ouvre la page de connexion dans le navigateur par défaut. En développement, `TF_DESKTOP_SIGNIN_IN_LOG=1` l'écrit
 * seulement dans le journal, pour la suivre dans un autre navigateur (tests de bout en bout).
 */
function openBrowser(url: string): Promise<void> {
  if (!app.isPackaged && process.env.TF_DESKTOP_SIGNIN_IN_LOG === "1") {
    log.info(`Sign-in page: ${url}`);
    return Promise.resolve();
  }
  return shell.openExternal(url);
}

/**
 * Une fenêtre de la coque hors de la fenêtre principale : la taille, le fond et le thème de la connexion, à `place` ou au
 * centre de l'écran principal. Les boutons du système sur la seule connexion (`controls`) : un écran d'attente n'en a
 * pas, comme la fenêtre de l'installeur qui le relaie. Montrée une fois peinte, images décodées : elle s'ouvre par-dessus
 * l'écran d'avant, à l'identique, et seule la droite change.
 */
function shellWindow(options: { place: Point | null; title: string; preload: string; controls: boolean; toFront?: boolean }): BrowserWindow {
  const dark = nativeTheme.shouldUseDarkColors;
  const { x, y } = options.place ?? centeredIn(screen.getPrimaryDisplay().workArea);
  const window = new BrowserWindow({
    ...SCREEN_SIZE,
    x,
    y,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    minimizable: options.controls,
    show: false,
    title: options.title,
    backgroundColor: screenBackground(dark),
    // Sans barre de titre, avec le cadre du système : Windows 11 en arrondit les coins.
    ...(options.controls
      ? titleBarOptions(process.platform, dark, SIGNIN_TITLE_BAR_HEIGHT)
      : integratedTitleBar(process.platform) ? { titleBarStyle: "hidden" as const } : { frame: false }),
    webPreferences: { preload: join(__dirname, options.preload), contextIsolation: true, sandbox: true },
  });
  // À 125 %, la taille donnée à la création laisse une page de 1004 x 644 points ; celle du contenu, donnée ensuite, est
  // exacte : la page fait celle de l'écran que l'installeur dessine.
  window.setContentSize(SCREEN_SIZE.width, SCREEN_SIZE.height);
  window.setMenuBarVisibility(false);
  lockNavigation(window, null);
  window.once("ready-to-show", () => {
    void window.webContents
      .executeJavaScript("Promise.all([...document.images].map((image) => image.decode().catch(() => undefined)))")
      .catch(() => undefined)
      .finally(() => {
        if (window.isDestroyed()) return;
        if (options.toFront) {
          // Après la connexion, la personne est dans son navigateur : Windows ne laisse une app revenir au premier plan
          // que si elle passe un instant au-dessus des autres fenêtres.
          window.setAlwaysOnTop(true);
          window.show();
          window.setAlwaysOnTop(false);
          window.focus();
        } else {
          window.show();
        }
      });
  });
  return window;
}

/** L'écran de la coque (static/splash.html) : ce qui fait attendre, ou ce qui a échoué et ses actions (`screen:act`). */
function openScreen(state: ScreenState, place: Point | null, toFront = false): BrowserWindow {
  const window = shellWindow({ place, title: "TaskForce", preload: "screen-preload.js", controls: false, toFront });
  screenWin = window;
  window.on("closed", () => {
    if (screenWin === window) screenWin = null;
  });
  void window.loadFile(staticPage("splash.html"), { hash: screenHash(state) });
  return window;
}

/** Ce que dit l'écran ouvert : seule l'adresse change, la page reste (pas de rechargement, le panneau ne bouge pas). */
function showScreen(window: BrowserWindow, state: ScreenState): void {
  if (!window.isDestroyed()) void window.loadFile(staticPage("splash.html"), { hash: screenHash(state) });
}

/** Les fenêtres qui ont laissé leur place : elles se ferment, aucun écran ne les reprend. */
const leaving = new WeakSet<BrowserWindow>();

/** `next` prend la place de `previous`, qui se ferme une fois `next` entièrement apparue par-dessus. */
function closeWhenShown(next: BrowserWindow, previous: BrowserWindow): void {
  leaving.add(previous);
  const close = () => setTimeout(() => {
    if (!previous.isDestroyed()) previous.close();
  }, SETTLE_MS);
  if (next.isVisible()) close();
  else next.once("show", close);
}

/** L'écran de la coque à l'écran, s'il y en a un qui reste. */
function currentScreen(): BrowserWindow | null {
  return screenWin && !screenWin.isDestroyed() && !leaving.has(screenWin) ? screenWin : null;
}

/** Résolue quand la fenêtre est à l'écran, ou au plus tard après `timeoutMs`. */
function shown(window: BrowserWindow, timeoutMs: number): Promise<void> {
  if (window.isVisible()) return Promise.resolve();
  return new Promise((resolve) => {
    window.once("show", () => setTimeout(resolve, SETTLE_MS));
    setTimeout(resolve, timeoutMs).unref();
  });
}

/**
 * L'écran de la coque à la place de la fenêtre principale (mise à jour, déconnexion), au centre de l'écran où elle était.
 * Elle se ferme une fois l'écran à l'écran : l'app n'a jamais zéro fenêtre, ce qui la ferait quitter.
 */
async function screenOver(previous: BrowserWindow | null, state: ScreenState): Promise<BrowserWindow> {
  let window = currentScreen();
  if (window) {
    showScreen(window, state);
  } else {
    const display = previous && !previous.isDestroyed() ? screen.getDisplayMatching(previous.getBounds()) : screen.getPrimaryDisplay();
    window = openScreen(state, centeredIn(display.workArea));
  }
  await shown(window, 2_000);
  if (previous && !previous.isDestroyed()) previous.close();
  return window;
}

/** La poignée de la fenêtre, pour l'installeur qui la remplace (Windows) ; `null` ailleurs. */
function nativeHandle(window: BrowserWindow): string | null {
  if (process.platform !== "win32" || window.isDestroyed()) return null;
  const handle = window.getNativeWindowHandle();
  return handle.length >= 8 ? handle.readBigUInt64LE(0).toString() : handle.readUInt32LE(0).toString();
}

/**
 * Avant d'installer une mise à jour (« Restart now », cf. `installNow` dans updater.ts) : l'écran de la coque remplace la
 * fenêtre pendant que la pile s'arrête proprement. Il reste jusqu'à ce que la fenêtre de l'installeur, dessinée à
 * l'identique à sa place (installer.nsh, mêmes phrases), prenne le relais : elle la trouve par la poignée rendue ici.
 */
async function prepareUpdate(version: string): Promise<string | null> {
  quitting = true;
  const window = await screenOver(mainWindow, SCREENS.installing(version));
  await stopStack();
  return nativeHandle(window);
}

/**
 * Redémarre l'app sans mise à jour (déconnexion, session fermée, nouvel essai) : si la pile tourne, l'écran de la coque
 * dit `stopping` pendant qu'elle s'arrête (ou garde ce qu'il dit, sans `stopping`) ; l'app se relance ensuite à sa place.
 */
async function relaunchApp(stopping: ScreenState | null): Promise<void> {
  quitting = true;
  if (stack) {
    if (stopping || !currentScreen()) await screenOver(mainWindow, stopping ?? SCREENS.signingOut);
    await stopStack();
  }
  const place = currentScreen()?.getBounds() ?? null;
  app.relaunch({ args: relaunchArgs(process.argv.slice(1), place) });
  app.quit();
}

/** Ce que l'écran fait pour redémarrer, par la mise à jour ou par une relance (cf. updater.ts). */
const restart: RestartScreen = { prepare: prepareUpdate, relaunch: () => relaunchApp(SCREENS.signingOut) };

/** Le même redémarrage après une connexion depuis l'app : le backend reçoit l'identité du compte à son démarrage. */
const signingIn: RestartScreen = { prepare: prepareUpdate, relaunch: () => relaunchApp(SCREENS.signingIn) };

/** Le même redémarrage pour rouvrir le travail d'un autre profil du poste. */
const switching: RestartScreen = { prepare: prepareUpdate, relaunch: () => relaunchApp(SCREENS.switching) };

/**
 * « Sign out », une déconnexion à la fois (cf. sign-out.ts) : l'écran de la coque le dit avant les attentes. Le compte se
 * détache avant le redémarrage : l'app rouverte, par la relance ou par l'installeur d'une mise à jour prête (cf.
 * `restartApp`), rouvre le même travail, sans compte. La licence s'efface après la relecture en cours. Un échec
 * ensuite se dit dans l'écran, avec ses actions : « Try again » reprend la déconnexion (`signout`, cf. `screen:act`),
 * et l'écran repasse à « Signing out », même si la pile s'est déjà arrêtée.
 */
const signOut = signOutOnce({
  show: () => (stack || currentScreen()
    ? screenOver(mainWindow, SCREENS.signingOut).catch((error: Error) => log.warn(`Sign-out screen failed: ${error.message}`))
    : Promise.resolve()),
  stopRenewal,
  revoke: async () => {
    const profile = stack?.profile ?? settings.profile();
    if (!profile || !settings.account()) return;
    const sessionToken = settings.secret(profile.id, "sessionToken");
    if (sessionToken) await revoke(sessionToken).catch((error: Error) => log.warn(`Revoke failed: ${error.message}`));
  },
  forget: () => {
    forgetLicense((stack?.profile ?? settings.profile())?.id);
    settings.unlinkAccount();
    log.info("Signed out");
  },
  restart: () => restartApp(restart),
  failed: (error) => {
    log.error(`Sign-out failed: ${error.stack ?? error.message}`);
    const current = currentScreen();
    if (current) showScreen(current, SCREENS.signOutFailed(error.message));
  },
});

/**
 * Démarre la pile du profil derrière l'écran de la coque, puis ouvre la fenêtre de l'app. La fenêtre précédente
 * (accueil) laisse sa place à l'écran, qui s'ouvre à l'identique par-dessus : seule la droite change. `false` si la
 * pile n'a pas démarré : l'écran le dit, avec ses actions.
 */
async function openApp(profile: Profile, account: Account | undefined, previous: BrowserWindow | null, first: ScreenState,
                       place: Point | null): Promise<boolean> {
  const splash = openScreen(first, previous ? previous.getBounds() : place, previous !== null);
  if (previous) closeWhenShown(splash, previous);
  try {
    // Le retour d'une connexion à un outil ramène la fenêtre de l'app, sur la page où elle finit la connexion.
    stack = await startStack(profile, account, (text) => showScreen(splash, withNote(first, text)), returnFromTool, ACCOUNTS);
  } catch (error) {
    log.error(`Start failed: ${(error as Error).stack ?? error}`);
    // L'échec se dit dans l'écran, à la place des étapes : essayer encore, ouvrir les journaux, quitter. L'adresse du
    // compte déjà portée par une autre personne de ce travail : continuer sans le compte (R159, M4 de la PR 1).
    quitting = true;
    showScreen(splash, failedStartScreen(error as Error, error instanceof AddressTakenError, account, profile.account));
    return false;
  }

  // Avant sa page, la fenêtre suit le thème du système : l'interface aussi, tant que la personne n'en a pas choisi un.
  const dark = nativeTheme.shouldUseDarkColors;
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: "TaskForce",
    backgroundColor: windowBackground(dark),
    // Le thème de l'interface est connu une fois la page chargée : elle l'envoie (desktop:title-bar-theme).
    ...titleBarOptions(process.platform, dark, MAIN_TITLE_BAR_HEIGHT),
    webPreferences: { preload: join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
  });
  // Le menu reste pour ses raccourcis (copier, zoom, recharger) ; sa barre n'apparaît pas.
  mainWindow.setMenuBarVisibility(false);
  lockNavigation(mainWindow, stack.origin);
  mainWindow.once("ready-to-show", () => {
    if (!mainWindow) return;
    if (previous) {
      // Après la connexion, la personne est dans son navigateur : Windows ne laisse une app revenir au premier plan que
      // si elle passe un instant au-dessus des autres fenêtres.
      mainWindow.setAlwaysOnTop(true);
      mainWindow.show();
      mainWindow.setAlwaysOnTop(false);
      mainWindow.focus();
    } else {
      mainWindow.show();
    }
    closeWhenShown(mainWindow, splash);
  });
  mainWindow.on("closed", () => (mainWindow = null));
  // Premier lancement d'une nouvelle version : la fenêtre le dit à son ouverture, plus de notification du système.
  if (stack.updateNotice) announceInstalled(stack.updateNotice);
  await mainWindow.loadURL(stack.origin);
  return true;
}

/**
 * La fenêtre ne quitte jamais l'app : un lien interne ouvert « dans un nouvel onglet » s'ouvre dans la fenêtre, les
 * liens externes (http, https, mailto) et les fichiers (téléchargements, aperçus) dans le navigateur ; le reste est
 * refusé.
 */
function lockNavigation(window: BrowserWindow, origin: string | null): void {
  const external = (url: string) => {
    if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url);
  };
  const internal = (url: string) => origin !== null && (url === origin || url.startsWith(origin + "/"));
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (internal(url) && !url.startsWith(origin + "/api/")) void window.loadURL(url);
    else external(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (internal(url)) return;
    event.preventDefault();
    external(url);
  });
}

function registerIpc(): void {
  ipcMain.on("desktop:bootstrap", (event) => {
    event.returnValue = {
      launchToken: stack?.launchToken ?? "",
      version: app.getVersion(),
      platform: process.platform,
      email: stack?.account?.email ?? "",
      // Un compte était connecté au démarrage ; `desktop:account` dit l'état du moment.
      signedIn: stack?.account !== undefined,
      // Compte déjà configuré sur la webapp : l'interface ne remontre pas l'accueil des nouveaux comptes.
      onboardedOnline: stack?.account?.profile?.onboardingCompleted === true,
      // Qui installe les mises à jour : l'app elle-même, ou le Microsoft Store pour sa version Store.
      updates: fromStore() ? "store" : "app",
      // La voix transcrite sur la machine, là où le moteur est embarqué (cf. voice.ts).
      voice: voiceAvailable(),
      // Les comptes en ligne : éteints, l'interface ne propose ni connexion ni paiement (cf. online-accounts.ts).
      accounts: ACCOUNTS,
    };
  });
  ipcMain.handle("desktop:account-page", () => (ACCOUNTS ? shell.openExternal(accountPageUrl()) : undefined));
  // Payer l'équipe du compte : la page de paiement de Stripe, ou son portail client, dans le navigateur (conception §3.4).
  // La licence ne vient pas de la page : le service la rend une fois que Stripe lui a dit le paiement, et l'interface
  // demande à la coque de la relire (`desktop:license-refresh`) pendant qu'elle attend.
  ipcMain.handle("desktop:billing-checkout", async (_event, input: unknown) => {
    if (!ACCOUNTS) return { ok: false, error: ACCOUNTS_OFF };
    const choice = readCheckoutChoice(input);
    if (!choice) return { ok: false, error: "Choose monthly or yearly, and 2 seats or more." };
    return openBillingPage("Checkout", "checkout", (sessionToken, back) => checkout(sessionToken, choice, back));
  });
  ipcMain.handle("desktop:billing-portal", () =>
    (ACCOUNTS ? openBillingPage("Billing portal", "portal", billingPortal) : { ok: false, error: ACCOUNTS_OFF }));
  // Ce que coûte un siège, tel que Stripe le facture : le dialogue du paiement le montre, ou dit que Stripe le montrera.
  ipcMain.handle("desktop:billing-prices", () => (ACCOUNTS ? billingPrices() : null));
  // Relire la licence tout de suite, comme au réveil du poste : l'interface attend celle du paiement, ou la personne a
  // demandé si son offre a changé. Rend ce que la relecture a donné, que la carte de l'offre dit.
  ipcMain.handle("desktop:license-refresh", async () => (renewal ? renewal.wake() : "offline"));
  // Le compte du profil ouvert, lu à l'instant : une session fermée en ligne l'a peut-être détaché depuis le lancement.
  ipcMain.handle("desktop:account", () => {
    const account = settings.account();
    return { signedIn: account !== undefined, email: account?.email ?? "" };
  });
  // Se connecter depuis l'app, sans compte jusque-là : le compte se relie au profil que trouve la connexion (profiles.ts,
  // `signInMatch`), puis l'app se relance pour que le backend reçoive son identité. Le travail d'une autre personne, ou
  // fait sans compte, ne se relie qu'avec l'accord de la personne : la question part à l'interface, qui répond.
  ipcMain.handle("desktop:sign-in", async (_event, signUp: unknown) => {
    if (!ACCOUNTS) return { ok: false, error: ACCOUNTS_OFF };
    if (settings.account()) return { ok: false, error: "You're already signed in." };
    try {
      const result = await signIn(openBrowser, signUp === true);
      const match = settings.signInMatch(result.account);
      if (needsAnswer(match)) {
        pendingSignIn = result;
        log.info(`Signed in from the app: asking before opening the work (${match.kind})`);
        return { ok: true, question: signInQuestion(match, linkedAccount(result.account)) };
      }
      settings.signedIn(result.account, result.sessionToken);
      log.info("Signed in from the app");
      setImmediate(() => void restartApp(signingIn));
      return { ok: true };
    } catch (error) {
      log.warn(`Sign-in failed: ${(error as Error).message}`);
      return { ok: false, error: signInError((error as Error).message) };
    }
  });
  // La réponse à la question d'une connexion : relier le travail trouvé, ouvrir un espace à part, ou renoncer (la
  // session ouverte se ferme alors, rien ne change).
  ipcMain.handle("desktop:sign-in-answer", async (_event, answer: unknown) => {
    const pending = pendingSignIn;
    pendingSignIn = null;
    if (!ACCOUNTS) return { ok: false, error: ACCOUNTS_OFF };
    if (!pending) return { ok: false, error: "The sign-in expired. Try again." };
    if (answer !== "link" && answer !== "separate") {
      await revoke(pending.sessionToken).catch((error: Error) => log.warn(`Revoke failed: ${error.message}`));
      log.info("Sign-in cancelled before opening the work");
      return { ok: true };
    }
    settings.signedIn(pending.account, pending.sessionToken, answer as SignInAnswer);
    log.info(`Signed in from the app (${answer})`);
    setImmediate(() => void restartApp(signingIn));
    return { ok: true };
  });
  // Les profils du poste : le travail ouvert, et celui des autres personnes ou comptes, à rouvrir depuis les réglages.
  // Comptes éteints, le travail d'une version d'avant s'y ajoute quand sa base nomme son compte : il s'ouvre comme les
  // autres, après la confirmation qui nomme le compte. Celui qui ne se lit pas est signalé, pour dire où écrire.
  ipcMain.handle("desktop:profiles", async () => {
    const currentId = stack?.profile.id ?? settings.profile()?.id;
    const all = settings.profiles();
    const current = all.find((profile) => profile.id === currentId);
    const found = await earlierWork();
    const earlierOthers = found.flatMap((work) =>
      (work.account ? [profileSummary({ id: work.account.subject, account: work.account })] : []));
    return {
      current: current ? profileSummary(current) : null,
      others: [...all.filter((profile) => profile.id !== currentId).map(profileSummary), ...earlierOthers]
        .sort((a, b) => b.lastOpened.localeCompare(a.lastOpened)),
      earlierUnreadable: found.some((work) => work.account === undefined),
    };
  });
  // Rouvrir le travail d'un autre profil du poste (R159, second tour) : un travail relié à un compte ne s'ouvre qu'en se
  // connectant à ce compte, jamais sous son identité sans elle ; un travail sans compte s'ouvre sous son identité locale.
  // Le compte connecté se détache d'abord (il appartient au profil ouvert), puis l'app se relance sur l'autre profil.
  // Comptes éteints, personne ne doit perdre son travail faute de service : un travail relié à un compte s'ouvre après
  // la confirmation de l'interface, qui nomme le compte, sans connexion ; le travail et les liens restent, la session du
  // profil quitté s'oublie (settings.ts, `switchProfile`).
  ipcMain.handle("desktop:open-profile", async (_event, profileId: unknown) => {
    const currentId = stack?.profile.id ?? settings.profile()?.id;
    const target = settings.profiles().find((profile) => profile.id === profileId);
    if (!ACCOUNTS && !target) {
      if (!(await openEarlierWork((work) => work.account?.subject === profileId))) {
        return { ok: false, error: "This work is no longer on this computer." };
      }
      log.info("Opening the work of an earlier version, accounts off");
      setImmediate(() => void restartApp(switching));
      return { ok: true };
    }
    if (!target || target.id === currentId) return { ok: false, error: "This work is no longer on this computer." };
    if (!ACCOUNTS) {
      if (!settings.switchProfile(target.id)) return { ok: false, error: "This work is no longer on this computer." };
      log.info(`Opening another profile of this computer, accounts off (${target.account ? "linked to an account" : "local"})`);
      setImmediate(() => void restartApp(switching));
      return { ok: true };
    }
    const opening = listOpening(target);
    let signedIn: Awaited<ReturnType<typeof signIn>> | undefined;
    if (opening.kind === "sign-in") {
      try {
        signedIn = await signIn(openBrowser, false);
      } catch (error) {
        log.warn(`Sign-in to open another profile failed: ${(error as Error).message}`);
        return { ok: false, error: signInError((error as Error).message) };
      }
      if (!opensWith(target, linkedAccount(signedIn.account), KNOWN_ACCOUNT_SERVERS)) {
        await revoke(signedIn.sessionToken).catch((error: Error) => log.warn(`Revoke failed: ${error.message}`));
        return { ok: false, error: `This work is linked to ${opening.email}. Sign in with that account to open it.` };
      }
    }
    const renewing = stopRenewal();
    const sessionToken = currentId && settings.account() ? settings.secret(currentId, "sessionToken") : undefined;
    if (sessionToken) await revoke(sessionToken).catch((error: Error) => log.warn(`Revoke failed: ${error.message}`));
    await renewing;
    forgetLicense(currentId);
    settings.unlinkAccount();
    if (!signedIn) settings.openProfile(target.id);
    else if (!settings.openWithAccount(target.id, signedIn.account, signedIn.sessionToken)) {
      // Les réglages refusent eux aussi un autre compte : sa session neuve ne reste pas ouverte.
      await revoke(signedIn.sessionToken).catch((error: Error) => log.warn(`Revoke failed: ${error.message}`));
      log.warn("That work does not open with this account: the app restarts on the current work, signed out");
    }
    log.info(`Opening another profile of this computer (${opening.kind})`);
    setImmediate(() => void restartApp(signedIn ? signingIn : switching));
    return { ok: true };
  });
  // Événement reçu pendant que la fenêtre n'est pas au premier plan : notification du système (cf. notify.ts).
  ipcMain.on("desktop:notify", (event, input: unknown) => {
    const notice = readNotice(input);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!notice || !window || window.isFocused() || !Notification.isSupported()) return;
    const shown = new Notification({ title: notice.title, body: notice.body });
    // Gardée jusqu'à sa fermeture : une notification ramassée par le ramasse-miettes ne répond plus au clic.
    notices.add(shown);
    shown.on("close", () => notices.delete(shown));
    shown.on("click", () => {
      notices.delete(shown);
      if (window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      if (notice.path) window.webContents.send("desktop:navigate", notice.path);
    });
    shown.show();
  });
  // Réglages d'IA du compte : fournisseur et modèles dans les réglages, clé dans le trousseau, jamais renvoyée à la page.
  // Le backend les reçoit tout de suite (sans redémarrer) et rend l'état lu chez le nouveau fournisseur.
  ipcMain.handle("desktop:ai-get", () => aiView());
  ipcMain.handle("desktop:ai-save", async (_event, input: unknown) => {
    if (!stack) return { ok: false, error: "TaskForce is still starting" };
    const profileId = stack.profile.id;
    try {
      const { settings: next, apiKey } = parseAiInput(input);
      settings.setAiSettings(profileId, next);
      // Une clé par fournisseur : celle qu'on tape va au fournisseur choisi, jamais à un autre.
      const slot = keySlot(next.provider);
      if (apiKey !== undefined && slot) settings.setSecret(profileId, slot, apiKey || undefined);
      const state = await stack.ai.apply(aiEnvironment(next, settings.aiKey(profileId, next.provider)));
      return { ok: true, view: await aiView(state) };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  });
  ipcMain.handle("desktop:check-updates", () => check());
  // Le toast de la mise à jour lit l'état à son ouverture, puis le reçoit à chaque changement (cf. updater.ts).
  ipcMain.handle("desktop:update-state", () => updateState());
  ipcMain.handle("desktop:install-update", () => installNow(restart));
  // Les actions d'un écran d'échec de la coque (static/splash.html), de lui seul.
  ipcMain.handle("screen:act", async (event, action: unknown) => {
    const current = currentScreen();
    if (!isScreenAction(action) || !current || BrowserWindow.fromWebContents(event.sender) !== current) return;
    if (action === "quit") app.quit();
    else if (action === "logs") await shell.openPath(appLogDir());
    else if (action === "detach") {
      await stopRenewal();
      forgetLicense(settings.profile()?.id);
      settings.continueWithoutAccount();
      log.info("Continuing without the account: its address belongs to another person of this work");
      await relaunchApp(null);
    } else if (action === "signout") await signOut().catch(() => undefined);
    else await relaunchApp(null);
  });
  ipcMain.handle("desktop:open-logs", () => shell.openPath(appLogDir()));
  // Le dossier où TaskForce range ce qu'il écrit (séance n°22, R156) : choisi par la personne, dans la boîte du système.
  ipcMain.handle("desktop:choose-folder", async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: "Where TaskForce saves documents",
      properties: ["openDirectory", "createDirectory"],
    };
    const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    return chosen.canceled || chosen.filePaths.length === 0 ? null : chosen.filePaths[0];
  });
  // Copies de la base faites avant chaque mise à jour (cf. backup.ts).
  ipcMain.handle("desktop:open-backups", () => {
    if (!stack) return undefined;
    const dir = join(stack.dataDir, BACKUPS);
    mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  // Boutons du système aux couleurs du thème de l'interface (clair ou sombre), à la hauteur de la barre qu'elle dessine.
  ipcMain.on("desktop:title-bar-theme", (event, input: unknown) => {
    const { dark, height } = (input ?? {}) as { dark?: unknown; height?: unknown };
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || typeof dark !== "boolean") return;
    window.setBackgroundColor(windowBackground(dark));
    if (integratedTitleBar(process.platform)) window.setTitleBarOverlay(titleBarOverlay(dark, titleBarHeight(height)));
  });
  // Outils de la personne pour les tâches de Claude Code : Claude Code, git et GitHub CLI, installés et connectés ?
  ipcMain.handle("desktop:tools-status", () => toolsStatus());
  // L'alerte de la porte du runner (runner-gate.ts), celle du compte de l'ordinateur, vue du profil ouvert : ce qu'elle a
  // vu changer, et l'accepter comme `--accept-settings`.
  const gate = gateHome();
  registerRunnerGate(ipcMain, gate, () => (stack ? runnerHome(stack.dataDir) : null),
    (home) => acceptRunnerSettings(runnerScript(), home, gate));
  // GitHub par le `gh` de la personne (dépôts, création, connexion) : son jeton reste dans le trousseau du système.
  ipcMain.handle("desktop:github-repos", () => settle(listRepos()));
  ipcMain.handle("desktop:github-repo", (_event, fullName: unknown) =>
    settle(isRepoFullName(fullName) ? findRepo(fullName) : Promise.resolve(null)));
  ipcMain.handle("desktop:github-create-repo", (_event, input: unknown) => {
    const { name, private: isPrivate } = (input ?? {}) as { name?: unknown; private?: unknown };
    if (!isNewRepoName(name)) return { ok: false, error: "Letters, digits, dots, dashes and underscores only" };
    return settle(createRepo(name, isPrivate !== false));
  });
  ipcMain.handle("desktop:github-sign-in", () => settle(githubSignIn.start()));
  ipcMain.handle("desktop:github-sign-in-page", () => shell.openExternal(DEVICE_PAGE));
  ipcMain.handle("desktop:github-sign-in-wait", async () => {
    const outcome = await githubSignIn.wait();
    // Connecté à GitHub : le backend relit le jeton tout de suite (Copilot, pull requests liées).
    if (outcome.ok) stack?.github.invalidate();
    return outcome;
  });
  ipcMain.handle("desktop:github-sign-in-cancel", () => githubSignIn.cancel());
  // Claude Code de la personne branché sur le serveur MCP d'un espace (mode interactif), à l'adresse de la fenêtre.
  ipcMain.handle("desktop:claude-mcp-status", (_event, slug: unknown) => {
    if (!stack || !isWorkspaceSlug(slug)) return { ok: false, error: "Unknown workspace" };
    return settle(mcpConnection(stack.origin, slug));
  });
  ipcMain.handle("desktop:claude-mcp-connect", (_event, input: unknown) => {
    const { slug, token } = (input ?? {}) as { slug?: unknown; token?: unknown };
    if (!stack || !isWorkspaceSlug(slug) || !isPersonalToken(token)) return { ok: false, error: "Invalid workspace or token" };
    return settle(connectMcp(stack.origin, slug, token));
  });
  ipcMain.handle("desktop:claude-mcp-disconnect", (_event, slug: unknown) => {
    if (!isWorkspaceSlug(slug)) return { ok: false, error: "Unknown workspace" };
    return settle(disconnectMcp(slug));
  });
  // Comptes éteints, la déconnexion effacerait une session qu'aucune connexion ne pourrait refaire : l'interface ne la
  // propose pas, et la coque ne la fait pas.
  ipcMain.handle("desktop:sign-out", () => (ACCOUNTS ? signOut() : undefined));
}

/** Notifications du système encore affichées. */
const notices = new Set<Notification>();

/** Réponse d'une action de la coque : la valeur, ou le message à montrer. */
async function settle<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

/**
 * Réglages d'IA tels que l'écran les montre, avec l'état que le backend lit à l'instant chez le fournisseur ; `state`
 * quand il vient d'être lu (après un changement de fournisseur).
 */
async function aiView(state?: AiState) {
  if (!stack) throw new Error("TaskForce is still starting");
  const profileId = stack.profile.id;
  const chosen = settings.aiSettings(profileId);
  return {
    settings: chosen,
    hasApiKey: Boolean(settings.aiKey(profileId, chosen.provider)),
    state: state ?? (await stack.ai.state(true)),
  };
}

function buildMenu(): Menu {
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { role: "resetZoom" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" as const }]),
      ],
    },
    {
      label: "Help",
      submenu: [
        { label: "Documentation", click: () => void shell.openExternal("https://docs.taskforce-project.fr") },
        { label: "Report an issue", click: () => void shell.openExternal("https://github.com/taskforce-project/taskforce-fullstack/issues") },
        ...(fromStore() ? [] : [{ label: "Check for updates", click: () => void check() }]),
        { label: "Open logs folder", click: () => void shell.openPath(appLogDir()) },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

/** Arrêt propre : l'interface, le backend puis la base, avant de rendre la main au système. */
async function stopStack(): Promise<void> {
  if (!stack) return;
  githubSignIn.cancel();
  const current = stack;
  stack = null;
  log.info("Stopping");
  await current.stop();
}

app.on("before-quit", (event) => {
  if (quitting || !stack) return;
  event.preventDefault();
  quitting = true;
  void stopStack().finally(() => app.quit());
});

app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => void billingReturn.close());

/**
 * Une erreur que rien n'attendait : l'écran de la coque la dit comme un démarrage manqué, avec ses actions ; la pile, si
 * elle tourne, s'arrête en quittant. Sans écran possible, la boîte du système.
 */
function fatal(error: unknown): void {
  log.error(`Fatal: ${(error as Error)?.stack ?? String(error)}`);
  const message = (error as Error)?.message ?? String(error);
  try {
    const state = SCREENS.startFailed(message);
    const current = currentScreen();
    if (current) showScreen(current, state);
    else openScreen(state, mainWindow ? centeredIn(screen.getDisplayMatching(mainWindow.getBounds()).workArea) : null);
    mainWindow?.destroy();
  } catch {
    dialog.showErrorBox("TaskForce could not start", message);
    app.exit(1);
  }
}
