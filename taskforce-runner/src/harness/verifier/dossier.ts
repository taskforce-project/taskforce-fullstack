import {
  bundleDigest, canonicalJson, decideAll, firstBrokenLink, floorVersion, type ChainedEvent, type Facts, type Json, type RulesBundle,
} from "../engine/rules-engine.js";
import { bindingCall } from "./binding.js";
import { keptByTheirRules, leavesCopy, mayFetch } from "./commands.js";
import { concat, ed25519Key, ed25519Supported, fromBase64, sha256, text, utf8, verifyEd25519, type Bytes } from "./crypto.js";
import { hostOf, sourceOf, type ProvidedSource } from "./sources.js";
import { treeCheck, treeLines, type TreeCheck } from "./tree.js";

/**
 * Ce que le vérificateur lit d'un dossier exporté (`taskforce-evidence/1` ou `/2`, contracts/README.md), sans TaskForce ni réseau :
 * la chaîne, l'en-tête tiré de la chaîne, les textes gardés à côté, le paquet de règles et chaque décision rejugée, les
 * trous, le sceau (une enveloppe DSSE d'un énoncé in-toto, signée en Ed25519), et le témoin. L'en-tête et le sceau sont
 * écrits une seconde fois ici, en TypeScript, comme le serveur les écrit en Java (EvidenceHeader, EvidenceSeal) :
 * l'exemple de contracts/evidence les tient ensemble.
 *
 * <p>Rien ici ne dépend de Node : la Web Crypto et le moteur compilé suffisent, et l'app vérifie un dossier avec ce même
 * code (`npm run share:app` le copie dans `frontend/lib/evidence`).</p>
 */

export const FORMAT = "taskforce-evidence/1";
/**
 * Le format d'un dossier dont la mission a été jugée par le socle 2 (ADR-032) : les champs du premier, et ce que l'étape 1
 * ajoute (les sources de la mission, chaque lecture du web à son résultat). Un vérificateur d'avant ne le lit pas, plutôt que
 * de rejuger ses décisions avec un socle qui demandait toute lecture du web : il ne le dit jamais bon à tort.
 */
export const FORMAT_2 = "taskforce-evidence/2";
/** Les formats que ce vérificateur lit. */
export const FORMATS: readonly string[] = [FORMAT, FORMAT_2];
export const PAYLOAD_TYPE = "application/vnd.in-toto+json";
export const STATEMENT_TYPE = "https://in-toto.io/Statement/v1";
/** Le type du prédicat du sceau d'un dossier : l'adresse du contrat de son format. */
export const predicateType = (format: string): string => `https://taskforce-project.fr/contracts/${format}`;
export const PREDICATE_TYPE = predicateType(FORMAT);
/** Un format de dossier de TaskForce, et son numéro. */
const NUMBERED = /^taskforce-evidence\/(\d{1,6})$/;

export type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Une adresse de pull request sur GitHub, lue comme le serveur la lit (`DeliveryRunner.PULL_REQUEST`) : le dépôt, le numéro,
 * puis ce qui peut suivre (une barre, un onglet, une requête, l'ancre d'un commentaire).
 */
