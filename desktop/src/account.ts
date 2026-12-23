import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { hostname } from "node:os";

import type { AppReturn } from "./billing-return";
import type { Account } from "./settings";

/**
 * Connexion au compte TaskForce par la webapp, comme Claude Desktop : l'app ouvre la page `/auth/desktop` de la webapp
 * dans le navigateur ; la personne s'y connecte comme d'habitude (mot de passe et double authentification, GitHub,
 * Google, passkey) ou crée son compte, puis accepte ; la webapp renvoie le navigateur vers l'app, sur 127.0.0.1, avec
 * un code à usage unique que l'app échange, avec son vérificateur PKCE, contre une session (RFC 8252, sans écran
 * Keycloak). Le mot de passe ne passe jamais par l'app ; elle ne garde que le jeton de session, chiffré par le système.
 */

const trim = (url: string) => url.replace(/\/+$/, "");

/** La webapp et son API ; `TF_DESKTOP_WEB_URL` et `TF_DESKTOP_API_URL` les remplacent en développement. */
export const WEB_URL = trim(process.env.TF_DESKTOP_WEB_URL ?? "https://app.taskforce-project.fr");
export const API_URL = trim(process.env.TF_DESKTOP_API_URL ?? "https://api.taskforce-project.fr");

/** Service de comptes d'où vient une session : un compte connecté ailleurs (développement, ancienne adresse) se reconnecte. */
export const ACCOUNT_SERVER = API_URL;

/**
 * Les services de comptes que l'app connaît : l'actuel, dont l'annuaire a pu être refait (un compte y reçoit alors un
 * autre identifiant), et ceux d'avant, aucun pour l'instant. Eux seuls rapprochent un compte d'un profil par l'adresse,
 * et la personne le confirme (profiles.ts, `same-email`).
 */
export const KNOWN_ACCOUNT_SERVERS: readonly string[] = [ACCOUNT_SERVER];

/** Ports de retour admis par l'API (`DesktopSessionService.CALLBACK_PORTS`), essayés dans l'ordre. */
export const CALLBACK_PORTS = [47812, 47813, 47814, 47815];

export interface SignInResult {
  account: Account;
  sessionToken: string;
}

/** La session n'est plus valable (fermée depuis les réglages de la webapp, expirée, compte désactivé). */
export class SessionEndedError extends Error {}

/**
 * Le service refuse pour trop de demandes (429) : plus tard. La session et la licence gardées ne bougent pas. Sa limite
 * se compte par adresse IP : des postes derrière la même adresse la partagent.
 */
export class RateLimitedError extends Error {}

/**
 * Un refus du service, avec sa raison quand il la nomme (`data.refusal`, un nom en capitales) : l'interface y répond,
 * par exemple en attendant un paiement déjà fait plutôt qu'en le proposant de nouveau.
 */
export class ServiceRefusal extends Error {
  readonly refusal: string | undefined;

  constructor(message: string, refusal: string | undefined) {
    super(message);
    this.refusal = refusal;
  }
}

/** La raison d'un refus, si la réponse en nomme une. */
function refusalOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null || !("data" in payload)) return undefined;
  const data = payload.data;
  if (typeof data !== "object" || data === null || !("refusal" in data)) return undefined;
  return typeof data.refusal === "string" && /^[A-Z_]{1,40}$/.test(data.refusal) ? data.refusal : undefined;
}

const base64url = (buffer: Buffer): string => buffer.toString("base64url");

/** Vérificateur et défi PKCE (S256). */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** Nom de l'ordinateur dans les réglages de la webapp (« Ordinateur de Pierre, Windows »). */
export function deviceName(host = hostname(), platform: NodeJS.Platform = process.platform): string {
  const system = platform === "win32" ? "Windows" : platform === "darwin" ? "macOS" : "Linux";
  const name = host.replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 60);
  return name ? `${name} (${system})` : system;
}

/** Compte rendu par l'API, vérifié sur ce que l'app attend, et rattaché au service de comptes qui l'a rendu. */
export function readAccount(value: unknown, server: string = ACCOUNT_SERVER): Account {
  const account = (value ?? {}) as Record<string, unknown>;
  const text = (name: string): string => (typeof account[name] === "string" ? (account[name] as string) : "");
  if (!text("subject") || !text("email")) throw new Error("The account has no address: sign in again");
  const profile = account.profile;
  return {
    issuer: server,
    subject: text("subject"),
    email: text("email"),
    givenName: text("givenName"),
    familyName: text("familyName"),
    avatarUrl: text("avatarUrl") || null,
    ...(profile !== null && typeof profile === "object" && !Array.isArray(profile)
      ? { profile: profile as Record<string, unknown> }
      : {}),
  };
}

