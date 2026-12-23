import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/**
 * Le retour du navigateur vers l'app, après une page de Stripe (le paiement, le portail client) : le bouton « Return to
 * TaskForce » des pages de retour du service mène ici, sur 127.0.0.1, et l'app revient au premier plan et relit l'offre.
 * Comme le retour de la connexion au compte (cf. account.ts), par un lien que la personne suit, pas un protocole
 * `taskforce://` : ni l'installeur, ni le paquet du Store, ni le registre n'ont à le connaître.
 *
 * La coque écoute à l'ouverture d'une page de Stripe, sur le premier port libre d'une liste fixe que le service connaît
 * aussi (`AppReturn.PORTS`), avec une clé tirée pour cette page. Elle donne les deux au service, qui les ajoute à ses
 * propres pages de retour ; la page construit elle-même l'adresse 127.0.0.1. Seul un GET sur le chemin exact, avec
 * `Host` égal à `127.0.0.1:<port>` et la bonne clé, ramène la fenêtre et fait relire ; le reste reçoit un 404 sans
 * effet. Sur ce chemin, une clé que le retour ne connaît pas (celle d'une page précédente, une page de retour rechargée,
 * une clé fausse) reçoit une petite page qui dit de revenir à l'app : la même pour toute mauvaise clé, qui ne dit pas
 * laquelle est bonne. La clé ne donne rien d'autre, ne porte aucune donnée, et n'entre pas au journal. L'écoute dure une heure, et
 * s'arrête à l'ouverture de la page suivante.
 */

/** Ports d'écoute, essayés dans l'ordre : ceux de la connexion au compte sont 47812 à 47815, ceux du MCP 47816 à 47819. */
export const RETURN_PORTS = [47820, 47821, 47822, 47823];
export const RETURN_PATH = "/billing/return";
/** Le temps que le retour reste ouvert : celui de payer, ou de changer l'abonnement, largement. */
export const RETURN_OPEN_MS = 60 * 60_000;

/** Le chemin donné au service : le port, et la clé de cette page (32 octets en base64url, 43 caractères). */
export interface AppReturn {
  port: number;
  key: string;
}

/** Une page du retour ; elle enlève la clé de la barre d'adresse, comme la page du service avant elle. */
function page(title: string, text: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<script>history.replaceState(null, "", location.pathname)</script>
<title>${title}</title><style>body{font:15px/1.5 system-ui,sans-serif;color:#1c1b19;background:#fbfbfc;
display:grid;place-items:center;height:100vh;margin:0}main{max-width:420px;text-align:center}h1{font-size:20px;
margin:0 0 8px}p{color:#5c5a55;margin:0}@media (prefers-color-scheme:dark){body{color:#ecebe8;background:#0e1116}
p{color:#9a978f}}</style></head><body><main><h1>${title}</h1>
<p>${text}</p></main></body></html>`;
}

const PAGE = page("You're back in TaskForce", "TaskForce is checking your plan. You can close this tab.");
/** Un lien du retour qui ne sert plus : la personne revient à l'app d'elle-même, où « Check for changes » relit l'offre. */
const EXPIRED = page("This link no longer works",
  "Go back to TaskForce yourself, then choose Check for changes in Settings, Account: it reads your plan.");
const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  Connection: "close",
};

/** Écoute sur le premier port libre de la liste ; `null` si tous sont pris. */
function listen(server: Server, ports: readonly number[]): Promise<number | null> {
  return new Promise((resolve) => {
    const tryPort = (index: number) => {
      const port = ports[index];
      if (port === undefined) {
        resolve(null);
        return;
      }
      const onError = () => {
        server.removeListener("listening", onListening);
        tryPort(index + 1);
      };
      const onListening = () => {
        server.removeListener("error", onError);
        resolve(port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    };
    tryPort(0);
  });
}

/**
 * L'adresse demandée, lue : une demande illisible (`//[`, qu'une page quelconque peut faire envoyer) ne lève rien dans
 * la coque, elle est refusée comme le reste.
 */
function readTarget(target: string | undefined): URL | null {
  try {
    return new URL(target ?? "/", "http://127.0.0.1");
  } catch {
    return null;
  }
}

/** Les deux clés sont les mêmes, comparées en temps constant. */
function sameKey(given: string | null, key: string): boolean {
  if (given === null) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Le retour des pages de Stripe. `onReturn` ramène la fenêtre de l'app et lui fait relire l'offre ; l'interface garde
 * ses cinq secondes au moins entre deux relectures, le même lien pouvant servir plusieurs fois pendant l'heure.
 */
export class BillingReturn {
  private server: Server | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private port = 0;
  private key = "";
  /** Les ouvertures et fermetures, l'une après l'autre : deux pages demandées ensemble ne laissent pas deux serveurs. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly onReturn: () => void,
    private readonly ports: readonly number[] = RETURN_PORTS,
    private readonly openMs = RETURN_OPEN_MS,
  ) {}

  /**
   * Écoute pour la page qui s'ouvre, en fermant le retour de la précédente : rend le chemin à donner au service, ou
   * `null` si les ports sont tous pris (la page s'ouvre alors sans bouton de retour).
   */
  open(): Promise<AppReturn | null> {
    return this.inTurn(() => this.openNow());
  }

  /** Ferme le retour : la page n'a pas pu s'ouvrir, une autre s'ouvre, l'heure est passée, ou l'app s'arrête. */
  close(): Promise<void> {
    return this.inTurn(() => this.closeNow());
  }

  /** Une ouverture ou une fermeture, après celles demandées avant elle, même si l'une a échoué. */
  private inTurn<T>(step: () => Promise<T>): Promise<T> {
    const next = this.queue.then(step, step);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async openNow(): Promise<AppReturn | null> {
    await this.closeNow();
    const server = createServer((req, res) => this.handle(req, res));
    const port = await listen(server, this.ports);
    if (port === null) return null;
    this.server = server;
    this.port = port;
    this.key = randomBytes(32).toString("base64url");
    this.timer = setTimeout(() => void this.close(), this.openMs);
    this.timer.unref();
    return { port, key: this.key };
  }

  private async closeNow(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const server = this.server;
    this.server = null;
    this.key = "";
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = readTarget(req.url);
    const way = url !== null
      && this.server !== null
      && req.method === "GET"
      && url.pathname === RETURN_PATH
      && req.headers.host === `127.0.0.1:${this.port}`;
    // Pas de connexion gardée ouverte : le navigateur la réutiliserait pour une demande suivante.
    if (!way) {
      res.writeHead(404, { Connection: "close" }).end();
      return;
    }
    if (!sameKey(url.searchParams.get("key"), this.key)) {
      res.writeHead(404, PAGE_HEADERS).end(EXPIRED);
      return;
    }
    res.writeHead(200, PAGE_HEADERS);
    res.end(PAGE);
    this.onReturn();
  }
}