const PULL_REQUEST = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d{1,9})(?:[/?#].*)?$/;

/**
 * La pull request que désigne une adresse, telle que la fin d'une mission la donne (`resultUrl`), sous la forme que le serveur
 * en tire pour son témoin, `https://github.com/{repo}/pull/{n}` (`MissionWitness.target`) ; null pour toute autre chose.
 */
export function pullRequestOf(url: unknown): string | null {
  const match = typeof url === "string" ? PULL_REQUEST.exec(url) : null;
  return match ? `https://github.com/${String(match[1])}/pull/${String(match[2])}` : null;
}

/** Le numéro de la pull request que désigne une adresse lue ainsi ; null pour toute autre chose. */
function pullNumberOf(url: string | null): number | null {
  const match = url === null ? null : PULL_REQUEST.exec(url);
  return match ? Number(match[2]) : null;
}

/** Ce que ces lectures demandent d'un événement : son numéro, son type, ses données ; ceux du moteur comme ceux de l'app. */
export interface EventLike {
  readonly seq: number;
  readonly type: string;
  readonly data?: unknown;
}

/**
 * La tête que nomme la dernière note du témoin, quand elle en nomme une ; null sans note, ou pour une note sans tête (une
 * mission sans pull request).
 */
export function witnessHead(events: readonly EventLike[]): number | null {
  const note = [...events].reverse().find((e) => e.type === "note" && isObj(e.data) && e.data.kind === "witness");
  const seq = note && isObj(note.data) ? note.data.seq : null;
  return typeof seq === "number" && Number.isFinite(seq) ? seq : null;
}

/** Une tête que nomme une note du témoin : l'événement, et l'empreinte que la chaîne lui donne. */
export interface HeadAt {
  readonly seq: number;
  readonly digest: string;
}

/**
 * Les têtes que nomment les notes du témoin, reprises comprises, chacune une fois, dans l'ordre de la chaîne, avec l'empreinte
 * que la chaîne leur donne, jamais celle de la note (R159 de #552, relecture du neuvième tour, C). Le commentaire de la mission
 * montre l'une d'elles : le serveur le retrouve par toute tête scellée du dossier (`MissionWitness.findComment`), et sa note peut
 * nommer la tête du dernier sceau quand le commentaire montre celle d'un sceau d'avant, celle d'une reprise.
 */
export function witnessHeads<E extends EventLike & { readonly hash: string }>(events: readonly E[]): HeadAt[] {
  const seqs = new Set<number>();
  for (const e of events) {
    const at = e.type === "note" && isObj(e.data) && e.data.kind === "witness" ? e.data.seq : null;
    if (typeof at === "number" && Number.isInteger(at) && at >= 1 && at <= events.length) seqs.add(at);
  }
  return [...seqs].sort((a, b) => a - b).map((seq) => ({ seq, digest: String(events[seq - 1]?.hash) }));
}

/** Ces têtes, comme la consigne les donne : « D23 of event 23 or D25 of event 25 ». */
const headsWords = (heads: readonly HeadAt[]): string => heads.map((h) => `${h.digest} of event ${h.seq}`).join(" or ");

/**
 * La fin de la mission que couvre la tête `at` du témoin : la dernière `mission.ended` à cette tête ou avant ; sans tête
 * (`null`), la dernière. Une fin écrite après la tête, que seul le sceau couvre, n'est que ce que dit le dossier : le seul
 * chemin vers l'ancre est la pull request que nomme celle-ci (R159 de #552, cinquième et sixième tours). La page et le
 * vérificateur la lisent ici, de la même façon.
 */
export function endUnder<E extends EventLike>(events: readonly E[], at: number | null): E | undefined {
  return [...events].reverse().find((e) => e.type === "mission.ended" && (at === null || e.seq <= at));
}

/**
 * La part d'un dossier que couvre son dernier sceau : ses `sealedTo` premiers événements ; le dossier entier sans sceau, ou
 * pour un sceau qui ne dit pas jusqu'où il va, ou qui va au-delà de la chaîne (R159 de #552, huitième tour, U2). Ce que la
 * page, l'export et le vérificateur disent d'un dossier scellé vient de là : un événement d'après le dernier sceau, que tout
 * détenteur du fichier peut ajouter sans clé, n'est nommé que par la réserve qui le dit. Sans alerte : un chemin sain peut en
 * écrire un, le résultat d'une correction que le runner rend après la fin de la mission.
 */
export function sealedPart<E>(events: readonly E[], sealedTo: number | null): readonly E[] {
  return sealedTo !== null && Number.isInteger(sealedTo) && sealedTo > 0 && sealedTo < events.length ? events.slice(0, sealedTo) : events;
}

/**
 * Le lien d'une note de témoin mène-t-il à cette pull request, elle-même ou l'un de ses commentaires ? Lu comme le serveur
 * lit une pull request : sur GitHub, de cette forme, et du même numéro. Le lien vient de la note, après la tête : qui
 * réécrit le dossier le dirige où il veut (cinquième tour, Z1), mais la page et le vérificateur ne le montrent plus (sixième
 * tour, A1). Le propriétaire et le dépôt ne comptent donc pas : un dépôt renommé ou déplacé entre la mission et une reprise
 * du témoin, des semaines plus tard, donne au commentaire une autre adresse que celle de la fin (relecture du sixième tour,
 * c-b, F3).
 */
export function leadsTo(link: string | null, pullRequest: string | null): boolean {
  const number = pullNumberOf(pullRequest);
  return number !== null && pullNumberOf(link) === number;
}

/**
 * Une note du témoin sur une pull request, sans sa tête dans cette chaîne (R159 de #552, relecture du septième tour, B1-bis).
 * Le serveur écrit `seq` et `root` avec la pull request, avant tout essai, depuis le premier témoin (`MissionWitness`,
 * d82ea05e) : seule la note d'une mission sans pull request n'en porte pas. Une note écrite sans tête dit déjà qu'elle ne tient
 * pas ; c'est la note de reprise, d'abandon ou d'échec qu'il fallait encore exiger.
 */
export function witnessHeadless(data: unknown, events: readonly EventLike[]): boolean {
  if (!isObj(data) || data.written === true) return false;
  const onPullRequest = data.retrying === true || data.abandoned === true || typeof data.pullRequest === "string"
    || data.where === "github-pull-request";
  const at = data.seq;
  const headed = typeof at === "number" && Number.isInteger(at) && at >= 1 && at <= events.length && typeof data.root === "string";
  return onPullRequest && !headed;
}

/**
 * Ce qu'une note écrite du témoin dit de son commentaire, ce sur quoi deux notes écrites doivent s'accorder (R159 de #552,
 * relecture du neuvième tour, B) : la pull request, le numéro du commentaire, la clé. Leurs têtes peuvent différer : le
 * commentaire montre l'une d'elles, et la consigne les donne toutes (C).
 */
function witnessSays(data: Obj | null): string {
  const pullRequest = typeof data?.pullRequest === "string" ? (pullRequestOf(data.pullRequest) ?? data.pullRequest) : null;
  const comment = typeof data?.comment === "string" ? (/#issuecomment-(\d+)$/.exec(data.comment)?.[1] ?? data.comment) : null;
  return JSON.stringify([pullRequest, comment, typeof data?.key === "string" ? data.key : null]);
}

/** Les décisions sur le résultat d'une mission : le serveur ne les écrit que sur une mission finie (c-d). */
const RESULT_DECISIONS = new Set(["APPLY", "DISCARD", "RETRY", "MARK_DONE", "MERGE"]);

/**
 * Un courriel, où qu'il soit dans un texte : le motif du serveur (`MissionEvidenceService.EMAIL`), les lettres de toutes les
 * langues comprises, dans la partie locale comme dans le domaine (R159 de #552, second tour, v-j). Il ne sert qu'à masquer :
 * une adresse sans point dans son domaine ne le remplit pas, et il ne dit donc rien de la forme d'un dossier ({@link legacyPerson}).
 */
export const EMAIL = /[\p{L}\p{M}\p{N}._%+-]+@[\p{L}\p{M}\p{N}-]+(\.[\p{L}\p{M}\p{N}-]+)+/u;

/**
 * Une personne telle qu'une chaîne d'avant la 1.18 la nomme : une chaîne qui contient « @ » et n'est pas un identifiant opaque
 * (`who:` depuis le second tour de R159, `person:` au premier). Le serveur n'a jamais exigé de point dans le domaine : son
 * inscription accepte `admin@localhost` (`RegisterRequest`, `@Email`), que {@link EMAIL} ne remplit pas (R159 de #552,
 * relecture du neuvième tour, A).
 */
export function legacyPerson(value: unknown): value is string {
  return typeof value === "string" && value.includes("@") && !/^(who|person):/.test(value);
}

/** Un événement et son acteur, tels que le moteur et l'app les lisent. */
export interface ActorEventLike extends EventLike {
  readonly actor?: { readonly kind?: unknown; readonly id?: unknown };
}

/**
 * Une chaîne d'avant la 1.18, la forme saine que le serveur écrivait avant `accountable` (2c83a518, backend-v1.36.0-rc1) :
 * elle nomme les personnes par leur adresse, depuis le premier dossier (4366bc80), qui a délégué (`requestedBy`, le runner
 * comme l'agent d'essai) et l'acteur d'un geste ou d'un accord. Son début, s'il en a un, ne porte pas `accountable`. Rien
 * d'autre (R159 de #552, relecture du septième tour, d-c) : un dossier qui ne nomme personne par son adresse n'est pas d'avant
 * la 1.18, même sans `accountable` ni début. L'adresse se reconnaît à ce qui la distingue d'un identifiant opaque, jamais au
 * motif des courriels ({@link legacyPerson}) : un faussaire qui ôte `accountable` d'un dossier récent y garde un `requestedBy`
 * en `who:` (relecture du neuvième tour, A). Un dossier qui porte une marque d'un dossier récent ({@link recentForm}) n'en est
 * jamais une (relecture du dixième tour, faible 2).
 */
export function legacyForm(events: readonly ActorEventLike[]): boolean {
  const started = events.find((e) => e.type === "mission.started");
  const data = started && isObj(started.data) ? started.data : {};
  if (recentForm(events)) return false;
  return legacyPerson(data.requestedBy) || events.some((e) => e.actor?.kind === "person" && legacyPerson(e.actor.id));
}

/**
 * Un dossier récent : son début porte `accountable`, ou l'un des champs que seul `open()` écrit avec lui, `request`,
 * `delegatedAt`, `origin`, `mission`, `workspace`, `project` et `taskforce` depuis 2c83a518, `runnerFacts` depuis 35e0c028, tous
 * deux dans backend-v1.36.0-rc1. Aucune version n'a écrit ces champs sans `accountable` : un dossier récent déguisé en dossier
 * d'avant la 1.18, `requestedBy` réécrit en adresse et `accountable` ôté, reste récent, et `accountable` y est exigé (R159 de
 * #552, relecture du dixième tour, faible 2). Seul le début le dit : une fin n'est pas toujours écrite par la version qui a
 * écrit le début, et une mission que la mise à jour vers la 1.36 a trouvée en cours a un début de la 1.35 et une fin de la 1.36,
 * `branch` et `commits` compris (relecture du onzième tour, SPAN). Un faussaire qui ôte aussi ces champs passe encore pour
 * ancien : la seule garde reste alors la consigne.
 */
export function recentForm(events: readonly EventLike[]): boolean {
  const started = events.find((e) => e.type === "mission.started");
  const start = started && isObj(started.data) ? started.data : {};
  return RECENT_START.some((field) => field in start);
}

/** Ce que seul `open()` écrit dans le début, avec `accountable` ({@link recentForm}). */
const RECENT_START: readonly string[] = ["accountable", "request", "delegatedAt", "origin", "mission", "workspace", "project", "taskforce",
  "runnerFacts"];

/** Un champ que le serveur écrit toujours dans le début ou la fin d'une mission, et qui manque, avec l'événement qui le porte. */
/** Les champs du début et de la fin que le serveur écrit toujours ({@link requiredGaps}). */
export type RequiredField =
  | "issue" | "requestedBy" | "agent" | "rules" | "accountable" | "mission" | "workspace" | "request" | "delegatedAt" | "origin"
  | "status" | "summary" | "resultUrl" | "error" | "branch" | "commits";

export interface RequiredGap {
  readonly seq: number;
  readonly field: RequiredField;
}

/** Le début de toute mission, depuis le premier dossier : le runner (4366bc80), l'agent d'essai (072719b9), puis `open()`. */
const START_ALWAYS: readonly RequiredField[] = ["issue", "requestedBy", "agent", "rules"];
/** Le début qu'écrit `open()` depuis 2c83a518, avec `accountable`, pour le runner comme pour l'agent d'essai. */
const START_SINCE_ACCOUNTABLE: readonly RequiredField[] = ["request", "delegatedAt", "origin"];
/** La fin de toute mission, depuis le premier dossier (4366bc80), puis depuis 2c83a518, avec `accountable`. */
const END_ALWAYS: readonly RequiredField[] = ["summary", "resultUrl", "error"];
const END_SINCE_ACCOUNTABLE: readonly RequiredField[] = ["branch", "commits"];

/**
 * Ce que le serveur écrit toujours dans le début et la fin d'une mission, et qui manque à un dossier scellé (R159 de #552,
 * relecture du septième tour : ce que le serveur écrit toujours est exigé ; l'audit du neuvième tour). Un champ n'est exigé
 * que si toutes les versions étiquetées qui ont pu écrire le dossier l'écrivaient :
 * - `issue`, `requestedBy`, `agent` et `rules` dans le début, `status`, `summary`, `resultUrl` et `error` dans la fin : depuis
 *   le premier dossier (4366bc80, backend-v1.9.0-rc1), pour le runner comme pour l'agent d'essai (072719b9) ; une valeur
 *   nulle est saine, la clé ôtée ne l'est pas ;
 * - `accountable`, `mission`, `workspace`, `request`, `delegatedAt` et `origin` dans le début, `branch` et `commits` dans la fin : `open()`
 *   et `end()` les écrivent ensemble depuis 2c83a518 (backend-v1.36.0-rc1). Un début qui porte ce que seul `open()` écrit est
 *   récent ({@link recentForm}), et tous y sont exigés ; un début qui n'en porte rien n'est sain que d'avant la 1.18
 *   ({@link legacyForm}), et rien de cette version n'y est alors exigé, pas même dans une fin que la 1.36 a écrite.
 * Sans sceau, rien n'est exigé : le dossier entier n'est pas signé, et la page le dit déjà.
 */
export function requiredGaps(events: readonly ActorEventLike[], sealed: boolean): RequiredGap[] {
  if (!sealed) return [];
  const gaps: RequiredGap[] = [];
  const started = events.find((e) => e.type === "mission.started");
  const start = started && isObj(started.data) ? started.data : {};
  const recent = recentForm(events);
  if (started) {
    for (const field of START_ALWAYS) if (!(field in start)) gaps.push({ seq: started.seq, field });
    if (!recent) {
      if (!legacyForm(events)) gaps.push({ seq: started.seq, field: "accountable" });
    } else {
      if (!("accountable" in start)) gaps.push({ seq: started.seq, field: "accountable" });
      if (typeof start.mission !== "number") gaps.push({ seq: started.seq, field: "mission" });
      if (typeof start.workspace !== "string") gaps.push({ seq: started.seq, field: "workspace" });
      for (const field of START_SINCE_ACCOUNTABLE) if (!(field in start)) gaps.push({ seq: started.seq, field });
    }
  }
  for (const end of events.filter((e) => e.type === "mission.ended")) {
    const data = isObj(end.data) ? end.data : {};
    if (typeof data.status !== "string") gaps.push({ seq: end.seq, field: "status" });
    for (const field of [...END_ALWAYS, ...(recent ? END_SINCE_ACCOUNTABLE : [])]) if (!(field in data)) gaps.push({ seq: end.seq, field });
  }
  return gaps;
}

/** Les gestes qu'un dossier ouvert à la décision peut porter : les décisions sur le résultat, et la reprise demandée. */
const OPENED_GESTURES = new Set([...RESULT_DECISIONS, "ASK_FOR_CHANGES"]);

/**
 * Un dossier fait seulement de ce que porte un dossier ouvert à la décision (R159 de #552, relecture du septième tour,
 * c-d-bis) : des notes de personnes, des gestes sur le résultat, des effacements (une note de purge, ou celui d'une
 * personne) et la note d'un sceau tardif. `MissionEvidenceService.end` n'écrit rien pour une mission sans dossier (un autre
 * fournisseur, une mission d'avant les dossiers) ; le premier geste sur son résultat en ouvre un (`ensureDossier`), qui n'est
 * scellé que tard (`sealLate`), et jamais par le sceau de la fin.
 */
export function openedAtDecision(events: readonly EventLike[]): boolean {
  return events.length > 0 && events.every((e) => {
    const data = isObj(e.data) ? e.data : {};
    if (e.type === "note") return data.kind === "person" || data.kind === "erased" || data.kind === "late-seal";
    if (e.type !== "human.decision") return false;
    return data.kind === "erased"
      || (typeof data.approval !== "number" && typeof data.decision === "string" && OPENED_GESTURES.has(data.decision));
  });
}

/**
 * Une fin de mission qui manque (c-d, c-d-bis) : "removed", une décision sur le résultat sans la fin ; "sealedWithoutEnd", le
 * sceau de la fin sans la fin ; "openedAtDecision", un dossier ouvert à la décision ; null sinon.
 */
export type EndMissing = "removed" | "sealedWithoutEnd" | "openedAtDecision" | null;

/**
 * Un dossier sans `mission.ended` (R159 de #552, relecture du sixième tour, c-d ; du septième, c-d-bis). Le serveur ne prend
 * une décision sur le résultat (APPLY, DISCARD, RETRY, MARK_DONE, MERGE) que sur une mission finie
 * (`MissionResultService.decidable`, `MissionMerges`), et la fin entre au dossier dans la transaction qui finit la mission
 * (`DeliveryRunner.applyPollStatus`, `MissionEvidenceService.end`), avant le sceau de la fin, le seul qui ne soit pas tardif
 * (depuis 2c83a518, avec la réserve qui garde la fin d'un dossier plein, 830492db : backend-v1.36.0-rc1 pour les deux). Une
 * décision sans fin : "removed", sauf pour un dossier fait seulement de ce que porte un dossier ouvert à la décision, sans
 * sceau ou d'un sceau tardif ({@link openedAtDecision}). Un sceau qui n'est pas tardif, sans fin : "sealedWithoutEnd". Un
 * accord sur une action (`approval`) n'est pas une décision sur le résultat.
 */
export function endMissing(events: readonly EventLike[], seal: { readonly late: boolean } | null = null): EndMissing {
  if (events.some((e) => e.type === "mission.ended")) return null;
  const decided = events.some((e) => e.type === "human.decision" && isObj(e.data) && typeof e.data.approval !== "number"
    && typeof e.data.decision === "string" && RESULT_DECISIONS.has(e.data.decision));
  if (decided) return openedAtDecision(events) && (seal === null || seal.late) ? "openedAtDecision" : "removed";
  return seal !== null && !seal.late ? "sealedWithoutEnd" : null;
}

/**
 * Un dossier scellé sans `mission.started`, qui n'est pas un dossier ouvert à la décision : son début ôté (neuvième tour).
 * Le serveur l'écrit en premier pour toute mission qu'un runner prend, depuis le premier dossier (4366bc80, backend-v1.9.0-rc1).
 */
export function startMissing(events: readonly EventLike[], sealed: boolean): boolean {
  return sealed && !events.some((e) => e.type === "mission.started") && !openedAtDecision(events);
}

/** Ce qui a empêché TaskForce d'écrire son témoin, tel que la page et le vérificateur le nomment, de mêmes mots. */
export type WitnessCause =
  | { readonly kind: "unreachable" | "noAccess" | "refused" | "none" }
  | { readonly kind: "said"; readonly text: string };

/**
 * La cause seule d'un témoin que GitHub a empêché, tirée de la raison qu'écrit le serveur (`MissionWitness`), qui y donnait
 * aussi une consigne à qui agissait dans l'app : GitHub injoignable, aucun accès, un accès refusé, sinon la première
 * proposition de la raison ; "none" quand il n'en reste rien (R159 de #552, relecture du sixième tour, G8).
 */
export function witnessCause(reason: unknown): WitnessCause {
  const text = typeof reason === "string" ? reason.trim() : "";
  if (/^GitHub can't be reached\b/i.test(text)) return { kind: "unreachable" };
  if (/^(Connect GitHub to this workspace|Sign in to GitHub first)\b/i.test(text)) return { kind: "noAccess" };
  if (/^(reconnect GitHub|sign in to GitHub again)\b/i.test(text)) return { kind: "refused" };
  const said = (text.split(/:\s|\.\s/)[0] ?? "").replace(/\.$/, "").trim();
  return said === "" ? { kind: "none" } : { kind: "said", text: said };
}

/** L'en-tête tel que la chaîne le donne, et les champs qu'elle couvre (EvidenceHeader côté serveur). */
export function headerOf(events: readonly ChainedEvent[]): { header: Obj; covered: string[] } {
  const header: Obj = {};
  const covered: string[] = [];
  let started: Obj | null = null;
  let agentNote: Obj | null = null;
  for (const event of events) {
    const data = isObj(event.data) ? (event.data as Obj) : null;
    if (!started && event.type === "mission.started") started = data ?? {};
    if (event.type === "note" && data?.kind === "agent") agentNote = data;
  }
  if (!started) return { header, covered };
  const copy = (field: string, as: string): void => {
    if (Object.hasOwn(started as Obj, field)) {
      header[as] = (started as Obj)[field] ?? null;
      covered.push(as);
    }
  };
  copy("mission", "id");
  copy("workspace", "workspace");
  copy("project", "project");
  copy("issue", "issue");
  copy("requestedBy", "requestedBy");
  if (isObj(started.agent)) {
    const agent = started.agent;
    const model = agentNote && agentNote.model !== null && agentNote.model !== undefined ? agentNote.model : agent.model;
    header.agent = { kind: agent.kind ?? null, model: model ?? null, version: agentNote?.version ?? null };
    covered.push("agent");
  }
  if (isObj(started.rules)) {
    header.rules = { version: started.rules.version ?? null, digest: started.rules.digest ?? null };
    covered.push("rules");
  }
  copy("runner", "runner");
  // D'où viennent les faits du runner (R159, M5) : du poste de l'agent. Absent d'une mission sans runner.
  copy("runnerFacts", "runnerFacts");
  copy("taskforce", "taskforce");
  return { header, covered };
}

/** L'encodage préalable à la signature de DSSE (PAE) : `DSSEv1 <len> <type> <len> <corps>`, longueurs en octets. */
export function pae(payloadType: string, payload: Bytes): Bytes {
  const type = utf8(payloadType);
  return concat(utf8(`DSSEv1 ${type.length} ${payloadType} ${payload.length} `), payload);
}

/** L'identifiant d'une clé publique : `sha256:` et l'empreinte de son SubjectPublicKeyInfo en DER. */
export function keyId(spki: Bytes): Promise<string> {
  return sha256(spki);
}

const sameJson = (a: unknown, b: unknown): boolean => {
  try {
    return canonicalJson((a ?? null) as Json) === canonicalJson((b ?? null) as Json);
  } catch {
    return JSON.stringify(a) === JSON.stringify(b);
  }
};

/**
 * Une clé de confiance donnée au vérificateur : son identifiant (`sha256:...`), ou sa clé publique Ed25519 (un bloc PEM
 * `PUBLIC KEY`, ou le SubjectPublicKeyInfo en base64) ; null si elle ne se lit pas.
 */
export async function trustedKeyId(key: string): Promise<string | null> {
  const value = key.trim();
  if (/^sha256:[0-9a-f]{64}$/.test(value)) return value;
  const pem = /-----BEGIN PUBLIC KEY-----([\s\S]*?)-----END PUBLIC KEY-----/.exec(value);
  let spki: Bytes;
  try {
    spki = fromBase64(pem ? (pem[1] ?? "") : value);
  } catch {
    return null;
  }
  return (await ed25519Key(spki)) ? keyId(spki) : null;
}

export type Level = "ok" | "info" | "warn" | "fail";

export interface Line {
  level: Level;
  text: string;
}

/**
 * Ce que le sceau prouve, pour la première ligne du verdict (R159, B1) : signé par la clé que l'on croit (`trusted`),
 * signé par la seule clé que le fichier porte, que n'importe qui peut fabriquer (`self`), pas de sceau (`none`), ou un
 * sceau qui ne tient pas (`broken`), ou un sceau que cette plateforme ne sait pas vérifier, faute d'Ed25519 (`unchecked`).
 */
export type SealState = "trusted" | "self" | "none" | "broken" | "unchecked";

export interface Reading {
  lines: Line[];
  seal: SealState;
  /**
   * Le sceau qui tient a été posé tard (R159, second tour, N5) : sur un dossier fini avant que TaskForce ne scelle, à
   * cette date. Il prouve la chaîne telle qu'elle était ce jour-là, rien de ce qui précède. Null sinon.
   */
  lateOn: string | null;
  /**
   * Les décisions que le vérificateur n'a pas pu rejuger (R159, troisième tour, c-b) : prises sur un fait coupé pour tenir
   * au dossier, ou sans leurs faits ; celles que le runner prend lui-même, hors du paquet (quatrième tour, d-f) ; et les
   * accords pour la mission sans faits (R159 de #555, e-c). La première ligne les compte.
   */
  notJudged: { cut: number; noFacts: number; runner: number; allowedForMission: number };
  /**
   * La pull request que nomme la fin de la mission sous la tête du témoin ; sans témoin, celle de la dernière fin (R159 de
   * #552, sixième tour).
   */
  pullRequest: string | null;
  /** Le paquet vient d'un socle plus récent que ce vérificateur : aucune décision ne se rejuge ici, et il ne peut pas conclure. */
  newerFloor: boolean;
  /**
   * La clé à passer à --key est celle que montre le commentaire de TaskForce dans cette pull request : le dossier en nomme un
   * qui tient, y mène, et porte une clé. Sinon, celle que l'exploitant publie.
   */
  keyInComment: boolean;
}

export interface SealReading {
  /** La signature tient avec la clé que l'énoncé porte. */
  valid: boolean;
  statement: Obj | null;
  keyId: string | null;
  reason?: string;
}

/** Ouvre une enveloppe DSSE et vérifie sa signature Ed25519 avec la clé publique de l'énoncé. */
export async function openSeal(envelope: unknown): Promise<SealReading> {
  if (!isObj(envelope) || envelope.payloadType !== PAYLOAD_TYPE || typeof envelope.payload !== "string") {
    return { valid: false, statement: null, keyId: null, reason: "not a DSSE envelope of an in-toto statement" };
  }
  let payload: Bytes;
  let statement: Obj;
  try {
    payload = fromBase64(envelope.payload);
    const parsed: unknown = JSON.parse(text(payload));
    if (!isObj(parsed)) throw new Error("not an object");
    statement = parsed;
  } catch {
    return { valid: false, statement: null, keyId: null, reason: "the envelope does not hold a JSON statement" };
  }
  if (statement._type !== STATEMENT_TYPE || !FORMATS.map(predicateType).includes(String(statement.predicateType))) {
    return { valid: false, statement, keyId: null, reason: "the envelope does not hold a TaskForce evidence statement" };
  }
  // Le format que le prédicat nomme est celui de son type : l'un ne se change pas sans l'autre (ADR-032).
  if (!isObj(statement.predicate) || predicateType(String(statement.predicate.format)) !== statement.predicateType) {
    return { valid: false, statement, keyId: null, reason: "the seal's format is not the one its type names" };
  }
  const key = isObj(statement.predicate) && isObj(statement.predicate.key) ? statement.predicate.key : {};
  if (key.algorithm !== "ed25519" || typeof key.publicKey !== "string") {
    return { valid: false, statement, keyId: null, reason: "the seal is not an Ed25519 signature" };
  }
  let spki: Bytes;
  try {
    spki = fromBase64(key.publicKey);
  } catch {
    return { valid: false, statement, keyId: null, reason: "the public key of the seal is not base64" };
  }
  const id = await keyId(spki);
  if (id !== key.id) return { valid: false, statement, keyId: id, reason: "the key id does not match the public key" };
  const signatures = Array.isArray(envelope.signatures) ? (envelope.signatures as unknown[]) : [];
  const signature = signatures.find((s): s is Obj => isObj(s) && s.keyid === id && typeof s.sig === "string");
  if (!signature) return { valid: false, statement, keyId: id, reason: "no signature of the key the statement names" };
  const publicKey = await ed25519Key(spki);
  if (!publicKey) return { valid: false, statement, keyId: id, reason: "the public key of the seal is not an Ed25519 key" };
  let sig: Bytes;
  try {
    sig = fromBase64(String(signature.sig));
  } catch {
    return { valid: false, statement, keyId: id, reason: "the signature is not base64" };
  }
  return (await verifyEd25519(publicKey, pae(PAYLOAD_TYPE, payload), sig)) ? { valid: true, statement, keyId: id }
    : { valid: false, statement, keyId: id, reason: "the signature does not hold: the statement was changed after it was sealed" };
}

/**
 * Les décisions que le runner prend lui-même, hors du paquet (approvals.ts) : une action trop longue pour être accordée (un
 * de ses faits, ou l'action entière qu'une demande montre), une commande qui change les réglages de git, le plafond des
 * changements. Un paquet ne les rejuge pas, et la
 * première ligne les compte. Tout autre {@code cap:} se rejuge : un runner ne soustrait plus une décision au rejugement en
 * la nommant ainsi (R159 de #551, quatrième tour, d-f). Chacune ne se compte que sous l'effet que le runner lui donne, un
 * refus pour les deux bornes, une demande pour le plafond ; sous un autre, elle se rejuge : un runner modifié ne soustrait
 * plus une action permise en lui donnant l'un de ces noms (R159 de #567, M4).
 */
const RUNNER_CAPS: ReadonlyMap<string, string> = new Map([
  ["cap:fact-length", "deny"], ["cap:approval-length", "deny"], ["cap:git-settings", "deny"], ["cap:taskforce-changes", "ask"],
]);
/**
 * Un accord qu'une personne a donné pour toute la mission : il ne vient pas du paquet. Le runner ne l'applique qu'à ce que les
 * règles demandent à une personne, jamais à une décision qui lie (approvals.ts, askPerson ; {@link bindingCall}), et l'écrit
 * sans faits (agent.ts, onMissionAllowed) : la première ligne le compte. S'il porte des faits, il se rejuge, et seul un « ask »
 * des règles qui ne lie pas l'accepte : sous ce nom, un runner ne soustrait plus au rejugement une action que les règles
 * refusent, n'ont pas à demander, ou demandent à chaque fois (R159 de #555, premier tour, e-c). Aucune version étiquetée du
 * runner n'a écrit un accord avec ses faits : les bureaux 1.4.0 à 1.12.0, qui l'appliquaient aussi à une décision qui lie,
 * l'écrivaient sans faits, et leurs dossiers ne se rejugent pas.
 */
const MISSION_ALLOWANCE = /^allowed for this mission/;
/** Pourquoi un accord pour la mission rejugé ne tient pas : la fin de sa ligne (R159 de #555, second tour, f1). */
const ALLOWANCE_COVERS = "an allowance for the mission covers only an action the rules ask about without binding.";

/** Ce que le dossier garde d'un fait jugé ; au-delà, le runner le coupe et le dit (R159, L4 ; second tour, N2). */
export const MAX_FACT = 4000;
const CUT_MARK = /\n\[TaskForce cut this text here: (\d+) characters in all\]$/;

/**
 * Un fait que le runner a coupé pour tenir au dossier (R159 de #551, troisième tour, c-b) : la marque au bout d'un fait de
 * la longueur de la coupe, {@link MAX_FACT} unités, ou une de moins quand la coupe a reculé devant une paire de
 * substitution, et qui annonce plus de {@link MAX_FACT} caractères. Une marque ailleurs ne soustrait rien au rejugement.
 */
function cutToFit(value: unknown): boolean {
  if (typeof value !== "string" || (value.length !== MAX_FACT && value.length !== MAX_FACT - 1)) return false;
  const mark = CUT_MARK.exec(value);
  return mark !== null && Number(mark[1]) > MAX_FACT;
}

/** Des faits dont l'un a été coupé pour tenir au dossier : les règles ont jugé le fait entier, qu'on n'a plus. */
const cutFacts = (facts: readonly Facts[]): boolean => facts.some((part) => isObj(part) && Object.values(part).some(cutToFit));

/**
 * La marque que le runner pose sur un fait qui porte un secret (taskforce-runner, facts.ts) : une valeur ainsi retenue ne
 * se compare à rien.
 */
const WITHHELD = "[TaskForce withheld this text: it carries a secret]";

/**
 * Des faits sans marque, ou dont la marque est saine : celle d'un refus, chaque fait marqué portant `secret: "true"` (R159
 * de #565, M3). Le refus peut être d'une autre règle que celle du socle : une règle qui refuse déjà garde son nom, et entre
 * deux refus, le premier morceau l'emporte (second tour, N2) ; le rejugement qui suit exige la même règle, et un refus ne
 * cache rien qui ait tourné.
 */
function withheldAsSecret(facts: readonly Facts[], effect: string): boolean {
  const marked = facts.filter((part) => isObj(part) && Object.values(part).includes(WITHHELD));
  if (marked.length === 0) return true;
  return effect === "deny" && marked.every((part) => part.secret === "true");
}

/** Des faits qui sont tous des textes, comme le runner les écrit : les règles ne jugent que des textes (second tour, N3). */
const textFacts = (facts: readonly unknown[]): boolean =>
  facts.every((part) => isObj(part) && Object.values(part).every((value) => typeof value === "string"));

const shortHash = (hash: unknown): string => (typeof hash === "string" ? `${hash.slice(0, 19)}...` : String(hash));

const CUSTODY: Record<string, string> = {
  "same-machine": "the signing key is on the same machine as the agent: the agent could have read it, so this seal does not prove the record was not changed during the mission",
  "separate-machine": "the operator declares the signing key is kept on a machine where no agent runs (TaskForce cannot check this)",
};

/**
 * Un texte gardé à côté de la chaîne, face à l'empreinte que la chaîne porte : `{ salt, text }`, et l'empreinte est le
 * SHA-256 du sel (32 chiffres hexadécimaux) suivi du texte (R159, M6). Un texte sans son sel ne se vérifie pas.
 */
async function textMatches(hash: string, entry: unknown): Promise<boolean> {
  if (!isObj(entry) || typeof entry.salt !== "string" || !/^[0-9a-f]{32}$/.test(entry.salt) || typeof entry.text !== "string") {
    return false;
  }
  return (await sha256(`${entry.salt}${entry.text}`)) === hash;
}

/** Ce que `definitionChanged` porte quand le réglage de test du projet, dans TaskForce, a changé (R159, second tour, L-b). */
export const TEST_SETTING = "taskforce:test-command";
/**
 * Ce que `definitionChanged` porte quand le runner n'a pas pu lire les fichiers que la branche change : il ne peut pas dire si
 * ce qui définit les tests a changé, et le dossier ne dit pas que rien n'a changé. Le runner écrit le même nom.
 */
export const CHANGES_UNREAD = "taskforce:changes-unread";
/** Le nom de la demande des tests du projet, que le runner pose lui-même : le serveur l'écrit au dossier. */
export const PROJECT_TESTS = "Run the project's tests";

const RUNNER_FACTS = "The runner's facts (its tests, the agent and its model, the numbers of its events) come from the computer "
  + "where the agent works: they are worth what that computer is worth, whatever the custody of the key.";

/** Les champs de l'en-tête qu'un dossier d'avant la 1.18 peut porter sans que la chaîne les couvre. */
const HEADER_FIELDS = ["id", "workspace", "project", "issue", "requestedBy", "agent", "rules"];

/** L'en-tête face à la chaîne : les champs qu'elle couvre, ceux qui diffèrent, ceux que le fichier n'a plus, et le reste. */
export interface HeaderCheck {
  readonly covered: readonly string[];
  readonly differs: readonly string[];
  readonly missing: readonly string[];
  readonly uncovered: readonly string[];
}

/**
 * Les textes gardés à côté de la chaîne, chacun par son empreinte : ceux qui la tiennent, ceux qui ont changé, ceux que
 * la chaîne ne nomme pas (ajoutés après coup), et ceux qu'elle nomme sans que le fichier les porte (effacés, ou pas exportés).
 */
export interface TextsCheck {
  readonly referenced: number;
  readonly matches: readonly string[];
  readonly changed: readonly string[];
  readonly unnamed: readonly string[];
  readonly absent: readonly string[];
}

/** Le paquet de règles : là ou non, son empreinte, et chaque décision rejugée qui ne donne pas la même chose. */
export interface RulesCheck {
  readonly present: boolean;
  readonly digestHolds: boolean;
  readonly judged: number;
  /** Les décisions prises sur un fait que le dossier n'a gardé qu'en partie : elles ne se rejugent pas (second tour, N2). */
  readonly cut: number;
  /** Les décisions des règles qui ne gardent pas leurs faits : elles ne se rejugent pas non plus (troisième tour, c-b). */
  readonly noFacts: number;
  /** Les décisions que le runner prend lui-même ({@link RUNNER_CAPS}) : hors du paquet, comptées (quatrième tour, d-f). */
  readonly runner: number;
  /** Les accords pour la mission sans faits ({@link MISSION_ALLOWANCE}) : ils ne se rejugent pas, et sont comptés (e-c). */
  readonly allowedForMission: number;
  /**
   * Chaque décision rejugée qui ne donne pas la même chose ; `allowance` : un accord pour la mission qui ne tient pas (f1) ;
   * `withheld` : un fait retenu pour un secret hors d'un refus qui le dit (R159 de #565, M3) ; `notText` : un fait qui n'est
   * pas un texte (second tour, N3). Ces deux-là ne se rejugent pas : `effect` et `rule` y valent `none`.
   */
  readonly differ: ReadonlyArray<{ readonly seq: number; readonly effect: string; readonly rule: string; readonly recorded: string;
    readonly recordedRule: string; readonly allowance?: true; readonly withheld?: true; readonly notText?: true }>;
}

/** Le sceau : ce qu'il prouve, et ce que son énoncé dit de lui. */
export interface SealCheck {
  readonly state: SealState;
  /** Pourquoi il ne tient pas, ou pourquoi la clé donnée ne se lit pas. */
  readonly reason: string | null;
  readonly kind: "signature" | "subject" | "head" | "header" | "format" | "key" | "unreadableKey" | "noSeal" | "unsupported" | null;
  readonly seq: number | null;
  readonly sealedAt: string | null;
  readonly keyId: string | null;
  readonly custody: "same-machine" | "separate-machine" | null;
  readonly kept: boolean | null;
  /** Les événements venus après le sceau : rien ne les signe. */
  readonly after: number;
  /** Un sceau tardif, posé sur un dossier fini avant que TaskForce ne scelle (R159, second tour, N5). */
  readonly late: boolean;
}

/** Un témoin : écrit ou non, et si la tête qu'il nomme est dans cette chaîne. */
export interface WitnessCheck {
  readonly seq: number;
  readonly written: boolean;
  readonly holds: boolean;
  readonly root: string | null;
  readonly at: number | null;
  readonly where: string | null;
  /** La clé qui a scellé la tête, que le commentaire porte aussi (R159, second tour, N6) ; nulle pour une note plus ancienne. */
  readonly key: string | null;
  readonly reason: string | null;
  /** Un premier échec, que TaskForce reprend pendant les sept jours qui suivent la fin (R159 de #551, troisième tour, c-d). */
  readonly retrying: boolean;
  /** L'issue d'un témoin que TaskForce n'a pas pu écrire en sept jours : il a cessé d'essayer (c-d). */
  readonly abandoned: boolean;
  /**
   * La pull request que nomme la fin de la mission sous sa tête ({@link endUnder}) ; sans tête, celle de la dernière fin.
   * Le seul chemin vers l'ancre (R159 de #552, sixième tour).
   */
  readonly pullRequest: string | null;
  /** Son lien (`where`) mène-t-il à cette pull request, elle-même ou l'un de ses commentaires ({@link leadsTo}) ? */
  readonly leads: boolean;
  /**
   * La mission avait-elle fini à sa tête : une `mission.ended` à cet événement ou avant ? TaskForce écrit son témoin une fois
   * la mission finie ; une note qui nomme un événement d'avant la fin le dit, pas un lien ailleurs (huitième tour, G3).
   */
  readonly ended: boolean;
  /** Une note non écrite sur une pull request, sans sa tête dans cette chaîne ({@link witnessHeadless}) : le dossier a changé. */
  readonly headless: boolean;
}

/** Ce que le dossier dit de la lecture du web (ADR-032), et ce qui ne s'y accorde pas. */
export interface WebCheck {
  /** Le format du fichier et le socle de son paquet ne vont pas ensemble : le second format vient du socle 2. */
  readonly formatMismatch: { readonly format: string; readonly floor: number } | null;
  /** Le paquet a été émis pour un socle plus récent que celui de ce vérificateur : ses décisions ne se rejugent pas ici. */
  readonly newerFloor: number | null;
  /** Les pages dont le site ou la provenance ne sont pas ceux que donnent leur adresse et les sources de la mission. */
  readonly differ: ReadonlyArray<{ readonly seq: number; readonly fact: "host" | "source"; readonly recorded: string; readonly expected: string }>;
  /**
   * La première lecture du web, dans un dossier du second format : la plus tôt de la première décision qui en permet une
   * à l'agent et du premier résultat d'une lecture qui a rendu quelque chose (R159 de #570, M4).
   */
  readonly firstRead: number | null;
  /**
   * L'outil de l'entreprise d'où la tâche a été importée, dans un dossier du second format : la mission a un contenu du
   * dehors en main dès son début (R158 ; R159 de #570, B2). Null pour une tâche écrite dans TaskForce.
   */
  readonly importedFrom: string | null;
  /**
   * Un agent a écrit le texte de la tâche par TaskForce, dans un dossier du second format : comme celui d'une tâche
   * importée, un contenu du dehors dès le début (ADR-032).
   */
  readonly writtenByAgent: boolean;
  /**
   * Un agent a écrit un commentaire de la tâche par TaskForce, dans un dossier du second format : la mission lit le fil avec
   * la tâche, un contenu du dehors dès le début aussi (ADR-032).
   */
  readonly commentByAgent: boolean;
  /**
   * Une reprise qui part avec un contenu du dehors en main, dans un dossier du second format, comme son début le dit
   * (`mission.started.outside`) : la mission qu'elle continue (`of`, null si le début ne la nomme pas) et ce qu'elle a en
   * main (`session`, la conversation qu'elle reprend ; `web`, une lecture du web de sa chaîne ; `taskforce`, un texte du dehors
   * que sa chaîne a lu en entier par TaskForce ; `command`, une commande de sa chaîne sortie de la copie) (R159 de #570, B3).
   * Null sinon.
   */
  readonly followUp: { readonly of: number | null; readonly outside: readonly string[] } | null;
  /**
   * Le premier résultat d'une action sortie de la copie que l'agent a reçu, dans un dossier du second format : le premier
   * que le runner garde (`output`) ; ou, dans un dossier qui dit suivre la règle ({@link WebCheck.before}), entier, pour une
   * action que les règles laissent sortir et dont le dossier ne garde aucun résultat, la décision qui l'a laissée partir, ou
   * l'accord de la personne. Ce qu'elle rapporte est un contenu du dehors, qu'elle réussisse ou non, qu'une règle ou une
   * personne l'ait laissée partir.
   */
  readonly firstCommand: number | null;
  /** Les résultats d'actions sorties de la copie que le dossier garde. */
  readonly commands: number;
  /**
   * Le dossier ne dit pas suivre la règle par laquelle TaskForce compte ce que les outils de l'agent rapportent du dehors
   * (`outsideRule`, dans la note du runner sur l'agent) : il vient d'un runner d'avant. Vrai seulement quand une action que
   * ces règles font sortir y a été laissée partir : rien ne s'en présume, et le verdict le dit, sans échec.
   */
  readonly before: boolean;
  /**
   * Dans un dossier qui dit suivre la règle, des événements du runner ne sont jamais arrivés, et une action sortie de la copie
   * n'y a pas de résultat : il a pu s'y perdre, rien ne s'en présume, et la vérification dit qu'elle n'a pas pu se faire.
   */
  readonly unchecked: boolean;
  /**
   * Dans un dossier complet qui dit suivre la règle, les accords de la personne (`human.decision`) pour une action sortie de la
   * copie dont le dossier ne garde aucun résultat : TaskForce ne sait pas si elle est partie. Un avertissement, jamais un échec.
   */
  readonly approvedUnseen: readonly number[];
  /**
   * Les commandes de l'agent qu'une règle de l'espace garde dans la copie, pour un programme dont TaskForce ne sait pas où il
   * va : TaskForce s'en remet à la règle. Leurs événements, et les identifiants de ces règles.
   */
  readonly trusted: { readonly seqs: readonly number[]; readonly rules: readonly string[] };
  /**
   * Les mêmes, pour un programme qui peut aller chercher ce qui manque au projet (`npx`, `CAN_LEAVE`) : TaskForce s'en remet
   * à la règle là aussi, et la page dit ce que la règle couvre.
   */
  readonly fetches: { readonly seqs: readonly number[]; readonly rules: readonly string[] };
  /**
   * Les décisions de l'agent, après cette lecture ou ce résultat, ou dès le début d'une tâche importée, d'une tâche qu'un agent a écrite
   * ou d'une reprise qui part avec un contenu du dehors, qui ne portent pas `untrusted`.
   */
  readonly untrusted: readonly number[];
  /** Les lectures qu'aucune décision gardée n'a jugées. */
  readonly unjudged: readonly number[];
  /** Les lectures que le dossier garde. */
  readonly reads: number;
}

/** Ce qu'un dossier dont la chaîne tient prouve, et ne prouve pas, champ par champ ; {@link readDossier} le dit en lignes. */
export interface DossierCheck {
  readonly header: HeaderCheck;
  readonly texts: TextsCheck;
  readonly rules: RulesCheck;
  readonly gaps: ReadonlyArray<{ readonly seq: number; readonly text: string }>;
  /** Le runner a pris la mission : ses faits viennent du poste de l'agent (R159, M5). */
  readonly runnerFacts: boolean;
  readonly definitionChanged: ReadonlyArray<{ readonly seq: number; readonly paths: readonly string[] }>;
  /** Ce que le runner a regardé de la définition des tests, changé ou non : une liste, pas une preuve (second tour, L-b). */
  readonly definitions: ReadonlyArray<{ readonly seq: number; readonly paths: readonly string[] }>;
  /**
   * Des tests que le runner dit lancés sous un oui donné plus tôt, et que le dossier contredit : cette mission a aussi demandé
   * ce oui (`asked`, l'événement de la demande), ou ce oui viendrait de cette mission même (`sameMission`).
   */
  readonly earlierYes: ReadonlyArray<{ readonly seq: number; readonly asked: number | null; readonly sameMission: boolean }>;
  readonly seal: SealCheck;
  readonly witnesses: readonly WitnessCheck[];
  /**
   * Une note de témoin de trop (R159 de #552, relecture du sixième tour, c-a) : plus d'une note écrite, une note après la note
   * écrite, ou une note après le dernier sceau. Null sinon : le témoin se lit alors dans la part scellée.
   */
  readonly witnessOrder: WitnessOrder;
  /** Une décision sur le résultat sans la fin de la mission ({@link endMissing}) ; null sinon. */
  readonly endMissing: EndMissing;
  /** Un dossier scellé sans son début, qui n'est pas un dossier ouvert à la décision ({@link startMissing}). */
  readonly startMissing: boolean;
  /** Ce que le serveur écrit toujours dans le début et la fin, et qui manque à un dossier scellé ({@link requiredGaps}). */
  readonly required: readonly RequiredGap[];
  /** La lecture du web (ADR-032). */
  readonly web: WebCheck;
  /** Les textes que la mission a eus de TaskForce, et d'où ils viennent (ADR-032, V142). */
  readonly origin: OriginCheck;
  /** Chaque pull request ouverte sous l'accord de sa poussée (B2), rejugée sur ce que la personne a accordé. */
  readonly covers: readonly CoverCheck[];
  /** L'arbre du travail et les notes des personnes : ce qui s'y contredit (tree.ts). */
  readonly tree: TreeCheck;
}

/** Un texte du dehors qu'un outil du serveur MCP de TaskForce a rendu : lu en entier, ou vu par son titre, son nom seul. */
export interface OutsideText {
  readonly key: string | null;
  readonly from: string;
  readonly level: "text" | "titles";
}

/** Ce qu'un outil du serveur MCP de TaskForce a rendu à la mission, d'après la note que le serveur écrit à la fin. */
export interface OutsideRead {
  readonly tool: string;
  readonly calls: number | null;
  readonly outside: readonly OutsideText[];
  /** Les textes au-delà de ceux que la note garde. */
  readonly more: number;
}

/** Ce que le dossier dit des textes que la mission a eus de TaskForce (ADR-032, V142). */
export interface OriginCheck {
  /**
   * Un début du second format qui ne dit pas si le nom du projet vient du dehors (`mission.started.request.projectNameMarked`) :
   * le serveur qui l'a écrit ne disait pas d'où viennent les textes qu'il donne. Un dossier du premier format le précède.
   */
  readonly unsaid: boolean;
  /**
   * Pourquoi la mission part dans l'état léger, dans un dossier du second format : le texte de la tâche rédigé depuis des
   * titres du dehors (`textFromTitles`), le nom de son projet venu du dehors (`projectName`). Vide sinon.
   */
  readonly light: ReadonlyArray<"textFromTitles" | "projectName">;
  /** Les décisions de l'agent, dès ce début, qui ne portent ni `titles` ni `untrusted` : le socle n'aurait rien demandé. */
  readonly titles: readonly number[];
  /** Ce que la mission a lu par le serveur MCP de TaskForce, d'après la note du serveur à la fin ; null sans elle. */
  readonly reads: { readonly seq: number; readonly tools: readonly OutsideRead[] } | null;
}

/** Ce qui ne tient pas dans une pull request ouverte sous l'accord de sa poussée. */
export type CoverFault =
  /** Aucune demande de poussée de ce dossier ne la couvrait : la pull request montrée, et la poussée qui la porte. */
  | "noAgreement"
  /** Aucune personne n'a accordé cette poussée avec « Push and open the pull request » avant l'ouverture. */
  | "notChosen"
  /** L'accord avait déjà couvert une pull request. */
  | "twice"
  /** La personne avait accordé la poussée plus de quinze minutes avant l'ouverture. */
  | "late"
  /** La visibilité du dépôt n'est pas celle que la personne a vue, ou n'est pas connue. */
  | "visibility"
  /** Le titre, le corps, les commits, la tête, la base ou le dépôt ne sont pas ceux que la personne a lus. */
  | "otherPullRequest"
  /** La pull request n'est pas jugée sur les faits de la poussée. */
  | "otherFacts"
  /** Les règles du dossier la refusent, ou la demandent à plus que la personne qui a délégué. */
  | "rules";

/** Une pull request ouverte sous l'accord de sa poussée (B2). */
export interface CoverCheck {
  /** L'événement qui l'ouvre sans carte. */
  readonly seq: number;
  /** La demande de la poussée qui la couvrait, et la décision de la personne ; null quand le dossier n'en a pas. */
  readonly agreement: number | null;
  readonly decision: number | null;
  /** La visibilité que la personne a vue à l'accord. */
  readonly visibility: string | null;
  /** Null quand tout ce que la personne a accordé tient. */
  readonly why: CoverFault | null;
}

/**
 * La lecture du web dans la part scellée (ADR-032). Le format et le socle vont ensemble. Une page dit son site et sa
 * provenance telles que son adresse et les sources de la mission les donnent : le socle les a lues pour ne pas demander, et
 * un dossier qui les change ferait passer une page trouvée pour une page fournie. Après la première lecture qui a rendu
 * quelque chose, chaque action de l'agent porte le contenu de dehors : sans lui, le socle n'aurait pas pu demander. Une
 * lecture sans décision qui l'a jugée se dit, un trou pouvant l'expliquer.
 */
function webCheck(format: string, kept: readonly ChainedEvent[], rules: RulesBundle | null, judged: RulesBundle | null): WebCheck {
  const dataOf = (event: ChainedEvent): Obj | null => (isObj(event.data) ? (event.data as Obj) : null);
  const floor = rules !== null && typeof rules.floor === "number" ? rules.floor : 1;
  const formatMismatch = rules !== null && (format === FORMAT_2) !== (floor >= 2) ? { format, floor } : null;
  const newerFloor = floor > floorVersion() ? floor : null;
  const started = kept.find((e) => e.type === "mission.started");
  const listed = started ? dataOf(started)?.sources : undefined;
  const sources: ProvidedSource[] | null = Array.isArray(listed)
    ? listed.filter(isObj).map((s) => ({ url: String(s.url), from: s.from === "task" ? "task" as const : "workspace" as const }))
    : null;
  const differ: Array<{ seq: number; fact: "host" | "source"; recorded: string; expected: string }> = [];
  const page = (seq: number, part: Obj): void => {
    const url = part.url;
    if (typeof url !== "string" || url === WITHHELD || cutToFit(url)) return;
    if (part.host !== undefined && part.host !== hostOf(url)) {
      differ.push({ seq, fact: "host", recorded: String(part.host), expected: hostOf(url) ?? "none" });
    }
    if (part.source !== undefined) {
      const expected = sources === null ? "none" : sourceOf(url, sources);
      if (part.source !== expected) differ.push({ seq, fact: "source", recorded: String(part.source), expected });
    }
  };
  const decided = new Set<string>();
  const unjudged: number[] = [];
  let reads = 0;
  for (const event of kept) {
    const data = dataOf(event);
    if (!data) continue;
    if (event.type === "action.decided" && typeof data.input === "string") decided.add(data.input);
    if (event.type === "action.decided" && data.kind === "decision" && Array.isArray(data.facts)) {
      for (const part of data.facts) if (isObj(part) && part.action === "web.fetch") page(event.seq, part);
    }
    if (event.type === "action.result" && data.kind === "read") {
      reads++;
      if (typeof data.input === "string" && !decided.has(data.input)) unjudged.push(event.seq);
      if (data.action === "web.fetch") page(event.seq, data);
    }
  }
  // La première lecture : la première décision qui permet à l'agent de lire le web (le runner porte `untrusted` dès qu'il la
  // permet), ou le premier résultat d'une lecture qui a rendu quelque chose. Un résultat perdu, ou qui se dit échoué, ne la
  // recule pas (R159 de #570, M4) ; sauf celui d'une lecture demandée qu'une personne a accordée : le runner porte
  // `untrusted` dès l'accord, et son résultat, qu'il dise la réussite ou l'échec, part après (second tour, F9). C'est son
  // résultat qui compte, pas l'accord : le serveur écrit l'accord quand la personne le donne, et une décision que le runner
  // a prise avant de l'apprendre peut arriver au dossier après lui.
  const webRead = (part: unknown): boolean => isObj(part) && (part.action === "web.fetch" || part.action === "web.search");
  const askedReads = new Map<number, string>();
  const allowedReads = new Map<string, number>();
  for (const event of kept) {
    const data = dataOf(event);
    if (!data || typeof data.approval !== "number") continue;
    if (event.type === "action.decided" && typeof data.input === "string"
      && (webRead(data) || (Array.isArray(data.facts) && data.facts.some(webRead)))) askedReads.set(data.approval, data.input);
    const asked = askedReads.get(data.approval);
    if (event.type === "human.decision" && data.decision === "ALLOWED" && asked !== undefined && !allowedReads.has(asked)) {
      allowedReads.set(asked, event.seq);
    }
  }
  const allowsRead = (e: ChainedEvent): boolean => {
    const data = dataOf(e);
    return e.type === "action.decided" && data?.kind === "decision" && data.effect === "allow" && Array.isArray(data.facts)
      && data.facts.some((part) => webRead(part) && isObj(part) && part.actor !== "person");
  };
  const readSomething = (e: ChainedEvent): boolean => {
    const data = dataOf(e);
    if (e.type !== "action.result" || data?.kind !== "read") return false;
    const allowed = typeof data.input === "string" ? allowedReads.get(data.input) : undefined;
    return data.ok === true || (allowed !== undefined && e.seq > allowed);
  };
  const first = format === FORMAT_2 ? kept.find((e) => allowsRead(e) || readSomething(e)) : undefined;
  // Une tâche importée d'un outil de l'entreprise : le contenu du dehors est là dès le début (B2).
  const request = started ? dataOf(started)?.request : undefined;
  const importedFrom = format === FORMAT_2 && isObj(request) && typeof request.importedFrom === "string" && request.importedFrom
    ? request.importedFrom : null;
  // Une tâche dont un agent a écrit le texte par TaskForce : un contenu du dehors dès le début aussi (ADR-032).
  const writtenByAgent = format === FORMAT_2 && isObj(request) && request.writtenByAgent === true;
  // Une tâche dont un agent a écrit un commentaire par TaskForce : la mission lit le fil avec elle (ADR-032).
  const commentByAgent = format === FORMAT_2 && isObj(request) && request.commentByAgent === true;
  // Une reprise qui continue un contenu du dehors, la conversation qu'elle reprend ou ce que sa chaîne a lu du web : il est là
  // dès le début aussi (B3). Une raison que ce vérificateur ne connaît pas compte autant.
  const begun = started ? dataOf(started) : null;
  const given: unknown = begun?.outside;
  const outside = format === FORMAT_2 && Array.isArray(given)
    ? given.filter((reason): reason is string => typeof reason === "string" && reason.length > 0) : [];
  const parent: unknown = begun?.followUpOf;
  const followUp = outside.length > 0 ? { of: typeof parent === "number" ? parent : null, outside } : null;
  // Une commande qui sort de la copie : ce qu'elle rapporte compte dès que l'agent reçoit son résultat, que le runner garde
  // (`output`). Sans ce résultat au dossier, dès la décision qui la laisse partir, ou l'accord de la personne : les règles du
  // paquet, quand son empreinte tient, la rejugent morceau par morceau, comme le runner (`leavesCopy`).
  const outputs = format === FORMAT_2 ? kept.filter((e) => e.type === "action.result" && dataOf(e)?.kind === "output") : [];
  const shownAfter = (input: unknown, seq: number): boolean =>
    typeof input === "string" && outputs.some((e) => e.seq > seq && dataOf(e)?.input === input);
  const leftCopy = (data: Obj): boolean => judged !== null && Array.isArray(data.facts) && data.facts.length > 0
    && textFacts(data.facts) && !cutFacts(data.facts as Facts[]) && leavesCopy(judged, data.facts as Facts[]);
  const askedCommands = new Map<number, ChainedEvent>();
  const presumed: number[] = [];
  const approved: number[] = [];
  const trusted = { seqs: [] as number[], rules: new Set<string>() };
  const fetches = { seqs: [] as number[], rules: new Set<string>() };
  if (format === FORMAT_2) {
    for (const event of kept) {
      const data = dataOf(event);
      if (!data) continue;
      // Une commande que la règle de l'espace garde dans la copie : TaskForce s'en remet à elle, et la page le dit.
      if (event.type === "action.decided" && data.kind === "decision" && judged !== null && Array.isArray(data.facts) && data.facts.length > 0
        && textFacts(data.facts) && !cutFacts(data.facts as Facts[])) {
        const ids = keptByTheirRules(judged, data.facts as Facts[]);
        if (ids.length > 0) {
          const group = mayFetch(data.facts as Facts[]) ? fetches : trusted;
          group.seqs.push(event.seq);
          for (const id of ids) group.rules.add(id);
        }
      }
      if (event.type === "action.decided" && data.kind === "decision" && data.effect === "allow" && leftCopy(data)
        && !shownAfter(data.input, event.seq)) presumed.push(event.seq);
      // La demande que le serveur écrit porte le numéro de l'accord ; la personne l'accorde ensuite.
      if (event.type === "action.decided" && typeof data.approval === "number" && leftCopy(data)) askedCommands.set(data.approval, event);
      const asked = typeof data.approval === "number" ? askedCommands.get(data.approval) : undefined;
      if (event.type === "human.decision" && data.decision === "ALLOWED" && asked !== undefined) {
        if (!shownAfter(dataOf(asked)?.input, event.seq)) approved.push(event.seq);
        askedCommands.delete(data.approval as number);
      }
    }
  }
  // La règle que le dossier dit suivre, dès le début, dans la note que le runner envoie sur l'agent : sans elle, il vient d'un
  // runner d'avant, qui ne comptait pas ce que les outils rapportent, et rien ne s'en présume. Rien non plus dans un dossier
  // sans fin (le runner s'est arrêté avant de rendre ce qu'il attendait), ni dans un dossier dont des événements du runner ne
  // sont jamais arrivés : le résultat a pu s'y perdre, et la page dit que ces commandes n'ont pas pu se vérifier. Un accord
  // de la personne sans résultat au dossier ne présume rien : le runner a pu cesser d'attendre avant lui, et la commande ne
  // pas partir ; la page le dit. Une action qu'une règle a laissée partir, elle, a eu son résultat.
  const follows = kept.some((e) => e.type === "note" && dataOf(e)?.kind === "agent" && typeof dataOf(e)?.outsideRule === "number");
  const ended = kept.some((e) => e.type === "mission.ended");
  const gapped = kept.some((e) => e.type === "note" && dataOf(e)?.kind === "gap");
  const would = presumed.length > 0 || approved.length > 0;
  const before = would && !follows;
  const unchecked = would && follows && ended && gapped;
  const approvedUnseen = follows && ended && !gapped ? approved : [];
  if (!follows || !ended || gapped) presumed.length = 0;
  const firstCommand = [outputs[0]?.seq, ...presumed].reduce<number | null>((min, seq) =>
    (seq === undefined || (min !== null && min <= seq) ? min : seq), null);
  const afterOutside = first === undefined || (firstCommand !== null && firstCommand < first.seq)
    ? (firstCommand === null ? undefined : kept.find((e) => e.seq === firstCommand)) : first;
  const since = importedFrom !== null || writtenByAgent || commentByAgent || followUp !== null ? started : afterOutside;
  const untrusted = since === undefined ? [] : kept.filter((e) => {
    const data = dataOf(e);
    return e.seq > since.seq && e.type === "action.decided" && data?.kind === "decision" && Array.isArray(data.facts)
      && data.facts.some((part) => isObj(part) && part.actor === "agent" && part.untrusted !== "true");
  }).map((e) => e.seq);
  return { formatMismatch, newerFloor, differ, firstRead: first?.seq ?? null, importedFrom, writtenByAgent, commentByAgent, followUp,
    firstCommand, commands: outputs.length, before, unchecked, approvedUnseen, trusted: { seqs: trusted.seqs, rules: [...trusted.rules] },
    fetches: { seqs: fetches.seqs, rules: [...fetches.rules] }, untrusted, unjudged, reads };
}

/** Ce que l'ordre des notes du témoin dit d'un dossier changé après coup (c-a). */
export type WitnessOrder = "twoWritten" | "afterWritten" | "afterSeal" | null;

export interface CheckOptions {
  /** La clé que l'on croit, comme `--key` : un dossier sans sceau, ou scellé par une autre clé, ne tient pas. */
  readonly key?: string;
  /**
   * Les clés qu'une instance de TaskForce dit siennes (sa clé d'aujourd'hui et celles qui ont déjà scellé) : un sceau de
   * l'une d'elles est de confiance ; sans sceau, rien n'échoue pour autant.
   */
  readonly keys?: readonly string[];
}

/**
 * Ce que prouve un dossier dont la chaîne tient ({@link chainOf}), sans rien écrire : l'en-tête face à la chaîne, les
 * textes face à leurs empreintes, le paquet de règles et chaque décision rejugée, les trous, ce que le runner rapporte, le
 * sceau, le témoin. L'app et le vérificateur du runner lisent tous deux ce résultat : le même moteur, le même verdict.
 */
export async function checkDossier(file: Obj, options: CheckOptions = {}): Promise<DossierCheck> {
  const events = file.events as ChainedEvent[];
  const dataOf = (event: ChainedEvent): Obj | null => (isObj(event.data) ? (event.data as Obj) : null);

  // L'en-tête : chaque champ que la chaîne couvre doit être là, et être celui du fichier.
  const mission = isObj(file.mission) ? file.mission : {};
  const { header, covered } = headerOf(events);
  const differs: string[] = [];
  const missingFields: string[] = [];
  for (const field of covered) {
    if (!Object.hasOwn(mission, field)) missingFields.push(field);
    else if (!sameJson(mission[field], header[field])) differs.push(field);
  }
  const uncovered = HEADER_FIELDS.filter((f) => !covered.includes(f) && Object.hasOwn(mission, f));

  // Les textes gardés à côté : chacun doit être nommé par la chaîne, et avoir l'empreinte qu'elle porte.
  const texts = isObj(file.texts) ? file.texts : {};
  const referenced = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (isObj(value)) {
      if (typeof value.sha256 === "string" && typeof value.chars === "number") referenced.add(value.sha256);
      Object.values(value).forEach(walk);
    }
  };
  events.forEach((e) => walk(e.data));
  const matches: string[] = [];
  const changed: string[] = [];
  const unnamed: string[] = [];
  for (const [hash, entry] of Object.entries(texts)) {
    if (!referenced.has(hash)) unnamed.push(hash);
    else if (await textMatches(hash, entry)) matches.push(hash);
    else changed.push(hash);
  }
  const absent = [...referenced].filter((h) => !Object.hasOwn(texts, h));

  // Le sceau. Sans la clé de l'exploitant, une signature qui tient ne prouve que l'accord entre le fichier et la clé
  // qu'il porte lui-même : n'importe qui peut en faire une (R159, B1).
  const seal = await sealCheck(file, events, mission, options);
  // Ce que le dossier dit, sous un sceau, vient de la part qu'il couvre (huitième tour, U2) : les décisions rejugées, les
  // trous, les tests, le témoin, la fin. La chaîne, l'en-tête et les textes se vérifient sur le fichier entier.
  const kept = sealedPart(events, seal.seq);

  // Le paquet de règles : son empreinte, puis chaque décision rejugée avec les faits que la chaîne garde. Sans ses membres
  // nuls, comme le runner le lit à la réclamation (verifiedBundle) et comme l'empreinte le lit.
  const rules = isObj(file.rules)
    ? (JSON.parse(JSON.stringify(file.rules, (_key, v: unknown) => (v === null ? undefined : v))) as RulesBundle)
    : null;
  const declared = isObj(mission.rules) ? mission.rules.digest : undefined;
  let digestHolds = false;
  let judged = 0;
  let cut = 0;
  let noFacts = 0;
  let runner = 0;
  let allowedForMission = 0;
  const differ: Array<{ seq: number; effect: string; rule: string; recorded: string; recordedRule: string; allowance?: true;
    withheld?: true; notText?: true }> = [];
  if (rules) {
    let digest: string | null = null;
    try {
      digest = bundleDigest(rules);
    } catch {
      digest = null;
    }
    digestHolds = digest === rules.digest && (declared === undefined || digest === declared);
    // Un paquet d'un socle plus récent que celui de ce moteur ne se rejuge pas ici : sa ligne le dit (ADR-032).
    if (digestHolds && !(typeof rules.floor === "number" && rules.floor > floorVersion())) {
      for (const event of kept) {
        const data = dataOf(event);
        if (event.type !== "action.decided" || data?.kind !== "decision") continue;
        const ruleId = event.actor?.id ?? "none";
        // La marque d'un fait retenu pour un secret n'est saine que dans un refus, sur des faits qui le disent : ailleurs,
        // elle cacherait ce que l'agent a lu ou écrit, sous l'air d'un secret retenu (R159 de #565, M3). Un fait qui n'est pas
        // un texte ne vient pas d'un runner. Les deux se voient avant tout ce qui ne se rejuge pas (second tour, N3).
        if (Array.isArray(data.facts) && data.facts.length > 0) {
          const notText = !textFacts(data.facts);
          if (notText || !withheldAsSecret(data.facts as Facts[], String(data.effect))) {
            differ.push({ seq: event.seq, effect: "none", rule: "none", recorded: String(data.effect), recordedRule: ruleId,
              ...(notText ? { notText: true as const } : { withheld: true as const }) });
            continue;
          }
        }
        if (RUNNER_CAPS.get(ruleId) === data.effect) {
          runner++;
          continue;
        }
        // Un accord pour la mission permet : un refus écrit sous ce nom n'en est pas un, il se compte et se rejuge comme toute
        // décision (R159 de #555, second tour, f1 et EC1b).
        const allowance = MISSION_ALLOWANCE.test(ruleId) && data.effect === "allow";
        // Une décision sans ses faits ne se rejuge pas : la première ligne la compte (R159, troisième tour, c-b), un accord pour
        // la mission à part (e-c).
        if (!Array.isArray(data.facts) || data.facts.length === 0) {
          if (allowance) allowedForMission++;
          else if (event.actor?.kind === "rule") noFacts++;
          continue;
        }
        // Les règles ont jugé le fait entier ; le dossier n'en garde que le début (R159, second tour, N2).
        if (cutFacts(data.facts as Facts[])) {
          cut++;
          continue;
        }
        const decision = decideAll(rules, data.facts as Facts[]);
        judged++;
        // Un accord pour la mission ne tient que sur une action que les règles demandent sans lier (e-c) ; sinon, sa ligne dit
        // pourquoi (f1).
        if (allowance ? decision.effect !== "ask" || bindingCall(rules, data.facts as Facts[], decision)
          : decision.effect !== data.effect || (decision.rule?.id ?? "none") !== ruleId) {
          differ.push({ seq: event.seq, effect: decision.effect, rule: decision.rule?.id ?? "no rule", recorded: String(data.effect), recordedRule: ruleId,
            ...(allowance ? { allowance: true as const } : {}) });
        }
      }
    }
  }

  // Les trous, ce que le runner rapporte, et des tests dont la branche a changé la définition (R159, M5).
  const gaps = kept.filter((e) => e.type === "note" && dataOf(e)?.kind === "gap").map((e) => ({ seq: e.seq, text: String(dataOf(e)?.text) }));
  const definitionChanged = kept.flatMap((event) => {
    const data = dataOf(event);
    if (event.type !== "test.result" || !Array.isArray(data?.definitionChanged) || data.definitionChanged.length === 0) return [];
    return [{ seq: event.seq, paths: data.definitionChanged.map(String) }];
  });
  const definitions = kept.flatMap((event) => {
    const data = dataOf(event);
    if (event.type !== "test.result" || !Array.isArray(data?.definitions) || data.definitions.length === 0) return [];
    return [{ seq: event.seq, paths: data.definitions.map(String) }];
  });
  // Un oui plus ancien, que le runner rapporte : il ne coexiste pas avec une demande des tests dans cette mission, et ne
  // vient pas de cette mission même.
  const started = kept.find((event) => event.type === "mission.started");
  const missionId = started ? dataOf(started)?.mission : undefined;
  const testsAsked = kept.find((event) => event.type === "action.decided" && event.actor?.kind === "server"
    && dataOf(event)?.askedBy === "runner" && dataOf(event)?.tool === PROJECT_TESTS);
  const earlierYes = kept.flatMap((event) => {
    const earlier = dataOf(event)?.allowedEarlier;
    if (event.type !== "test.result" || !isObj(earlier)) return [];
    const sameMission = typeof missionId === "number" && earlier.run === missionId;
    return testsAsked !== undefined || sameMission ? [{ seq: event.seq, asked: testsAsked?.seq ?? null, sameMission }] : [];
  });

  // Le témoin : la tête écrite là où l'exploitant n'est pas seul à écrire. Lu dans la part scellée (c-a, U2).
  const isWitnessNote = (e: ChainedEvent): boolean => e.type === "note" && dataOf(e)?.kind === "witness";
  const witnesses = kept.filter(isWitnessNote).map((witness) => {
    const data = dataOf(witness) as Obj;
    const at = typeof data.seq === "number" ? data.seq : null;
    const written = data.written === true;
    const where = typeof data.comment === "string" ? data.comment : typeof data.pullRequest === "string" ? data.pullRequest : null;
    const end = endUnder(kept, at);
    const pullRequest = end ? pullRequestOf(dataOf(end)?.resultUrl) : null;
    const headless = witnessHeadless(data, kept);
    // Toute note qui porte une tête la confronte à la chaîne, écrite ou non : le serveur écrit la tête d'un événement réel de
    // la fin avec toute note sur une pull request, avant tout essai (MissionWitness). Une note écrite sans tête ne tient pas ;
    // une note non écrite sans tête, celle d'une mission sans pull request, n'a rien à confronter, et celle d'une pull request
    // lève déjà sa propre alerte (R159 de #552, relecture du dixième tour, faible 3).
    const holds = written ? at !== null && kept[at - 1]?.hash === data.root : headless || at === null || kept[at - 1]?.hash === data.root;
    return {
      seq: witness.seq,
      written,
      holds,
      root: typeof data.root === "string" ? data.root : null,
      at,
      where,
      key: typeof data.key === "string" ? data.key : null,
      reason: typeof data.reason === "string" ? data.reason : null,
      retrying: !written && data.retrying === true,
      abandoned: !written && data.abandoned === true,
      pullRequest,
      leads: leadsTo(where, pullRequest),
      ended: at === null || end !== undefined,
      headless,
    };
  });
  // L'ordre des notes du témoin (c-a). Le serveur écrit le premier échec puis l'issue, et rien d'autre qu'une note écrite après
  // une note écrite ; il scelle chacune dans la transaction qui l'écrit (MissionWitness, MissionEvidenceService.appendAfterEnd).
  // Des notes écrites qui se contredisent, une note de reprise ou d'abandon après la note écrite, ou une note après le dernier
  // sceau : le dossier a changé après coup. Sur le fichier entier : une note hors du sceau est justement ce que cet ordre dit.
  // Des notes écrites qui s'accordent sont ce que la course du témoin écrit : la tâche de fin, retardée dans sa file au-delà du
  // passage, retrouve le commentaire qu'il a écrit (R159 de #552, relecture du neuvième tour, B) ; un faussaire n'y gagne rien.
  const notes = events.filter(isWitnessNote).map((e) => ({ seq: e.seq, written: dataOf(e)?.written === true, says: witnessSays(dataOf(e)) }));
  const written = notes.filter((w) => w.written);
  const firstWritten = written[0];
  const sealedTo = seal.seq;
  const witnessOrder: WitnessOrder = written.some((w) => w.says !== firstWritten?.says) ? "twoWritten"
    : firstWritten !== undefined && notes.some((w) => w.seq > firstWritten.seq && !w.written) ? "afterWritten"
      : sealedTo !== null && notes.some((w) => w.seq > sealedTo) ? "afterSeal" : null;

  return {
    header: { covered, differs, missing: missingFields, uncovered },
    texts: { referenced: referenced.size, matches, changed, unnamed, absent },
    rules: { present: rules !== null, digestHolds, judged, cut, noFacts, runner, allowedForMission, differ },
    gaps,
    runnerFacts: header.runnerFacts === "agent-machine",
    definitionChanged,
    definitions,
    earlierYes,
    seal,
    witnesses,
    witnessOrder,
    endMissing: endMissing(kept, file.seal === undefined ? null : { late: seal.late }),
    startMissing: startMissing(kept, file.seal !== undefined),
    required: requiredGaps(kept, file.seal !== undefined),
    web: webCheck(String(file.format), kept, rules,
      digestHolds && !(typeof rules?.floor === "number" && rules.floor > floorVersion()) ? rules : null),
    origin: originCheck(String(file.format), kept),
    covers: coverChecks(kept, digestHolds ? rules : null),
    tree: treeCheck(kept),
  };
}

/**
 * Ce que le dossier dit des textes que la mission a eus de TaskForce (ADR-032, V142). Un début qui ne dit pas d'où vient
 * le nom du projet vient d'un serveur qui ne le disait pas. Une mission partie dans l'état léger porte `titles` dans
 * chaque action de l'agent, ou `untrusted`, plus fort. Ce qu'elle a lu par le serveur MCP, seule la note du serveur le dit.
 * Les événements du moteur comme ceux de l'app : la page de vérification en dit les mêmes mots.
 */
export function originCheck(format: string, kept: readonly (EventLike & { readonly actor?: { readonly kind: string } })[]): OriginCheck {
  const dataOf = (event: EventLike): Obj | null => (isObj(event.data) ? (event.data as Obj) : null);
  const started = kept.find((e) => e.type === "mission.started");
  const request = started ? dataOf(started)?.request : undefined;
  const unsaid = format === FORMAT_2 && isObj(request) && typeof request.projectNameMarked !== "boolean";
  const light: Array<"textFromTitles" | "projectName"> = [];
  if (format === FORMAT_2 && isObj(request) && request.textFromTitles === true) light.push("textFromTitles");
  if (format === FORMAT_2 && isObj(request) && request.projectNameMarked === true) light.push("projectName");
  const titles = started === undefined || light.length === 0 ? [] : kept.filter((e) => {
    const data = dataOf(e);
    return e.seq > started.seq && e.type === "action.decided" && data?.kind === "decision" && Array.isArray(data.facts)
      && data.facts.some((part) => isObj(part) && part.actor === "agent" && part.titles !== "true" && part.untrusted !== "true");
  }).map((e) => e.seq);
  // La note du serveur seule : un runner ou un agent qui en écrirait une sous ce nom ne dit rien de ce que TaskForce a rendu.
  const note = kept.find((e) => e.type === "note" && e.actor?.kind === "server" && dataOf(e)?.kind === "reads");
  const listed = note ? dataOf(note)?.reads : undefined;
  const reads = note && Array.isArray(listed) ? {
    seq: note.seq,
    tools: listed.filter(isObj).map((entry): OutsideRead => ({
      tool: typeof entry.tool === "string" ? entry.tool : "?",
      calls: typeof entry.calls === "number" ? entry.calls : null,
      outside: (Array.isArray(entry.outside) ? entry.outside : []).filter(isObj).map((text) => ({
        key: typeof text.key === "string" ? text.key : null,
        from: typeof text.from === "string" ? text.from : "unknown",
        // Un niveau que ce vérificateur ne connaît pas compte comme un texte lu en entier.
        level: text.level === "titles" ? "titles" as const : "text" as const,
      })),
      more: typeof entry.more === "number" ? entry.more : 0,
    })),
  } : null;
  return { unsaid, light, titles, reads };
}

/**
 * Le temps qu'un accord couvre sa pull request après la décision de la personne (`DeliveryAgreements.WINDOW`), et la marge
 * entre l'heure où le serveur juge et celles que la chaîne écrit, prises un peu après.
 */
export const COVER_WINDOW_MS = 15 * 60_000;
const COVER_MARGIN_MS = 60_000;

/** Les obligations n'ajoutent rien à l'accord ordinaire : la personne qui a délégué décide seule (`RuleApprovers.ordinary`). */
function ordinary(require: { approvers: unknown[]; signatures: number; separate: boolean } | null | undefined): boolean {
  return !require || (require.approvers.length === 0 && require.signatures <= 1 && !require.separate);
}

/**
 * Chaque pull request ouverte sous l'accord de sa poussée (B2), rejugée comme le serveur l'a jugée
 * (`DeliveryAgreements.refused`) : une demande de poussée qui couvre la pull request, qu'une personne a accordée avec
 * « Push and open the pull request » avant l'ouverture, depuis moins de quinze minutes ; un accord qui n'a couvert qu'elle ;
 * la visibilité, privée ou publique, que la personne a vue ; la pull request qu'elle a lue (le titre, le corps et les
 * messages des commits par leur empreinte, les commits, la tête, la base, le dépôt) ; les faits de la poussée ; et, avec un paquet dont l'empreinte tient, des règles qui ne la refusent
 * pas et ne la demandent qu'à la personne qui a délégué.
 */
function coverChecks(kept: readonly ChainedEvent[], rules: RulesBundle | null): CoverCheck[] {
  const dataOf = (event: ChainedEvent): Obj | null => (isObj(event.data) ? (event.data as Obj) : null);
  const asks = new Map<number, ChainedEvent>();
  const decisions = new Map<number, ChainedEvent>();
  for (const event of kept) {
    const data = dataOf(event);
    if (!data || typeof data.approval !== "number") continue;
    if (event.type === "action.decided" && event.actor?.kind === "server" && data.effect === "ask" && !asks.has(data.approval)) {
      asks.set(data.approval, event);
    }
    if (event.type === "human.decision" && event.actor?.kind === "person" && !decisions.has(data.approval)) {
      decisions.set(data.approval, event);
    }
  }
  const fingerprint = (delivery: unknown, files: boolean, uncounted: boolean): string => {
    const d = isObj(delivery) ? delivery : {};
    const sha = (ref: unknown): Json => (isObj(ref) && typeof ref.sha256 === "string" ? ref.sha256 : null);
    // Le nombre de fichiers que la carte a dit, que l'accord couvre, quand les deux côtés le portent : un serveur d'avant ne
    // l'écrivait pas, et une mission à cheval sur sa mise à jour le porte d'un seul côté.
    return canonicalJson({ title: sha(d.title), body: sha(d.body), head: (d.head ?? null) as Json, base: (d.base ?? null) as Json,
      repo: (d.repo ?? null) as Json, commits: (d.commits ?? null) as Json, messages: sha(d.messages),
      ...(files ? { files: d.files as Json } : {}),
      // Des fichiers que le runner n'a pas pu compter, que la carte a dit : l'accord le couvre comme un nombre.
      ...(uncounted ? { files: (typeof d.files === "number" ? d.files : null) as Json, filesUnknown: d.filesUnknown === true } : {}) });
  };
  const counted = (delivery: unknown): boolean => isObj(delivery) && typeof delivery.files === "number";
  const notCounted = (delivery: unknown): boolean => isObj(delivery) && delivery.filesUnknown === true;
  const used = new Set<number>();
  const checks: CoverCheck[] = [];
  for (const event of kept) {
    const data = dataOf(event);
    if (event.type !== "action.decided" || typeof data?.coveredBy !== "number") continue;
    const by = data.coveredBy;
    const ask = asks.get(by);
    const asked = ask ? dataOf(ask) : null;
    const decided = decisions.get(by);
    const decision = decided ? dataOf(decided) : null;
    const shown = asked && isObj(asked.delivery) ? asked.delivery.visibility : undefined;
    const facts = Array.isArray(data.facts) ? data.facts : [];
    const pushed = asked && Array.isArray(asked.facts) && asked.facts.length === 1 && isObj(asked.facts[0]) ? asked.facts[0] : null;
    const why = ((): CoverFault | null => {
      if (event.actor?.kind !== "server" || data.effect !== "allow" || !ask || !asked || asked.action !== "git.push"
        || !Array.isArray(asked.covers) || !asked.covers.includes("pr.open") || !isObj(asked.delivery) || ask.seq > event.seq) return "noAgreement";
      if (!decided || !decision || decision.decision !== "ALLOWED" || decision.choice !== "PUSH_AND_OPEN" || decided.seq > event.seq) {
        return "notChosen";
      }
      if (Date.parse(event.at) - Date.parse(decided.at) > COVER_WINDOW_MS + COVER_MARGIN_MS) return "late";
      if (used.has(by)) return "twice";
      used.add(by);
      const now = isObj(data.delivery) ? data.delivery.visibility : undefined;
      if ((shown !== "private" && shown !== "public") || now !== shown || facts.length !== 1 || !isObj(facts[0])
        || facts[0].repoVisibility !== shown) return "visibility";
      const files = counted(asked.delivery) && counted(data.delivery);
      const uncounted = notCounted(asked.delivery) || notCounted(data.delivery);
      if (fingerprint(asked.delivery, files, uncounted) !== fingerprint(data.delivery, files, uncounted)) return "otherPullRequest";
      if (!pushed || canonicalJson({ ...pushed, action: "pr.open" } as Json) !== canonicalJson(facts[0] as Json)) return "otherFacts";
      if (rules && textFacts(facts)) {
        const judged = decideAll(rules, facts as Facts[]);
        if (judged.effect === "deny" || (judged.effect === "ask" && !ordinary(judged.require))) return "rules";
      }
      return null;
    })();
    checks.push({ seq: event.seq, agreement: ask?.seq ?? null, decision: decided?.seq ?? null,
      visibility: typeof shown === "string" ? shown : null, why });
  }
  return checks;
}

/** Le sceau du fichier, ouvert et comparé à sa chaîne, à son en-tête et aux clés que l'on croit. */
async function sealCheck(file: Obj, events: readonly ChainedEvent[], mission: Obj, options: CheckOptions): Promise<SealCheck> {
  const empty = { seq: null, sealedAt: null, keyId: null, custody: null, kept: null, after: 0, late: false } as const;
  if (file.seal === undefined) {
    return { ...empty, state: "none", reason: null, kind: options.key !== undefined ? "noSeal" : null };
  }
  const seal = await openSeal(file.seal);
  const statement = seal.statement ?? {};
  const predicate = isObj(statement.predicate) ? statement.predicate : {};
  const seq = typeof predicate.seq === "number" ? predicate.seq : -1;
  const sealed = events[seq - 1];
  const subject = Array.isArray(statement.subject) && isObj(statement.subject[0]) ? statement.subject[0] : {};
  const subjectDigest = isObj(subject.digest) ? subject.digest.sha256 : undefined;
  const key = isObj(predicate.key) ? predicate.key : {};
  const described = {
    seq: seq !== -1 ? seq : null,
    sealedAt: typeof predicate.sealedAt === "string" ? predicate.sealedAt : null,
    keyId: seal.keyId,
    custody: key.custody === "separate-machine" ? "separate-machine" as const : key.custody === "same-machine" ? "same-machine" as const : null,
    kept: typeof key.kept === "boolean" ? key.kept : null,
    after: seq > 0 && seq < events.length ? events.length - seq : 0,
    // Un sceau tardif (R159, second tour, N5) : posé sur un dossier fini avant que TaskForce ne scelle.
    late: predicate.late === true,
  };
  const broken = (kind: SealCheck["kind"], reason: string): SealCheck => ({ ...described, state: "broken", kind, reason });
  if (!seal.valid && !(await ed25519Supported())) return { ...described, state: "unchecked", kind: "unsupported", reason: null };
  if (!seal.valid) return broken("signature", seal.reason ?? "unknown reason");
  if (typeof predicate.root !== "string" || subjectDigest !== predicate.root.replace(/^sha256:/, "")
    || subject.name !== `taskforce-mission-${String(mission.id ?? (isObj(predicate.mission) ? predicate.mission.id : ""))}`) {
    return broken("subject", `${String(subject.name)}, ${shortHash(subjectDigest)} ; ${shortHash(predicate.root)}`);
  }
  if (!sealed || sealed.hash !== predicate.root) return broken("head", shortHash(predicate.root));
  // Le format que le sceau a signé est celui du fichier (ADR-032).
  if (predicate.format !== file.format) return broken("format", String(predicate.format));
  const prefix = headerOf(events.slice(0, seq));
  const expected: Obj = { ...mission };
  for (const field of prefix.covered) expected[field] = prefix.header[field];
  if (!sameJson(predicate.mission, expected)) return broken("header", "the header was changed after it was sealed");
  if (options.key !== undefined) {
    const trusted = await trustedKeyId(options.key);
    if (trusted === null) return { ...described, state: "broken", kind: "unreadableKey", reason: null };
    if (trusted !== seal.keyId) return { ...described, state: "broken", kind: "key", reason: trusted };
    return { ...described, state: "trusted", kind: null, reason: null };
  }
  const known = await Promise.all((options.keys ?? []).map((k) => trustedKeyId(k)));
  if (seal.keyId !== null && known.includes(seal.keyId)) return { ...described, state: "trusted", kind: null, reason: null };
  return { ...described, state: "self", kind: null, reason: null };
}

/**
 * Lit un dossier, ligne à ligne, depuis {@link checkDossier}. Une ligne `fail` fait échouer la vérification : la chaîne,
 * l'en-tête, un texte, le paquet, une décision rejugée, le sceau ou le témoin ne tiennent pas. Une ligne `warn` dit ce
 * que le dossier ne prouve pas (un trou, pas de sceau, un sceau que n'importe qui peut faire, une clé sur la machine de
 * l'agent) sans faire échouer. Avec `key`, la clé que l'exploitant publie : un dossier sans sceau, ou scellé par une autre
 * clé, échoue. `now` : quand la lecture se fait, pour dire passée une reprise du témoin dont les sept jours le sont.
 */
export async function readDossier(file: Obj, options: { key?: string; now?: () => Date } = {}): Promise<Reading> {
  const check = await checkDossier(file, options);
  const events = file.events as ChainedEvent[];
  const mission = isObj(file.mission) ? file.mission : {};
  const lines: Line[] = [];

  // L'en-tête.
  const { header } = headerOf(events);
  const failedHeader = check.header.differs.length > 0 || check.header.missing.length > 0;
  for (const field of check.header.covered) {
    if (check.header.missing.includes(field)) {
      lines.push({ level: "fail", text: `The header has no ${field}, which the chain gives: the header was changed after it was written.` });
    } else if (check.header.differs.includes(field)) {
      lines.push({ level: "fail", text: `The header says ${field} ${JSON.stringify(mission[field])}, the chain says ${JSON.stringify(header[field])}: the header was changed after it was written.` });
    }
  }
  if (check.header.covered.length > 0 && check.header.uncovered.length > 0) {
    lines.push({ level: "warn", text: `The chain does not cover ${check.header.uncovered.join(", ")} of the header (a mission written before TaskForce 1.18).` });
  } else if (check.header.covered.length > 0 && !failedHeader) {
    lines.push({ level: "ok", text: "The header comes from the chain." });
  }

  // Les textes.
  for (const hash of [...check.texts.unnamed, ...check.texts.changed].sort((a, b) => textOrder(file, a) - textOrder(file, b))) {
    lines.push(check.texts.unnamed.includes(hash)
      ? { level: "fail", text: `A text kept beside the chain is not named by the chain (${shortHash(hash)}): it was added after the record was written.` }
      : { level: "fail", text: `A text kept beside the chain does not match its digest ${shortHash(hash)}: it was changed.` });
  }
  const referenced = check.texts.referenced;
  const missing = check.texts.absent.length;
  if (referenced > 0 && check.texts.unnamed.length === 0 && check.texts.changed.length === 0) {
    lines.push({ level: missing > 0 ? "info" : "ok", text: missing > 0
      ? `${referenced - missing} of ${referenced} texts kept beside the chain match their digest; ${missing} were erased or not exported (the chain keeps their digest).`
      : `The ${referenced} texts kept beside the chain match their digests.` });
  }

  // Le paquet de règles.
  if (!check.rules.present) {
    lines.push({ level: "warn", text: "The rules bundle is not in this file: a third party cannot judge the decisions again." });
  } else if (!check.rules.digestHolds) {
    lines.push({ level: "fail", text: "The rules bundle in this file is not the one the mission received (its digest does not match)." });
  } else {
    for (const d of check.rules.differ) {
      // Un accord pour la mission qui ne tient pas : sa ligne dit pourquoi, les deux effets pouvant être les mêmes (f1).
      lines.push({ level: "fail", text: d.notText
        ? `Event ${d.seq}: a fact of this decision is not a text, as a runner writes them: it cannot be judged again, and the record contradicts itself.`
        : d.withheld
        ? `Event ${d.seq}: a fact is withheld as carrying a secret, and the record says ${d.recorded} (${d.recordedRule}): only a refusal, on facts that say they carry a secret, withholds one.`
        : d.allowance
          ? `Event ${d.seq}: the record says it was ${d.recordedRule}, and the rules give ${d.effect} (${d.rule}): ${ALLOWANCE_COVERS}`
          : `Event ${d.seq}: the rules give ${d.effect} (${d.rule}), the record says ${d.recorded} (${d.recordedRule}).` });
    }
    if (check.rules.differ.length === 0) {
      lines.push({ level: "ok", text: check.rules.judged > 0
        ? `The rules bundle matches its digest, and judging the ${check.rules.judged} recorded actions again gives the same decisions.`
        : "The rules bundle matches its digest." });
    }
    if (check.rules.cut > 0) {
      lines.push({ level: "info", text: `${check.rules.cut === 1 ? "1 recorded action was" : `${check.rules.cut} recorded actions were`} judged on facts longer than the record keeps (cut at ${MAX_FACT} characters): ${check.rules.cut === 1 ? "it is" : "they are"} not judged again.` });
    }
  }

  // La lecture du web (ADR-032).
  lines.push(...webLines(check.web));
  lines.push(...originLines(check.origin));
  lines.push(...coverLines(check.covers));
  lines.push(...treeLines(check.tree));

  // Les trous, et ce que le runner rapporte.
  for (const gap of check.gaps) lines.push({ level: "warn", text: `Event ${gap.seq}: ${gap.text}` });
  if (check.runnerFacts) lines.push({ level: "warn", text: RUNNER_FACTS });
  for (const d of check.definitionChanged) {
    if (d.paths.includes(CHANGES_UNREAD)) {
      lines.push({ level: "warn", text: `Event ${d.seq}: the runner could not read which files the branch changes, so it cannot say whether what defines how the tests run changed: the tests' result only says that the branch's version of the tests passes.` });
    }
    const changed = d.paths.filter((path) => path !== CHANGES_UNREAD);
    if (changed.length === 0) continue;
    const what = changed.map((path) => (path === TEST_SETTING ? "the project's test command in TaskForce" : path)).join(", ");
    lines.push({ level: "warn", text: `Event ${d.seq}: what defines how its tests run changed during the mission (${what}): the tests' result only says that the agent's version of the tests passes.` });
  }
  for (const e of check.earlierYes) {
    const why = e.asked !== null ? `this mission also asked a person to run them (event ${e.asked})` : "that yes would come from this mission";
    lines.push({ level: "warn", text: `Event ${e.seq}: the runner says the tests ran under a yes given earlier, but ${why}: the two don't agree.` });
  }
  // Une liste de ce que TaskForce cherche, pas la preuve que les tests sont les mêmes (R159, second tour, L-b).
  for (const d of check.definitions) {
    if (check.definitionChanged.some((c) => c.seq === d.seq)) continue;
    lines.push({ level: "info", text: `Event ${d.seq}: none of these files, which define how the tests run, changed: ${d.paths.join(", ")}. It is the list TaskForce looks for, not a proof that the tests are the same.` });
  }

  // La pull request que nomme la fin de la mission sous la tête du témoin : le seul chemin vers l'ancre, où la ligne du sceau,
  // la consigne et les lignes du témoin renvoient (R159 de #552, sixième tour). Dans la part scellée (huitième tour, U2).
  const kept = sealedPart(events, check.seal.seq);
  const end = endUnder(kept, witnessHead(kept));
  const pr = end && isObj(end.data) ? pullRequestOf((end.data as Obj).resultUrl) : null;
  // La clé à passer à --key, celle de la ligne 3 de la consigne : celle que montre le commentaire de TaskForce quand le dossier
  // en nomme un qui tient, mène à cette pull request et porte une clé ; sinon, celle que l'exploitant publie.
  const lastNote = check.witnesses.at(-1);
  // Sept jours après la fin sous la tête : jusque-là, TaskForce reprend un témoin que GitHub a empêché, et son commentaire peut
  // encore venir, qui montrera la tête que nomme la note de reprise (B1).
  const until = end ? sevenDaysAfter(end.at) : null;
  const now = (options.now ?? (() => new Date()))().getTime();
  const retryHead = lastNote !== undefined && lastNote.retrying && (until === null || Date.parse(until) >= now) && lastNote.at !== null
    ? (events[lastNote.at - 1]?.hash ?? null) : null;
  // Une note écrite sans clé ne fait pas oublier la clé que montre le commentaire (B2).
  const keyInComment = pr !== null && lastNote !== undefined
    && ((lastNote.written && lastNote.holds && lastNote.leads) || retryHead !== null);
  // Les échecs que donne la seule clé passée à --key : le dossier n'en est pas changé, et la consigne le dit à sa ligne 3.
  const keyFails = new Set<Line>();
  const keyFail = (line: Line): Line => {
    keyFails.add(line);
    return line;
  };

  // Le sceau.
  const s = check.seal;
  if (file.seal === undefined && check.witnesses.some((w) => w.written && w.holds)) {
    // Une note écrite qui tient dit la tête scellée : le dossier dit lui-même qu'un sceau a existé, et il a été ôté. La ligne
    // de l'alerte de la page (R159 de #552, quatrième tour, y-b ; septième tour, les restes du sixième).
    lines.push({ level: "fail", text: SEAL_REMOVED });
  } else if (file.seal === undefined) {
    lines.push(options.key !== undefined
      ? keyFail({ level: "fail", text: "Not sealed: you gave --key, and this record carries no seal, so nothing shows that this key saw its chain." })
      : { level: "warn", text: "Not sealed: the mission had not ended when this file was exported, or it ended before TaskForce signed its evidence." });
  } else if (s.kind === "unsupported") {
    lines.push({ level: "warn", text: "The seal was not checked: this platform cannot check an Ed25519 signature. Check the file with a recent Node or browser." });
  } else if (s.state === "broken" && s.kind === "signature") {
    lines.push({ level: "fail", text: `The seal does not hold: ${s.reason ?? "unknown reason"}.` });
  } else if (s.state === "broken" && s.kind === "subject") {
    const statement = (await openSeal(file.seal)).statement ?? {};
    const predicate = isObj(statement.predicate) ? statement.predicate : {};
    const subject = Array.isArray(statement.subject) && isObj(statement.subject[0]) ? statement.subject[0] : {};
    const subjectDigest = isObj(subject.digest) ? subject.digest.sha256 : undefined;
    lines.push({ level: "fail", text: `The seal's subject (${String(subject.name)}, ${shortHash(subjectDigest)}) is not the root it names (${shortHash(predicate.root)}): an in-toto tool and this check would not agree.` });
  } else if (s.state === "broken" && s.kind === "head") {
    lines.push({ level: "fail", text: `The seal names event ${s.seq ?? -1} with ${s.reason ?? "?"}, which is not in this chain.` });
  } else if (s.state === "broken" && s.kind === "header") {
    lines.push({ level: "fail", text: "The seal does not hold the header of this file: the header was changed after it was sealed." });
  } else if (s.state === "broken" && s.kind === "format") {
    lines.push({ level: "fail", text: `The seal names the format ${String(s.reason)}, and this file says ${String(file.format)}: the file was changed after it was sealed.` });
  } else {
    const at = `${s.late ? "Sealed late" : "Sealed"} at event ${s.seq ?? -1} on ${String(s.sealedAt ?? undefined)}`;
    if (s.late) {
      // Ne dire que ce que la chaîne montre : une mission supprimée en cours de route n'a pas de fin (R159, troisième
      // tour, c-f).
      const ended = kept.some((e) => e.type === "mission.ended");
      lines.push({ level: "warn", text: `This record was sealed late, on ${String(s.sealedAt)}${ended ? ", after its mission had ended" : ""}: the seal proves the chain as it was on that date, not what happened before.` });
    }
    if (s.kind === "unreadableKey") {
      lines.push(keyFail({ level: "fail", text: "The key given with --key cannot be read (a key id sha256:..., or an Ed25519 public key)." }));
    } else if (s.kind === "key") {
      lines.push(keyFail({ level: "fail", text: `The seal was signed by ${String(s.keyId)}, not by the key you trust (${String(s.reason)}).` }));
    } else if (s.state === "trusted") {
      lines.push({ level: "ok", text: `${at} by the key you trust (${String(s.keyId)}): the signature holds.` });
    } else {
      // La clé à passer, comme la consigne la nomme : celle que montre le commentaire de TaskForce, daté par GitHub, quand le
      // dossier en nomme un ; sinon celle que l'exploitant publie.
      const against = keyInComment ? `the key that TaskForce's comment in the pull request ${String(pr)} shows`
        : "the key the operator publishes: npm run verify -- <file> --key <the key the operator publishes>";
      lines.push({ level: "warn", text: `${at} by the key the file carries (${String(s.keyId)}): the signature holds, but anyone can make such a seal. Check it against ${against}.` });
    }
    const custody = CUSTODY[String(s.custody)] ?? CUSTODY["same-machine"];
    lines.push({ level: s.custody === "separate-machine" ? "info" : "warn", text: `Key custody: ${custody}.` });
    if (s.kept === false) lines.push({ level: "warn", text: "The key was drawn when the server started and is not kept: the operator cannot publish it." });
  }
  // Les événements d'après le dernier sceau : la réserve seule les nomme, et rien de ce que dit la vérification n'en vient (les
  // mots de la page, huitième tour, U2).
  if (kept.length < events.length) {
    lines.push({ level: "warn", text: `Events ${kept.length + 1} to ${events.length} came after the last seal: no signature covers them, and this check does not use them.` });
  }

  // Le témoin. Un premier échec, que TaskForce reprend pendant sept jours, puis l'issue (R159 de #551, troisième tour, c-d) ;
  // des notes écrites qui s'accordent, que la course du témoin écrit (R159 de #552, relecture du neuvième tour, B). Tout ce
  // qu'elles disent, et leur absence, vient d'après la tête qu'elles ancrent, que seul le sceau couvre : ce que dit le dossier,
  // jamais un fait de GitHub, jamais `ok` sur leur seule foi. Le seul chemin vers l'ancre est la pull request que nomme la fin de
  // la mission sous cette tête : la règle et les mots de la page (R159 de #552, sixième tour). Le commentaire de la mission montre
  // l'une des têtes que nomment ses notes, reprises comprises : la consigne les donne toutes (relecture du neuvième tour, C).
  const heads = witnessHeads(kept);
  for (const [i, w] of check.witnesses.entries()) {
    if (w.headless) {
      // Une note sur une pull request sans sa tête : ni fenêtre de reprise, ni consigne qui ne conclut pas (B1-bis).
      lines.push({ level: "fail", text: WITNESS_HEADLESS });
    } else if (!w.holds) {
      // Toute note qui porte une tête, écrite ou non, la confronte à la chaîne (relecture du dixième tour, faible 3).
      lines.push({ level: "fail", text: `Its witness note names event ${w.at ?? -1} with ${shortHash(w.root)}, which is not in this record: the record was changed after it was written.` });
    } else if (!w.ended) {
      // Sa tête est d'avant la fin de la mission : la vraie cause, pas un lien ailleurs (huitième tour, G3). Les mots de la page.
      lines.push({ level: "fail", text: `This record's witness note names event ${w.at ?? -1}, where the mission had not ended: TaskForce writes its witness once the mission has ended, so the record was changed after it was written.` });
    } else if (!w.written) {
      // De sa raison, la cause seule, dans les mots de la page (septième tour, les restes du sixième) ; « no reason given »
      // quand il n'en reste rien, jamais « {pr}: . » (G8). Ce que dit le dossier, sans conclure : sans note écrite, rien
      // dans la pull request ne l'ancre (relecture du dixième tour, le bloquant).
      const found = witnessCause(w.reason);
      const cause = found.kind === "said" ? found.text : CAUSES[found.kind];
      if (w.retrying && i < check.witnesses.length - 1) {
        lines.push({ level: "info", text: `This record says TaskForce could not write its witness at first: ${cause}; it tried again.` });
      } else if (pr === null) {
        lines.push({ level: "warn", text: `This record says TaskForce wrote no witness: ${cause}. Nothing outside this TaskForce anchors it.` });
      } else if (w.retrying && (until === null || Date.parse(until) >= now)) {
        lines.push({ level: "warn", text: `This record says TaskForce has not written its comment in the pull request ${pr} yet: ${cause}. It tries again until ${until ?? "seven days after the mission ended"}.` });
      } else if (w.retrying) {
        lines.push({ level: "warn", text: `This record says TaskForce could not write its comment in the pull request ${pr}: ${cause}. It was to try again until ${until}, and the record has no later note.` });
      } else if (w.abandoned) {
        lines.push({ level: "warn", text: `This record says TaskForce could not write its comment in the pull request ${pr}, and stopped trying on ${String(events[w.seq - 1]?.at)}.` });
      } else {
        lines.push({ level: "warn", text: `This record says TaskForce did not write its comment in the pull request ${pr}: ${cause}.` });
      }
    } else if (!w.leads) {
      // Son lien mène hors de la pull request de la mission : la sortie ne le donne pas (cinquième tour, Z1).
      lines.push({ level: "fail", text: "The witness's link does not lead to this mission's pull request: the record was changed after it was written." });
    } else {
      // Jamais l'adresse du commentaire que donne la note : elle peut viser n'importe quel commentaire de la pull request, un
      // sosie qu'y poste n'importe quel compte (R159 de #552, relecture du sixième tour, A1). La pull request seule.
      lines.push({ level: "info", text: `This record says TaskForce wrote its comment in the pull request ${String(w.pullRequest)}: the head ${String(w.root)} (event ${w.at ?? -1})${w.key !== null ? `, sealed by the key ${w.key}` : ""}.` });
    }
  }
  if (check.witnessOrder !== null) lines.push({ level: "fail", text: WITNESS_ORDER[check.witnessOrder] });
  // Une décision sur le résultat sans la fin de la mission : la fin ôtée fait échouer ; un dossier ouvert à la décision, pour
  // une mission sans dossier, se dit tel quel (c-d). Les mots de la page.
  if (check.endMissing === "removed") lines.push({ level: "fail", text: END_REMOVED });
  else if (check.endMissing === "sealedWithoutEnd") lines.push({ level: "fail", text: SEALED_WITHOUT_END });
  else if (check.endMissing === "openedAtDecision") lines.push({ level: "info", text: OPENED_AT_DECISION });
  // Le début qu'écrit le serveur en premier, ôté d'un dossier scellé qui n'est pas ouvert à la décision (neuvième tour).
  if (check.startMissing) lines.push({ level: "fail", text: START_MISSING });
  // Ce que le serveur écrit toujours dans le début et la fin, et qui manque (l'audit du neuvième tour). Les mots de la page.
  if (check.required.length > 0) {
    const what = check.required.map((gap) => REQUIRED_PARTS[gap.field].replace("{seq}", String(gap.seq))).join(", ");
    lines.push({ level: "fail", text: `This record lacks what TaskForce always writes: ${what}. The record was changed after it was written.` });
  }
  if (check.witnesses.length === 0) {
    lines.push(pr !== null ? { level: "warn", text: "This record has no witness note." }
      : { level: "info", text: "This record names no pull request: nothing outside this TaskForce anchors it." });
  }

  // La consigne de la page, à la fin de la sortie, quand le dossier nomme une pull request et ne se sait pas changé (R159 de
  // #552, sixième tour) : la pull request que nomme la fin sous la tête, que le lecteur confirme ; le commentaire de
  // TaskForce et ce qu'il doit y montrer ; la commande, avec la clé que ce commentaire montre ; ce que dit une différence.
  // Sous un dossier changé, rien : les lignes `fail` le disent. Une clé passée qui ne tient pas ne change pas le dossier.
  const changed = lines.some((line) => line.level === "fail" && !keyFails.has(line));
  const last = check.witnesses.at(-1);
  const witnessed = last !== undefined && last.written && last.holds && last.leads ? last : null;
  const yet = witnessed === null && last?.retrying === true && (until === null || Date.parse(until) >= now) && retryHead !== null;
  // Sans note écrite, hors de la fenêtre d'une reprise, aucun contrôle n'est honnête : le commentaire de TaskForce ne nomme pas
  // sa mission, et c'est voulu ; sa présence accuserait à tort la mission d'une reprise sur la même pull request, une empreinte
  // que le dossier se donne rassurerait à tort qui tient la clé et ôte la note. La vérification ne conclut pas, et le dit
  // (R159 de #552, relecture du dixième tour, le bloquant ; la décision du coordinateur). Un avertissement, pas un échec.
  if (pr !== null && !changed && witnessed === null && !yet) lines.push({ level: "warn", text: UNANCHORED });
  if (pr !== null && !changed) {
    const keyed = witnessed?.key !== null && witnessed?.key !== undefined;
    const holds = s.state === "trusted";
    const step = (n: number, text: string): Line => ({ level: "info", text: `${n}. ${text}` });
    lines.push({ level: "info", text: "To check this record against GitHub:" });
    lines.push(step(1, `Open the pull request where this change landed. This record says it is ${pr}: check that it is the one you know.`));
    // Le commentaire de TaskForce se reconnaît à ce que seul GitHub montre, et que le dossier ne peut pas dire : son auteur, le
    // compte GitHub que l'équipe a connecté (celui du jeton de l'espace), et l'absence de la marque « edited ». Une pull
    // request peut en porter plusieurs (une reprise y pousse, chaque dossier écrit le sien) : le lecteur cherche, parmi ceux de
    // ce compte, celui qui montre cette empreinte ; jamais « le premier » (A1).
    if (witnessed) {
      // Une note sans clé demande quand même la clé que montre le commentaire (B2). Seuls des dossiers de `dev`, écrits du 22 au
      // 24/11/2026, entre le témoin et sa clé, portent une telle note ; si leur commentaire n'en montre pas, c'est celle que
      // l'exploitant publie. Chaque tête que nomment les notes, reprises comprises : le commentaire montre l'une d'elles (C).
      const these = heads.length > 1 ? "one of these digests" : "this digest";
      lines.push(step(2, `Find TaskForce's comment there: ${FROM_ACCOUNT}, and it shows the digest ${headsWords(heads)} and a key`
        + `${keyed ? `, which this record says is ${String(witnessed.key)}` : ""}. Any other comment does not count, even if it looks the same.`));
      lines.push(step(3, options.key === undefined ? "Run this check again with --key <the key that comment shows>."
        : !holds ? "The seal does not hold for the key you passed."
          : "The seal holds for the key you passed: it anchors this record only if that comment shows it."));
      lines.push(step(4, keyed ? `If no comment from that account shows ${these}, or it shows another key, this record was changed after it was written.`
        : `If no comment from that account shows ${these}, this record was changed after it was written.`));
    } else if (yet) {
      // Pendant les sept jours d'une reprise, le commentaire peut encore venir : s'il est là, avec les critères de la ligne 2, il
      // doit montrer l'empreinte que la chaîne donne à l'événement que nomme une note de reprise, et la commande prend la clé
      // qu'il montre (R159 de #552, relecture du sixième tour, B1 ; du neuvième, C).
      lines.push(step(2, `Look for TaskForce's comment there: this record says TaskForce has not written it yet. If it is there, ${FROM_ACCOUNT}, `
        + `and it shows the digest ${headsWords(heads)} and a key.`));
      lines.push(step(3, options.key === undefined ? "Run this check again with --key <the key that comment shows>."
        : holds ? "The seal holds for the key you passed: it anchors this record only if that comment shows it." : "The seal does not hold for the key you passed."));
      lines.push(step(4, `If it shows ${heads.length > 1 ? "none of these digests" : "another digest"}, or the command fails with that key, this record `
        + "was changed after it was written."));
    } else {
      // Aucun témoin écrit : le dossier ne nomme aucun commentaire, et rien dans la pull request ne l'ancre. Ni ligne 4, ni ce
      // que vaut le contrôle : il n'y en a pas (relecture du dixième tour, le bloquant). Une reprise sans tête fait échouer
      // (B1-bis) : jamais ici.
      lines.push(step(2, NAMES_NO_COMMENT));
      lines.push(step(3, options.key === undefined ? "To check the seal, run this check again with --key and the key the operator publishes."
        : holds ? "The seal holds for the key you passed." : "The seal does not hold for the key you passed."));
    }
    // Ce que la preuve vaut : qui tient la connexion GitHub de l'espace peut poster sous ce compte (une limite connue). Sans
    // note écrite ni reprise dans sa fenêtre, il n'y a pas de contrôle, et rien à en dire.
    if (witnessed || yet) lines.push({ level: "info", text: "This check holds against anyone who cannot post from that GitHub account." });
  }
  const state = s.kind === "noSeal" || s.kind === "unreadableKey" || s.kind === "key" ? sealStateOf(s) : s.state;
  return { lines, seal: state, lateOn: s.late && (state === "trusted" || state === "self") ? s.sealedAt : null,
    notJudged: { cut: check.rules.cut, noFacts: check.rules.noFacts, runner: check.rules.runner, allowedForMission: check.rules.allowedForMission },
    pullRequest: pr, newerFloor: check.web.newerFloor !== null, keyInComment };
}

/** Ce que dit une note de témoin de trop, les mots de la page (c-a). */
/** Ce que la provenance d'une page veut dire, pour une ligne. */
const SOURCE_WORDS: Record<string, string> = {
  provided: "given by a person",
  found: "found by the agent",
  none: "neither, as TaskForce gave the mission no sources",
};

/** Des numéros d'événements, dix au plus, pour une ligne. */
function seqs(list: readonly number[]): string {
  const shown = list.slice(0, 10).join(", ");
  return list.length > 10 ? `${shown} and ${list.length - 10} more` : shown;
}

/**
 * Ce qu'une reprise a en main du dehors dès son début, en mots (B3) : la conversation qu'elle reprend, ce que sa chaîne a lu
 * du web ; une raison d'un serveur plus récent, telle quelle, même un nom que tout objet porte (« constructor »).
 */
function outsideWords(outside: readonly string[]): string {
  const words: Record<string, string> = { session: "the conversation it resumes", web: "what its chain read on the web",
    taskforce: "what its chain read in full through TaskForce", command: "what a command of its chain brought from outside its copy" };
  return outside.map((reason) => Object.hasOwn(words, reason) ? words[reason] : reason).join(" and ");
}

/** Ce que la vérification dit de la lecture du web (ADR-032) : rien quand le dossier n'en dit rien. */
/** D'où vient un texte du dehors, tel que le serveur MCP de TaskForce le nomme ; une origine inconnue se dit telle quelle. */
export const FROM_WORDS: Readonly<Record<string, string>> = {
  imported: "imported",
  writtenByAgent: "written by an agent",
  commentByAgent: "commented by an agent",
  checklistByAgent: "a checklist line by an agent",
  noteFromOutside: "a note from outside",
  projectByAgent: "a project written by an agent",
  missionByAgent: "what a mission's agent wrote",
  cortexAnswer: "an answer of Cortex",
  unknown: "of an unknown origin",
};

/** Au-delà, les textes d'un niveau se comptent. */
const TEXTS_SHOWN = 10;

/** Des textes du dehors, par leur clé et leur origine, les premiers seulement. */
export function outsideTexts(texts: readonly OutsideText[], more: number): string {
  const named = texts.slice(0, TEXTS_SHOWN).map((t) => {
    const from = Object.hasOwn(FROM_WORDS, t.from) ? FROM_WORDS[t.from] : t.from;
    return t.key === null ? from : `${t.key} (${from})`;
  });
  const rest = texts.length - named.length + more;
  return rest > 0 ? `${named.join(", ")} and ${rest} more` : named.join(", ");
}

/** Le serveur qui a écrit ce début ne disait pas d'où viennent les textes qu'il donne. */
export const ORIGIN_UNSAID = "This server did not say where the texts came from.";

function originLines(origin: OriginCheck): Line[] {
  const lines: Line[] = [];
  if (origin.unsaid) lines.push({ level: "info", text: ORIGIN_UNSAID });
  if (origin.titles.length > 0) {
    const one = origin.titles.length === 1;
    const why = origin.light.includes("textFromTitles") ? "the task's text was drafted from titles from outside" : "the name of its project comes from outside";
    lines.push({ level: "fail", text: `${one ? "Event" : "Events"} ${seqs(origin.titles)}: ${why}, and ${one ? "this action does" : "these actions do"} not carry it, so the floor could not ask before a page no person gave.` });
  }
  for (const read of origin.reads?.tools ?? []) {
    const whole = read.outside.filter((t) => t.level === "text");
    const titles = read.outside.filter((t) => t.level === "titles");
    if (whole.length === 0 && titles.length === 0) continue;
    const said = [whole.length > 0 ? `read whole: ${outsideTexts(whole, titles.length === 0 ? read.more : 0)}` : null,
      titles.length > 0 ? `seen by its title or name only: ${outsideTexts(titles, read.more)}` : null].filter(Boolean).join("; ");
    lines.push({ level: "info", text: `Through TaskForce (${read.tool}), the mission had texts from outside, ${said}.` });
  }
  return lines;
}

/** Ce qui ne tient pas dans une pull request ouverte sous l'accord de sa poussée, en mots. */
const COVER_WORDS: Readonly<Record<CoverFault, string>> = {
  noAgreement: "no push request of this record covered it",
  notChosen: "no person approved that push with \"Push and open the pull request\" before it opened",
  twice: "that approval had already covered a pull request",
  late: "the person's approval of that push was more than 15 minutes old when it opened",
  visibility: "the visibility of the repository is not the one the person saw",
  otherPullRequest: "it is not the pull request the person read",
  otherFacts: "it is not judged on the facts of the push",
  rules: "the rules of this record refuse it, or ask more than the person who delegated",
};

function coverLines(covers: readonly CoverCheck[]): Line[] {
  return covers.map((cover) => cover.why === null
    ? { level: "ok" as const, text: `Event ${cover.seq}: the pull request opened under the approval of its push (event ${cover.decision ?? -1}), as the person read it, at the visibility they saw (${cover.visibility ?? "unknown"}).` }
    : { level: "fail" as const, text: `Event ${cover.seq}: the pull request opened without a card, and ${COVER_WORDS[cover.why]}.` });
}

function webLines(web: WebCheck): Line[] {
  const lines: Line[] = [];
  if (web.formatMismatch) {
    lines.push({ level: "fail", text: `This file says it is a record of the format ${web.formatMismatch.format}, and its rules were issued for floor ${web.formatMismatch.floor}: the two do not go together, so the file was changed after it was written.` });
  }
  if (web.newerFloor !== null) {
    // Une limite de ce vérificateur, pas une faute du dossier : le verdict n'est ni un échec, ni « tout tient » (verify.ts).
    lines.push({ level: "warn", text: `Its rules were issued for a newer floor of TaskForce (${web.newerFloor}): its decisions cannot be judged again here. Use a newer verifier.` });
  }
  for (const d of web.differ) {
    lines.push({ level: "fail", text: d.fact === "host"
      ? `Event ${d.seq}: the record says the page is on ${d.recorded}, and its address gives ${d.expected}.`
      : `Event ${d.seq}: the record says the page was ${SOURCE_WORDS[d.recorded] ?? d.recorded}, and the mission's sources make it ${SOURCE_WORDS[d.expected] ?? d.expected}.` });
  }
  if (web.untrusted.length > 0) {
    const one = web.untrusted.length === 1;
    lines.push({ level: "fail", text: web.importedFrom !== null
      ? `${one ? "Event" : "Events"} ${seqs(web.untrusted)}: the task was imported from ${web.importedFrom}, written there by anyone, and ${one ? "this action does" : "these actions do"} not carry it as content from outside, so the floor could not ask about ${one ? "it" : "them"}.`
      : web.writtenByAgent
        ? `${one ? "Event" : "Events"} ${seqs(web.untrusted)}: an agent wrote the task through TaskForce, and ${one ? "this action does" : "these actions do"} not carry it as content from outside, so the floor could not ask about ${one ? "it" : "them"}.`
      : web.commentByAgent
        ? `${one ? "Event" : "Events"} ${seqs(web.untrusted)}: an agent wrote a comment on the task through TaskForce, which the mission reads with it, and ${one ? "this action does" : "these actions do"} not carry it as content from outside, so the floor could not ask about ${one ? "it" : "them"}.`
      : web.followUp !== null
        ? `${one ? "Event" : "Events"} ${seqs(web.untrusted)}: the mission continues ${web.followUp.of === null ? "an earlier one" : `mission ${web.followUp.of}`} with ${outsideWords(web.followUp.outside)} in hand from its start, and ${one ? "this action does" : "these actions do"} not carry it as content from outside, so the floor could not ask about ${one ? "it" : "them"}.`
      : web.firstCommand !== null && (web.firstRead === null || web.firstCommand < web.firstRead)
        ? `${one ? "Event" : "Events"} ${seqs(web.untrusted)}: after the agent got the output of a command that left its copy (event ${web.firstCommand}), ${one ? "this action does" : "these actions do"} not carry it as content from outside, so the floor could not ask about ${one ? "it" : "them"}.`
        : `${one ? "Event" : "Events"} ${seqs(web.untrusted)}: after the agent read the web (event ${web.firstRead ?? -1}), ${one ? "this action does" : "these actions do"} not carry what it read, so the floor could not ask about ${one ? "it" : "them"}.` });
  }
  if (web.unjudged.length > 0) {
    lines.push({ level: "warn", text: `${web.unjudged.length === 1 ? "Event" : "Events"} ${seqs(web.unjudged)}: the agent read the web with no decision in this record that judged ${web.unjudged.length === 1 ? "it" : "them"} (a gap in the record can explain it).` });
  }
  if (web.commands > 0 && web.untrusted.length === 0) {
    lines.push({ level: "info", text: `${web.commands === 1 ? "1 command" : `${web.commands} commands`} left the agent's copy: what ${web.commands === 1 ? "it" : "each"} brought back counts as content from outside once the agent got it, whether it succeeded or not. ${web.commands === 1 ? "From then on" : "From the first one on"}, every action of the agent was judged knowing that.` });
  }
  if (web.trusted.seqs.length > 0) {
    // TaskForce ne sait pas où va le programme : il s'en remet à la règle de l'espace, et dit ce qu'il en coûte si elle se trompe.
    const one = web.trusted.seqs.length === 1;
    const single = web.trusted.rules.length === 1;
    const ids = web.trusted.rules.map((id) => `\`${id}\``).join(", ");
    const says = single ? `The workspace's rule ${ids} says` : `The workspace's rules ${ids} say`;
    lines.push({ level: "info", text: one
      ? `${says} the command of event ${seqs(web.trusted.seqs)} stays in the agent's copy. TaskForce cannot tell where this program goes, so it relies on ${single ? "that rule: if the rule is" : "those rules: if they are"} wrong, what the command brought back did not count as content from outside.`
      : `${says} the commands of events ${seqs(web.trusted.seqs)} stay in the agent's copy. TaskForce cannot tell where these programs go, so it relies on ${single ? "that rule: if the rule is wrong, what the commands" : "those rules: if a rule is wrong, what its commands"} brought back did not count as content from outside.` });
  }
  if (web.fetches.seqs.length > 0) {
    // Un programme qui peut aller chercher ce qui manque au projet : TaskForce le sait, et s'en remet à la règle de l'espace.
    const one = web.fetches.seqs.length === 1;
    const single = web.fetches.rules.length === 1;
    const ids = web.fetches.rules.map((id) => `\`${id}\``).join(", ");
    const says = single ? `The workspace's rule ${ids} says` : `The workspace's rules ${ids} say`;
    lines.push({ level: "info", text: `${says} the ${one ? "command" : "commands"} of ${one ? "event" : "events"} ${seqs(web.fetches.seqs)} ${one ? "stays" : "stay"} in the agent's copy. npx can fetch a package that is missing: TaskForce relies on the workspace's ${single ? "rule" : "rules"} here.` });
  }
  if (web.before) {
    lines.push({ level: "info", text: "This record was made before TaskForce counted what commands bring back." });
  }
  if (web.unchecked) {
    lines.push({ level: "warn", text: "Some events from the runner never arrived: TaskForce could not check the commands that left the agent's copy." });
  }
  if (web.approvedUnseen.length > 0) {
    const one = web.approvedUnseen.length === 1;
    lines.push({ level: "warn", text: one
      ? `Event ${seqs(web.approvedUnseen)}: this approved command has no result in the record: TaskForce cannot tell whether it ran.`
      : `Events ${seqs(web.approvedUnseen)}: these approved commands have no result in the record: TaskForce cannot tell whether they ran.` });
  }
  if (web.reads > 0 && web.differ.length === 0 && web.untrusted.length === 0) {
    lines.push({ level: "info", text: `${web.reads === 1 ? "1 reading" : `${web.reads} readings`} of the web ${web.reads === 1 ? "is" : "are"} kept with what left and the fingerprint of what came back: what a page says is not checked.` });
  }
  return lines;
}

const WITNESS_ORDER: Record<NonNullable<WitnessOrder>, string> = {
  twoWritten: "This record has more than one written witness note: TaskForce writes one at most, so the record was changed after it was written.",
  afterWritten: "This record has a witness note after the written one: TaskForce writes none after it, so the record was changed after it was written.",
  afterSeal: "This record has a witness note after its last seal: TaskForce seals each note as it writes it, so the record was changed after it was written.",
};

/**
 * Sans note écrite, hors de la fenêtre d'une reprise : rien hors de cette TaskForce n'ancre le dossier, et la vérification ne
 * peut pas dire s'il a changé (relecture du dixième tour, le bloquant). La page dit « this page », le vérificateur « this check ».
 */
const UNANCHORED = "Nothing outside this TaskForce anchors this record: this check cannot tell whether it was changed after it was written.";
/** La ligne 2 de la consigne quand le dossier ne nomme aucun commentaire : les mots de la page. */
const NAMES_NO_COMMENT = "This record names no comment of TaskForce there: nothing in this pull request anchors it.";

/** Une note du témoin sur une pull request, sans sa tête : les mots de la page (neuvième tour, B1-bis). */
const WITNESS_HEADLESS = "This record's witness note names a pull request but no head in this record: TaskForce writes the head with every "
  + "such note, so the record was changed after it was written.";

/** Une décision sur le résultat sans la fin de la mission, les mots de la page (c-d). */
const END_REMOVED = "This record has a decision on the mission's result and no end of the mission: TaskForce writes the end before any "
  + "such decision, so the record was changed after it was written.";
const OPENED_AT_DECISION = "This record holds no start or end of the mission, only decisions made after it ended: TaskForce opens a record "
  + "this way for a mission it kept no record of while it ran.";
/** Le sceau de la fin sans la fin, et le début ôté : les mots de la page (neuvième tour, c-d-bis). */
const SEALED_WITHOUT_END = "This record carries the seal TaskForce puts at the end of a mission, and no end of the mission: the record was "
  + "changed after it was written.";
const START_MISSING = "This record has no start of the mission: TaskForce writes it first, so the record was changed after it was written.";
/** Ce qui manque du début ou de la fin, les mots de la page (l'audit du neuvième tour). */
const REQUIRED_PARTS: Record<RequiredField, string> = {
  issue: "the issue in its start (event {seq})",
  requestedBy: "who delegated the mission, in its start (event {seq})",
  agent: "the agent in its start (event {seq})",
  rules: "the rules in its start (event {seq})",
  accountable: "the person accountable in its start (event {seq})",
  mission: "the mission's number in its start (event {seq})",
  workspace: "the workspace in its start (event {seq})",
  request: "the request in its start (event {seq})",
  delegatedAt: "when the mission was delegated, in its start (event {seq})",
  origin: "where the mission came from, in its start (event {seq})",
  status: "the status of its end (event {seq})",
  summary: "the summary in its end (event {seq})",
  resultUrl: "the address of the result in its end (event {seq})",
  error: "the error in its end (event {seq})",
  branch: "the branch in its end (event {seq})",
  commits: "the number of commits in its end (event {seq})",
};

/** La cause d'un témoin que GitHub a empêché, les mots de la page ({@link witnessCause}). */
const CAUSES: Record<Exclude<WitnessCause["kind"], "said">, string> = {
  unreachable: "GitHub could not be reached",
  noAccess: "TaskForce had no access to GitHub for this workspace",
  refused: "GitHub refused TaskForce's access",
  none: "no reason given",
};

/** Le sceau ôté d'un dossier dont la note du témoin dit la tête scellée : la ligne de l'alerte de la page (y-b). */
const SEAL_REMOVED = "Its witness note says its head was sealed, and this file carries no seal: the seal was removed.";

/** Le compte dont vient le commentaire de TaskForce : celui que l'équipe a connecté, le jeton de l'espace (A1). */
const ACCOUNT = "the GitHub account your team connected to TaskForce";
/** À quoi se reconnaît le commentaire de TaskForce, par ce que seul GitHub montre (A1). */
const FROM_ACCOUNT = `it comes from ${ACCOUNT}, GitHub does not show it as edited`;

/** Sept jours après cette date : jusque-là, TaskForce reprend un témoin que GitHub a empêché (c-d) ; null si elle ne se lit pas. */
function sevenDaysAfter(at: string): string | null {
  const time = Date.parse(at);
  return Number.isNaN(time) ? null : new Date(time + 7 * 24 * 3600 * 1000).toISOString();
}

/** Ce que la première ligne dit d'un sceau qui ne tient pas pour la clé donnée. */
function sealStateOf(s: SealCheck): SealState {
  return s.kind === "noSeal" ? "none" : "broken";
}

/** L'ordre d'un texte dans le fichier : les lignes des textes suivent l'ordre où le fichier les range. */
function textOrder(file: Obj, hash: string): number {
  return Object.keys(isObj(file.texts) ? file.texts : {}).indexOf(hash);
}

/**
 * Pourquoi une chaîne ne tient pas : pas un dossier, un dossier d'un format plus récent que ce vérificateur, un événement
 * illisible, un maillon rompu, une racine qui n'est pas la tête.
 */
export type ChainFailure = "format" | "newer" | "unreadable" | "link" | "root";

/** Ce que dit un vérificateur d'un dossier qu'il ne sait pas lire, et seulement cela : il n'accuse rien d'autre. */
export const NOT_EVIDENCE = "Not a TaskForce evidence file (taskforce-evidence/1 or 2) with events.";
export const newerFormat = (format: string): string => `This record is in a newer format (${format}): use a newer verifier.`;

/**
 * Le dossier est-il bien formé, et sa chaîne tient-elle ? Avant tout le reste. Une chaîne rompue dit le numéro de
 * l'événement où elle casse (`brokenAt`). Un dossier d'un format plus récent ne se lit pas ici : une seule ligne le dit, qui
 * renvoie à un vérificateur plus récent, sans rien dire de sa chaîne (ADR-032).
 */
export function chainOf(file: Obj): { ok: true; events: ChainedEvent[] }
  | { ok: false; message: string; reason: ChainFailure; brokenAt?: number } {
  const numbered = typeof file.format === "string" ? NUMBERED.exec(file.format) : null;
  if (numbered && Number(numbered[1]) > FORMATS.length && Array.isArray(file.events)) {
    return { ok: false, reason: "newer", message: newerFormat(String(file.format)) };
  }
  if (!FORMATS.includes(String(file.format)) || !Array.isArray(file.events) || file.events.length === 0) {
    return { ok: false, reason: "format", message: NOT_EVIDENCE };
  }
  const events = file.events as ChainedEvent[];
  let broken: number;
  try {
    broken = firstBrokenLink(events);
  } catch (e) {
    // Un événement que le moteur ne sait pas lire (autre chose qu'un objet, un nombre décimal) : rien ne tient.
    return { ok: false, reason: "unreadable", message: `The chain cannot be checked: ${(e as Error).message}` };
  }
  if (broken >= 0) {
    const at = events[broken]?.seq ?? broken + 1;
    return { ok: false, reason: "link", brokenAt: at, message: `The chain breaks at event ${at}: the file was changed after it was written.` };
  }
  if (events.at(-1)?.hash !== file.root) {
    return { ok: false, reason: "root", message: "Every event holds, but the root is not the hash of the last event: an event was removed at the end." };
  }
  return { ok: true, events };
}