/** Le délai d'un appel au service de comptes, la lecture de la réponse comprise : un corps qui se bloque finit en échec. */
export const ANSWER_TIMEOUT_MS = 20_000;

/**
 * Appel à l'API du compte ; l'enveloppe `ApiResponse` est ouverte ici. Un 2xx dont le corps ne se lit pas (coupé, bloqué
 * jusqu'au délai, une page qui ne vient pas du service) est un échec, jamais une réponse vide. Un 204 n'a pas de corps :
 * il rend `undefined`, que l'appelant refuse s'il attendait une réponse.
 */
async function api<T>(path: string, body: Record<string, unknown>, timeoutMs = ANSWER_TIMEOUT_MS): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { message?: string } | null;
    if (response.status === 401) throw new SessionEndedError(payload?.message || "The session ended: sign in again.");
    if (response.status === 429) throw new RateLimitedError("The TaskForce account service asked to wait (429)");
    throw new ServiceRefusal(
      payload?.message || `The TaskForce account service answered ${response.status}`,
      refusalOf(payload),
    );
  }
  if (response.status === 204) return undefined as T;
  let payload: { data?: T } | null;
  try {
    payload = (await response.json()) as { data?: T } | null;
  } catch (error) {
    throw new Error(`The TaskForce account service's answer could not be read: ${(error as Error).message}`);
  }
  return payload?.data as T;
}

const PAGE = (title: string, text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${title}</title><style>body{font:15px/1.5 system-ui,sans-serif;color:#1c1b19;background:#fbfbfc;display:grid;
place-items:center;height:100vh;margin:0}main{max-width:420px;text-align:center}h1{font-size:20px;margin:0 0 8px}
p{color:#5c5a55;margin:0}@media (prefers-color-scheme:dark){body{color:#ecebe8;background:#0e1116}p{color:#9a978f}}</style>
</head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;

/** Écoute le retour du navigateur sur le premier port libre de la liste. */
function listen(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const tryPort = (index: number) => {
      const port = CALLBACK_PORTS[index];
      if (port === undefined) return reject(new Error("The sign-in ports are all in use: close other TaskForce windows and try again"));
      const server = createServer();
      server.once("error", () => tryPort(index + 1));
      server.listen(port, "127.0.0.1", () => resolve({ server, port }));
    };
    tryPort(0);
  });
}

/**
 * Connexion (ou création du compte, `signUp`) dans le navigateur de la personne. `openBrowser` ouvre l'adresse ; la
 * promesse se résout au retour du navigateur, ou échoue au bout de 10 minutes.
 */
export async function signIn(openBrowser: (url: string) => Promise<void>, signUp = false): Promise<SignInResult> {
  const { verifier, challenge } = pkce();
  const state = base64url(randomBytes(16));
  const { server, port } = await listen();
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  const code = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("Sign-in timed out: try again"));
    }, 10 * 60_000);
    server.on("request", (req, res) => {
      // Une adresse illisible (`//[`, qu'une page quelconque peut faire envoyer) ne lève rien : refusée comme le reste.
      let url: URL;
      try {
        url = new URL(req.url ?? "/", redirectUri);
      } catch {
        res.writeHead(404).end();
        return;
      }
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const received = url.searchParams.get("code");
      const ok = received && url.searchParams.get("state") === state;
      // Pas de connexion gardée ouverte : le navigateur la réutiliserait pour une connexion suivante, qui arriverait à
      // ce serveur-ci (fermé) au lieu du nouveau.
      res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
      res.on("finish", () => server.closeAllConnections());
      res.end(ok
        ? PAGE("You're signed in", "You can close this tab and go back to TaskForce.")
        : PAGE("Sign-in didn't finish", "Go back to TaskForce and try again."));
      clearTimeout(timer);
      server.close();
      if (ok && received) resolve(received);
      else reject(new Error(url.searchParams.get("error") === "access_denied" ? "Sign-in was cancelled" : "Sign-in didn't finish: try again"));
    });

    const page = new URL(`${WEB_URL}/auth/desktop`);
    page.search = new URLSearchParams({
      code_challenge: challenge,
      code_challenge_method: "S256",
      redirect_uri: redirectUri,
      state,
      ...(signUp ? { signup: "1" } : {}),
    }).toString();
    openBrowser(page.toString()).catch((error: Error) => {
      clearTimeout(timer);
      server.close();
      reject(error);
    });
  });

  const session = await api<{ token?: string; account?: unknown }>("/api/auth/desktop/token", {
    code,
    codeVerifier: verifier,
    redirectUri,
    deviceName: deviceName(),
  });
  if (!session?.token) throw new Error("The TaskForce account service did not open a session");
  return { account: readAccount(session.account), sessionToken: session.token };
}

/**
 * Relit le compte (adresse ou nom changés en ligne) et prolonge la session. Hors ligne, l'appelant garde le compte
 * connu : l'app marche sans réseau après la première connexion. {@link SessionEndedError} si la session est fermée.
 */
export async function refresh(sessionToken: string): Promise<Account> {
  const session = await api<{ account?: unknown }>("/api/auth/desktop/session", { token: sessionToken });
  return readAccount(session?.account);
}

/** Ce que le service répond pour la licence : elle, ou `null` ; et, sans elle, quand l'offre de l'équipe a fini. */
export interface LicenseAnswer {
  license: unknown;
  /** Un instant ISO-8601 en UTC : l'équipe a fini son offre à cette date, et la personne y est encore. */
  ended: string | null;
}

/**
 * La licence de l'équipe du compte, signée par le service pour la session du poste (cf. license.ts) ; `null` quand le
 * compte n'est dans aucune équipe active, ce que le service dit par `"license": null`, avec la fin de son offre quand
 * elle a fini (`ended`). Une réponse sans ce champ (vide, `{}`, un 204) est un échec, comme le service injoignable : elle
 * ne dit pas que le compte a quitté son équipe. {@link SessionEndedError} si la session est fermée.
 */
export async function license(sessionToken: string, timeoutMs = ANSWER_TIMEOUT_MS): Promise<LicenseAnswer> {
  const response = await api<unknown>("/api/auth/desktop/license", { token: sessionToken }, timeoutMs);
  if (response === null || typeof response !== "object" || !("license" in response)) {
    throw new Error("The TaskForce account service answered without a license");
  }
  const ended = "ended" in response && typeof response.ended === "string" ? response.ended : null;
  return { license: response.license, ended };
}

/** La période d'un abonnement d'équipe : chaque mois, ou chaque année ; ses prix sont ceux de Stripe (`billingPrices`). */
export type BillingInterval = "MONTH" | "YEAR";

/** Ce que l'app demande pour payer son équipe : la période, les sièges, et le nom de l'équipe à créer s'il n'y en a pas. */
export interface CheckoutChoice {
  interval: BillingInterval;
  seats: number;
  team?: string;
}

/** Les sièges d'une équipe, comme le service les accepte (`DesktopCheckoutRequest`). */
export const MIN_SEATS = 2;
export const MAX_SEATS = 9999;
const MAX_TEAM_NAME = 120;

/** Le choix envoyé par l'interface, vérifié avant de partir vers le service ; `null` s'il ne tient pas. */
export function readCheckoutChoice(value: unknown): CheckoutChoice | null {
  if (typeof value !== "object" || value === null) return null;
  const { interval, seats, team } = value as Record<string, unknown>;
  if (interval !== "MONTH" && interval !== "YEAR") return null;
  if (typeof seats !== "number" || !Number.isInteger(seats) || seats < MIN_SEATS || seats > MAX_SEATS) return null;
  if (team !== undefined && (typeof team !== "string" || team.length > MAX_TEAM_NAME)) return null;
  return { interval, seats, ...(typeof team === "string" && team.trim() ? { team: team.trim() } : {}) };
}

/**
 * Les pages de Stripe que l'app ouvre dans le navigateur : la page de paiement (Checkout) et le portail client. Rien
 * d'autre ne s'ouvre d'une réponse du service : une adresse en https, sur l'un de ces deux domaines.
 */
const STRIPE_PAGES = ["checkout.stripe.com", "billing.stripe.com"];

export function stripePage(value: unknown): string {
  if (typeof value === "object" && value !== null && "url" in value && typeof value.url === "string") {
    try {
      const url = new URL(value.url);
      if (url.protocol === "https:" && STRIPE_PAGES.includes(url.hostname) && !url.username && !url.password) {
        return url.toString();
      }
    } catch {
      // Une adresse illisible n'est pas une page de Stripe.
    }
  }
  throw new Error("The TaskForce account service answered without a Stripe page");
}

/**
 * La page de paiement de l'équipe du compte, à ouvrir dans le navigateur. La licence de l'équipe ne vient pas de cette
 * page : le service la rend une fois le paiement reçu de Stripe, et l'app la relit. Avec `back`, les pages où Stripe
 * renvoie le navigateur proposent de revenir à l'app (cf. billing-return.ts). {@link SessionEndedError} si la session
 * est fermée.
 */
export async function checkout(sessionToken: string, choice: CheckoutChoice, back: AppReturn | null = null): Promise<string> {
  return stripePage(await api<unknown>("/api/auth/desktop/billing/checkout", {
    token: sessionToken,
    interval: choice.interval,
    seats: choice.seats,
    ...(choice.team ? { team: choice.team } : {}),
    ...returnFields(back),
  }));
}

/**
 * Ce que coûte un siège de l'offre Équipe, tel que Stripe le facture (`TeamPrices` du service) : la devise (ISO 4217, en
 * minuscules), le prix par mois et par an dans la plus petite unité de la devise, et la TVA, ajoutée, comprise, ou rien
 * quand Stripe n'en applique pas ou que les prix ne le disent pas.
 */
export interface BillingPrices {
  currency: string;
  monthly: number;
  yearly: number;
  vat: "ADDED" | "INCLUDED" | null;
}

/** Les prix d'une réponse du service, s'ils en ont la forme ; rien d'autre ne passe à l'interface. */
export function readPrices(value: unknown): BillingPrices | null {
  if (typeof value !== "object" || value === null) return null;
  const { currency, monthly, yearly, vat } = value as Record<string, unknown>;
  const amount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
  if (typeof currency !== "string" || !/^[a-z]{3}$/.test(currency) || !amount(monthly) || !amount(yearly)) return null;
  if (vat !== undefined && vat !== null && vat !== "ADDED" && vat !== "INCLUDED") return null;
  return { currency, monthly, yearly, vat: vat ?? null };
}

/**
 * Les prix d'un siège, demandés au service sans session : ils ne sont à personne. `null` quand il ne les a pas (Stripe
 * pas encore réglé, ou pas lu), ou qu'il ne répond pas : l'interface dit alors que Stripe montrera le montant.
 */
export async function billingPrices(timeoutMs = ANSWER_TIMEOUT_MS): Promise<BillingPrices | null> {
  try {
    const response = await fetch(`${API_URL}/api/auth/desktop/billing/prices`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    const payload = (await response.json()) as { data?: unknown } | null;
    return readPrices(payload?.data);
  } catch {
    return null;
  }
}

/** Le portail client de Stripe pour l'équipe du compte : la carte, les factures, la période, la résiliation. */
export async function billingPortal(sessionToken: string, back: AppReturn | null = null): Promise<string> {
  return stripePage(await api<unknown>("/api/auth/desktop/billing/portal", { token: sessionToken, ...returnFields(back) }));
}

/** Le chemin de retour vers l'app, tel que le service l'attend ; rien sans lui. */
function returnFields(back: AppReturn | null): Record<string, unknown> {
  return back ? { returnPort: back.port, returnKey: back.key } : {};
}

/** Ferme la session côté compte ; sans réseau, l'app oublie quand même la session locale. */
export async function revoke(sessionToken: string): Promise<void> {
  await api("/api/auth/desktop/revoke", { token: sessionToken });
}

/** Page du compte dans la webapp : adresse, mot de passe, double authentification, passkeys, ordinateurs connectés. */
export const accountPageUrl = (): string => `${WEB_URL}/account`;

/** La page de Stripe demandée : le paiement, ou le portail client, que la personne appelle son abonnement. */
export type BillingPage = "checkout" | "portal";

/**
 * Échec d'une page de Stripe dit pour la personne, avec le nom de la page qu'elle a demandée. Les refus du service sont
 * déjà des phrases pour elle (le nombre de sièges, l'équipe qui paie déjà, la seule propriétaire qui paie) ; le reste,
 * technique, reste dans le journal de l'app.
 */
export function billingError(message: string, page: BillingPage = "checkout"): string {
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|timed? ?out|aborted/i.test(message)) {
    return "TaskForce couldn't reach your account. Check your connection and try again.";
  }
  if (/answered \d{3}|answered without|could not be read/i.test(message)) {
    return page === "portal"
      ? "The subscription page didn't open. Try again in a moment."
      : "The payment page didn't open. Try again in a moment.";
  }
  return message;
}

/** Échec de connexion dit pour la personne ; le message technique reste dans le journal de l'app. */
export function signInError(message: string): string {
  if (/cancelled/i.test(message)) return "Sign-in was cancelled. Try again when you're ready.";
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|timed? ?out|aborted|answered 5\d\d/i.test(message)) {
    return "TaskForce couldn't reach your account. Check your connection and try again.";
  }
  if (/expired or is invalid/i.test(message)) return "The sign-in took too long. Try again.";
  return "Sign-in didn't finish. Try again.";
}
