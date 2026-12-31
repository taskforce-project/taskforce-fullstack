import { basename, isAbsolute } from "node:path";

import { MAX_FACT, type MissionUsage, type ReadRecord, type RunnerEvent, type WorkPlace } from "./api.js";
import { maskSecrets } from "./harness/engine/rules-engine.js";
import { carriesSecret, inputCarriesSecret, withhold, WITHHELD, withholdAddress } from "./harness/facts.js";
import { place, toolPath, type Place } from "./harness/tool-path.js";
import { sourceOf, type ProvidedSource } from "./harness/verifier/sources.js";
import { inputHash, jcs, sha256 } from "./harness/written.js";
import { cut } from "./text.js";

/**
 * Lecture de la sortie `--output-format stream-json` de Claude Code : une ligne JSON par message.
 *
 * Deux usages : la chronologie montrée dans TaskForce (événements compacts, texte borné) et le résultat final
 * du run (la ligne `type: "result"`, qui n'est pas toujours la dernière : un résumé de tâche peut la suivre).
 */

/** Événement de la chronologie d'un run, tel que le backend le stocke. */
export interface RunEvent {
  kind: "start" | "text" | "tool" | "error" | "denied";
  tool?: string;
  text: string;
  /** Sa place dans l'arbre du travail, quand le serveur le garde. */
  work?: WorkPlace;
}

/** Où se place ce qu'une ligne de la sortie montre (work-tree.ts) : un appel demandé, son résultat, un texte. */
export interface Places {
  asked(message: unknown, id: unknown): WorkPlace | undefined;
  answered(message: unknown, id: unknown): WorkPlace | undefined;
  said(message: unknown): WorkPlace | undefined;
}

export interface AgentOutcome {
  ok: boolean;
  /** Résumé final de l'agent (quand ok) ou message d'échec. */
  text: string;
  costUsd: number | null;
  turns: number | null;
  /** La session de Claude Code, pour qu'une reprise la continue (R139). */
  sessionId?: string | null;
  /** La session à reprendre n'existe plus sur ce poste (dossier `.claude` vidé, autre ordinateur). */
  sessionLost?: boolean;
  /** La session brute telle que le runner l'a lue, gardée sur ce poste : son identifiant, son empreinte, sa taille. */
  session?: { id?: string; sha256: string; bytes: number };
  /** Ce que la mission a consommé, tel que Claude Code l'annonce ; absent quand il ne l'a pas dit, ou d'un serveur qui ne le garde pas. */
  usage?: MissionUsage;
  /** Le runner a arrêté l'agent parce que la porte a cédé ; le dossier de preuve le dit déjà (guard.ts). */
  alarm?: boolean;
}

/**
 * Ce que Claude Code dit de lui-même au démarrage (la ligne `system/init`) : sa version, le modèle réellement lancé, sa
 * session ; null pour toute autre ligne. Le fournisseur ne donne pas d'empreinte du modèle : la version datée en tient lieu.
 */
export function agentInfo(message: unknown): { version?: string; model?: string; session?: string } | null {
  if (!message || typeof message !== "object") return null;
  const line = message as Record<string, unknown>;
  if (line.type !== "system" || line.subtype !== "init") return null;
  const text = (value: unknown, max: number): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
  const version = text(line.claude_code_version, 80);
  const model = text(line.model, 120);
  const session = text(line.session_id, 64);
  return { ...(version ? { version } : {}), ...(model ? { model } : {}), ...(session ? { session } : {}) };
}

/** Les parties d'un message qui se lisent ; une autre n'empêche pas de lire celles qui la suivent. */
function parts(content: unknown[]): Array<Record<string, unknown>> {
  return content.filter((part): part is Record<string, unknown> => part !== null && typeof part === "object");
}

/** Les outils qui peuvent changer un fichier : après chacun, le relevé des changements repart. */
const WRITERS: ReadonlySet<string> = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "PowerShell", "Task", "Agent"]);

/**
 * Lit la sortie de l'agent pour savoir quand un outil qui écrit vient de finir : c'est le moment où le dossier de
 * travail a changé (son appel seul ne dit rien : l'écriture n'a pas encore eu lieu).
 */
export class WriteWatcher {
  private readonly open = new Set<string>();

  /** Vrai si cette ligne de la sortie clôt un outil qui a pu écrire. */
  wrote(message: unknown): boolean {
    if (!message || typeof message !== "object") return false;
    const line = message as Record<string, unknown>;
    const content = ((line.message ?? {}) as Record<string, unknown>).content;
    if (!Array.isArray(content)) return false;
    let wrote = false;
    for (const part of parts(content)) {
      if (line.type === "assistant" && part.type === "tool_use" && typeof part.id === "string"
        && typeof part.name === "string" && WRITERS.has(part.name)) {
        this.open.add(part.id);
      } else if (line.type === "user" && part.type === "tool_result" && typeof part.tool_use_id === "string"
        && this.open.delete(part.tool_use_id)) {
        wrote = true;
      }
    }
    return wrote;
  }
}

/** Les outils de Claude Code qui lisent le web, et l'action de chacun (ADR-032). */
const WEB_READERS: Readonly<Record<string, "web.fetch" | "web.search">> = { WebFetch: "web.fetch", WebSearch: "web.search" };

/** Ce qu'une recherche a trouvé, au plus, et la longueur gardée de chaque adresse : ce qu'elle a montré, pas ce qui est parti. */
const MAX_RESULTS = 20;
const MAX_RESULT_URL = 300;

/**
 * Ce que le texte rendu par WebFetch dit de la page sur sa première ligne (Claude Code 2.1.312, essayé le 06/12/2026) :
 * « Fetched <adresse> (HTTP 200 OK, text/html, 172 characters). ».
 */
const FETCHED = /^Fetched (\S+) \(HTTP (\d{3})(?: ([^,)]*))?, ([^,)]+), ([\d,]+) characters\)/;

/** Les adresses des liens qu'une recherche montre, dans son texte : « Links: [{"title":…,"url":"…"}] ». */
const LINK_URL = /"url":"((?:[^"\\]|\\.)*)"/g;

/**
 * Ce que l'agent a reçu, tel que sa session le garde (le contenu du `tool_result`) : un texte, ou le JSON canonique d'une
 * liste de blocs. Son empreinte se recalcule depuis la session gardée sur le poste (R212).
 */
function received(content: unknown): { sha256: string; chars: number; bytes: number } {
  let text: string;
  if (typeof content === "string") {
    text = content;
  } else {
    try {
      text = jcs(content ?? null);
    } catch {
      text = JSON.stringify(content ?? null);
    }
  }
  return { sha256: sha256(text), chars: [...text].length, bytes: Buffer.byteLength(text, "utf8") };
}

/**
 * Le texte que l'outil a rendu, pour en lire ce qu'il dit : le texte lui-même, ou ceux de ses blocs de texte, dans l'ordre.
 * L'empreinte, elle, se prend sur le contenu tel que la session le garde ({@link received}).
 */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (block && typeof block === "object" && (block as Record<string, unknown>).type === "text"
      ? (block as Record<string, unknown>).text : undefined))
    .filter((text): text is string => typeof text === "string")
    .join("\n");
}

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const str = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 ? value : undefined);

/**
 * Ce que le dossier garde d'une adresse ou d'une requête : entière, sauf si elle porte un secret (retenue) ou dépasse ce
 * qu'il garde d'un fait (coupée d'une coupe marquée, plutôt que de faire refuser tout le lot). Une lecture que la porte a
 * refusée a aussi son résultat, l'erreur que l'agent a reçue : elle se garde, avec ce que l'agent avait écrit.
 */
function kept(text: string): string {
  return cut(withhold(text), MAX_FACT);
}

/** Une adresse telle que le dossier la garde : comme {@link kept}, retenue aussi quand elle porte un secret une fois partie. */
function keptAddress(url: string): string {
  return cut(withholdAddress(url), MAX_FACT);
}

/** Les adresses qu'une recherche a trouvées : celles que Claude Code donne à part, sinon celles de son texte. */
function foundBy(result: Record<string, unknown> | null, text: string): string[] {
  const urls: string[] = [];
  const blocks = Array.isArray(result?.results) ? result.results : [];
  for (const block of blocks) {
    const content = block && typeof block === "object" ? (block as Record<string, unknown>).content : undefined;
    for (const hit of Array.isArray(content) ? content : []) {
      const url = hit && typeof hit === "object" ? str((hit as Record<string, unknown>).url) : undefined;
      if (url) urls.push(url);
    }
  }
  if (urls.length === 0) {
    for (const match of text.matchAll(LINK_URL)) {
      try {
        urls.push(JSON.parse(`"${match[1] ?? ""}"`) as string);
      } catch {
        // un lien mal formé ne se garde pas
      }
    }
  }
  return [...new Set(urls)].slice(0, MAX_RESULTS).map((url) => (withholdAddress(url) === url ? url.slice(0, MAX_RESULT_URL) : WITHHELD));
}

/**
 * Lit la sortie de l'agent pour garder chaque lecture du web à son résultat (ADR-032) : l'appel (son entrée), puis le
 * résultat de même identifiant, sous-agents compris. Ce qui est parti (l'adresse, la requête) vient de l'entrée ; ce que
 * l'agent a reçu, de son résultat, par son empreinte ; ce que l'outil en dit, de sa première ligne, ou du résultat que
 * Claude Code donne à part (`tool_use_result`), quand la ligne en porte un.
 */
export class ReadWatcher {
  private readonly open = new Map<string, { tool: string; action: "web.fetch" | "web.search"; input: Record<string, unknown> }>();

  /** @param sources les sources fournies de la mission, pour dire si une page en est une ; absentes, rien ne le dit. */
  constructor(private readonly sources?: readonly ProvidedSource[]) {}

  /** Les lectures que cette ligne de la sortie achève : une par résultat de WebFetch ou de WebSearch. */
  reads(message: unknown, now: () => Date = () => new Date()): ReadEntry[] {
    if (!message || typeof message !== "object") return [];
    const line = message as Record<string, unknown>;
    const content = ((line.message ?? {}) as Record<string, unknown>).content;
    if (!Array.isArray(content)) return [];
    const parts = content as Array<Record<string, unknown>>;
    if (line.type === "assistant") {
      for (const part of parts) {
        const action = typeof part.name === "string" ? WEB_READERS[part.name] : undefined;
        if (part.type === "tool_use" && action && typeof part.id === "string") {
          this.open.set(part.id, { tool: String(part.name), action,
            input: (part.input && typeof part.input === "object" ? part.input : {}) as Record<string, unknown> });
        }
      }
      return [];
    }
    if (line.type !== "user") return [];
    const results = parts.filter((part) => part.type === "tool_result");
    // Le résultat que Claude Code donne à part n'est sûrement celui d'un appel que si la ligne n'en porte qu'un.
    const given = results.length === 1 && line.tool_use_result && typeof line.tool_use_result === "object"
      ? (line.tool_use_result as Record<string, unknown>) : null;
    const entries: ReadEntry[] = [];
    for (const part of results) {
      const id = typeof part.tool_use_id === "string" ? part.tool_use_id : "";
      const call = this.open.get(id);
      if (!call) continue;
      this.open.delete(id);
      // Un appel qui porte un secret n'a pas d'empreinte d'entrée au dossier, pas plus que sa décision (R157).
      const input = carriesSecret(call.tool, call.input) ? null : inputHash(call.input);
      entries.push({ id, tool: call.tool, input, read: this.record(call.action, call.input, part, given, now()) });
    }
    return entries;
  }

  private record(action: "web.fetch" | "web.search", input: Record<string, unknown>, part: Record<string, unknown>,
    given: Record<string, unknown> | null, at: Date): ReadRecord {
    const got = received(part.content);
    const said = textOf(part.content);
    const ok = part.is_error !== true;
    const base = { action, ok, received: got, at: at.toISOString() };
    if (action === "web.search") {
      const query = typeof input.query === "string" ? input.query : "";
      return { ...base, ...(query ? { query: kept(query) } : {}), ...(ok ? { results: foundBy(given, said) } : {}) };
    }
    const url = typeof input.url === "string" ? input.url : "";
    const header = ok ? FETCHED.exec(said) : null;
    const status = num(given?.code) ?? (header ? Number(header[2]) : undefined);
    const statusText = str(given?.codeText) ?? (header ? str(header[3]?.trim()) : undefined);
    const finalUrl = str(given?.url) ?? (header ? header[1] : undefined);
    return {
      ...base,
      ...(url ? { url: keptAddress(url) } : {}),
      ...(url && this.sources ? { source: sourceOf(url, this.sources) } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(statusText ? { statusText } : {}),
      ...(header?.[4] ? { contentType: header[4].trim() } : {}),
      ...(header?.[5] ? { pageChars: Number(header[5].replace(/,/g, "")) } : {}),
      ...(num(given?.bytes) !== undefined ? { bytes: num(given?.bytes) } : {}),
      ...(finalUrl && finalUrl !== url ? { finalUrl: keptAddress(finalUrl) } : {}),
      ...(num(given?.durationMs) !== undefined ? { durationMs: num(given?.durationMs) } : {}),
    };
  }
}

/**
 * Une lecture achevée : l'outil, l'empreinte de son entrée (la même que celle de la décision qui l'a jugée, `exactAction`),
 * et ce que le dossier en garde.
 */
export interface ReadEntry {
  /** L'appel, tel que Claude Code le nomme : pour sa place dans l'arbre du travail, jamais au dossier. */
  id?: string;
  tool: string;
  input: string | null;
  read: ReadRecord;
}

/**
 * Une lecture telle qu'elle part au dossier (ADR-032), au seul dossier, comme une décision : son texte dit ce qui est parti,
 * l'adresse ou la requête, que `read` porte entière.
 */
export function readEvent(entry: ReadEntry, work?: WorkPlace): RunnerEvent {
  const what = entry.read.url ?? entry.read.query ?? "";
  return {
    kind: "read", tool: toolLabel(entry.tool), text: shown(what, 300) || "(no details)",
    ...(entry.input ? { input: entry.input } : {}), read: entry.read, ...(work ? { work } : {}),
  };
}

/**
 * Ce que Claude Code refuse lui-même avant le hook : une entrée qu'il rejette, un outil inconnu, la vérification propre à
 * un outil (texte à remplacer introuvable, fichier absent). L'outil n'a pas tourné, et le résultat le dit dans cette
 * enveloppe entière ; un outil qui a tourné ne la produit pas (le résultat d'une commande commence par son code de
 * sortie). Vérifié sur la CLI 2.1.312.
 */
const REFUSED_BEFORE_HOOK = /^<tool_use_error>[\s\S]*<\/tool_use_error>$/;

/** Les outils pour lesquels `PreToolUse` ne s'appelle pas (documentation des hooks). */
const WITHOUT_HOOK: ReadonlySet<string> = new Set(["EndConversation"]);

/** Les appels d'outils qu'une ligne de la sortie montre (`tool_use`), et les résultats que l'agent y reçoit (`tool_result`). */
export interface ToolParts {
  calls: Array<{ id: string; tool: string }>;
  results: string[];
}

/** Ce qu'une ligne de la sortie de Claude Code montre des appels d'outils, sous-agents compris. */
export function toolParts(message: unknown): ToolParts {
  const found: ToolParts = { calls: [], results: [] };
  if (!message || typeof message !== "object") return found;
  const line = message as Record<string, unknown>;
  const content = ((line.message ?? {}) as Record<string, unknown>).content;
  if (!Array.isArray(content)) return found;
  for (const part of parts(content)) {
    if (line.type === "assistant" && part.type === "tool_use" && typeof part.id === "string" && typeof part.name === "string") {
      found.calls.push({ id: part.id, tool: part.name });
    } else if (line.type === "user" && part.type === "tool_result" && typeof part.tool_use_id === "string"
      && !(part.is_error === true && REFUSED_BEFORE_HOOK.test(contentText(part.content).trim()))) {
      found.results.push(part.tool_use_id);
    }
  }
  return found;
}

/** Une action qui a tourné sans passer par la porte. */
export interface GateBypass {
  id: string;
  tool: string;
}

/**
 * Le fil de détente de la porte : chaque appel d'outil lu dans la sortie doit avoir eu son hook `PreToolUse` (même
 * `tool_use_id`) avant que son résultat n'arrive. Claude Code attend la réponse du hook avant de lancer l'outil, et
 * n'écrit le résultat qu'après : à la lecture du résultat, le passage par la porte est déjà connu. Sans lui, les hooks
 * ont été coupés, et la mission doit s'arrêter.
 */
export class GateWatch {
  private readonly calls = new Map<string, string>();

  /** L'action de cette ligne qui a tourné sans passer par la porte, ou null. */
  check(message: unknown, passed: (id: string) => boolean): GateBypass | null {
    if (!message || typeof message !== "object") return null;
    const line = message as Record<string, unknown>;
    const content = ((line.message ?? {}) as Record<string, unknown>).content;
    if (!Array.isArray(content)) return null;
    for (const part of parts(content)) {
      if (line.type === "assistant" && part.type === "tool_use" && typeof part.id === "string" && typeof part.name === "string") {
        this.calls.set(part.id, part.name);
      } else if (line.type === "user" && part.type === "tool_result" && typeof part.tool_use_id === "string") {
        // Un résultat dont l'appel n'est pas passé dans cette sortie ne dit rien de cette mission.
        const tool = this.calls.get(part.tool_use_id);
        if (tool === undefined || WITHOUT_HOOK.has(tool) || passed(part.tool_use_id)) continue;
        if (part.is_error === true && REFUSED_BEFORE_HOOK.test(contentText(part.content).trim())) continue;
        return { id: part.tool_use_id, tool };
      }
    }
    return null;
  }
}

const MAX_TEXT = 600;

function clip(text: string, max = MAX_TEXT): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/**
 * Un texte de l'agent tel qu'il part à TaskForce : retenu entier s'il porte un secret, sinon borné. Le texte entier se lit
 * avant la coupe : un secret à cheval sur elle n'en laisse pas partir le début (R157 : aucun secret ne sort).
 */
export function shown(text: string, max = MAX_TEXT): string {
  const kept = withhold(text);
  return kept === text ? clip(text, max) : kept;
}

/**
 * Un fichier tel que la chronologie et le dossier le montrent : relatif au dossier de travail quand il y tombe vraiment ;
 * sinon son seul nom, la chronologie ne devant pas exposer l'arborescence du poste. Le dedans et le dehors se jugent comme
 * la porte les juge (facts.ts), liens de la copie suivis : une écriture par un lien de la copie qui mène dehors ne se montre
 * pas sous un chemin qui a l'air dans la copie (R159, revue de #571). La demande, elle, montre le chemin entier
 * ({@link approvalPath}).
 */
function named(at: Place): string {
  return at.inside ? at.path : basename(at.path) || at.path;
}

/** Le fichier d'un appel dans la chronologie et au dossier, lu comme l'outil le lit depuis `cwd` (tool-path.ts). */
function shownPath(path: unknown, workDir: string, cwd: string): string {
  return typeof path === "string" && path ? named(place(toolPath(path, cwd).path, workDir)) : "";
}

/**
 * Où une recherche regarde, lu comme l'outil le lit : le motif seul ne le dit pas (M1). Sans `path`, c'est `cwd`, le dossier
 * où Claude Code est. Null pour la copie elle-même, et pour un motif absolu, qui le dit lui-même.
 */
function searchedIn(tool: string, args: Record<string, unknown>, workDir: string, cwd: string): Place | null {
  if (tool === "Glob" && typeof args.pattern === "string" && isAbsolute(args.pattern)) return null;
  const at = place(toolPath(typeof args.path === "string" ? args.path : "", cwd).path, workDir);
  return at.inside && at.path === "." ? null : at;
}

/** Nom court d'un outil : `mcp__taskforce__get_issue` -> `taskforce: get_issue`. */
export function toolLabel(name: string): string {
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name);
  return mcp ? `${mcp[1]}: ${mcp[2]}` : name;
}

/**
 * Résumé lisible de l'appel d'un outil, pour la chronologie et pour la décision au dossier ; une demande montre
 * {@link approvalText}. Un résumé qui porterait un secret part retenu. `cwd` est le dossier où Claude Code est au moment de
 * l'appel, que le hook donne.
 */
export function describeToolInput(tool: string, input: unknown, workDir: string, cwd: string = workDir): string {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  switch (tool) {
    case "Bash":
      return shown(String(args.command ?? ""), 400);
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return withhold(shownPath(args.file_path ?? args.notebook_path, workDir, cwd));
    case "Glob":
    case "Grep": {
      // Le texte entier passe par la retenue, comme les autres textes de la chronologie.
      const where = searchedIn(tool, args, workDir, cwd);
      const pattern = String(args.pattern ?? "");
      return shown(where ? `${pattern} in ${named(where)}` : pattern, 200);
    }
    case "WebFetch": {
      // Une adresse se lit aussi telle qu'elle part (R159 de #570, B1).
      const url = String(args.url ?? "");
      return withholdAddress(url) === url ? shown(url, 300) : WITHHELD;
    }
    case "WebSearch":
      return shown(String(args.query ?? ""), 200);
    // Le nom que l'agent donne à ce sous-agent ; sa consigne se garde à part, avec son lancement (work-tree.ts). Un secret dans
    // l'un de ses arguments retient le texte entier, comme pour tout autre outil.
    case "Agent":
    case "Task":
      return inputCarriesSecret(args) ? WITHHELD : shown(String(args.description ?? ""), 200);
    default: {
      // Les arguments se lisent texte par texte, comme pour les faits (second tour de R159, N1).
      const json = JSON.stringify(args);
      return json === "{}" ? "" : inputCarriesSecret(args) ? WITHHELD : shown(json, 300);
    }
  }
}

/**
 * Le plus long texte qu'une demande d'accord porte, comme le serveur le garde (`RunnerApprovalRequest.summary`) : au-delà,
 * aucune demande ne part (approvals.ts).
 */
export const MAX_APPROVAL_TEXT = 4_000;

/**
 * Un fichier tel qu'une demande d'accord le montre (R159 de #567, M5), lu comme l'outil le lit depuis `cwd` (tool-path.ts) :
 * son chemin dans la copie, relatif, quand il y tombe vraiment, liens suivis ; sinon son chemin entier, tel qu'il est écrit
 * ou là où mène le lien de la copie qu'il traverse, sans être lu : la personne lit où l'action tombe, et jamais un nom qui a
 * l'air dans la copie.
 */
export function approvalPath(path: unknown, workDir: string, cwd: string = workDir): string {
  if (typeof path !== "string" || !path) return "";
  return place(toolPath(path, cwd).path, workDir).path;
}

/**
 * Ce qu'une demande d'accord montre de l'action, en entier : la personne accorde ce qu'elle lit. La commande telle que
 * l'agent l'a écrite, chacun de ses caractères, le CR d'un CRLF compris : l'écran le marque (R159 de #567, L1) ;
 * l'adresse, le motif, la requête entiers ; pour un autre outil, ses arguments. Rien n'y est coupé ni aplati, à la
 * différence de la chronologie ({@link describeToolInput}) ; un fichier se montre par son chemin entier. `cwd` est le dossier
 * où Claude Code est au moment de l'appel, que le hook donne.
 */
export function approvalText(tool: string, input: unknown, workDir: string, cwd: string = workDir): string {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  // Chaque texte montré passe par la retenue : une action qui porte un secret ne le montre pas, même demandée (second tour
  // de R159 sur #565, N6).
  const whole = (value: unknown): string => withhold(String(value ?? ""));
  switch (tool) {
    case "Bash":
    case "PowerShell":
      return whole(args.command);
    case "Glob":
    case "Grep": {
      // Où la recherche regarde, par son chemin entier hors de la copie (R159, revue de la porte, M1), retenu comme le motif
      // et comme le chemin d'un fichier (troisième tour de #571, B1).
      const where = searchedIn(tool, args, workDir, cwd);
      return where ? `${whole(args.pattern)} in ${withhold(where.path)}` : whole(args.pattern);
    }
    case "WebFetch":
      // Une adresse se lit aussi telle qu'elle part (R159 de #570, B1).
      return withholdAddress(String(args.url ?? ""));
    case "WebSearch":
      return whole(args.query);
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return withhold(approvalPath(args.file_path ?? args.notebook_path, workDir, cwd));
    default: {
      // Les arguments se lisent texte par texte, comme pour les faits.
      const json = JSON.stringify(args);
      return json === "{}" ? "" : inputCarriesSecret(args) ? WITHHELD : json;
    }
  }
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (part && typeof part === "object" && "text" in part ? String(part.text) : "")).join(" ");
  }
  return "";
}

/**
 * Événements de la chronologie portés par une ligne de la sortie, souvent aucun ; avec `places`, chacun dit de quel appel et
 * de quel sous-agent il vient.
 */
export function toEvents(message: unknown, workDir: string, places?: Places): RunEvent[] {
  if (!message || typeof message !== "object") return [];
  const line = message as Record<string, unknown>;

  if (line.type === "system" && line.subtype === "init") {
    const model = typeof line.model === "string" ? line.model : "";
    const version = typeof line.claude_code_version === "string" ? line.claude_code_version : "";
    return [{ kind: "start", text: clip(`Claude Code ${version} started${model ? ` with ${model}` : ""}`.replace(/\s+/g, " ")) }];
  }
  if (line.type === "system" && line.subtype === "permission_denied") {
    const tool = typeof line.tool_name === "string" ? line.tool_name : "";
    return [at(places?.asked(message, line.tool_use_id), { kind: "denied", tool: toolLabel(tool), text: shown(String(line.message ?? "Denied")) })];
  }

  const inner = (line.message ?? {}) as Record<string, unknown>;
  const content = Array.isArray(inner.content) ? parts(inner.content) : [];
  const events: RunEvent[] = [];
  if (line.type === "assistant") {
    for (const part of content) {
      if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
        events.push(at(places?.said(message), { kind: "text", text: shown(part.text) }));
      } else if (part.type === "tool_use" && typeof part.name === "string" && part.name !== "ToolSearch") {
        events.push(at(places?.asked(message, part.id), { kind: "tool", tool: toolLabel(part.name), text: describeToolInput(part.name, part.input, workDir) }));
      }
    }
  } else if (line.type === "user") {
    for (const part of content) {
      // Seuls les échecs d'outils comptent pour la chronologie : un résultat réussi suit son appel.
      if (part.type === "tool_result" && part.is_error === true) {
        const text = contentText(part.content);
        if (!/^Denied in TaskForce/.test(text)) {
          events.push(at(places?.answered(message, part.tool_use_id), { kind: "error", text: shown(text || "Tool error", 300) }));
        }
      }
    }
  }
  return events;
}

function at(work: WorkPlace | undefined, event: RunEvent): RunEvent {
  return work ? { ...event, work } : event;
}

/**
 * Résultat du run d'après la ligne `type: "result"` de la sortie (la dernière si plusieurs), ou d'après le code de
 * sortie et stderr quand elle manque. Ce texte part en entier (au résultat, à la pull request) : chaque secret d'un format
 * reconnu y est retenu, avant toute coupe (R157 : aucun secret ne sort).
 */
export function parseAgentOutput(code: number | null, stdout: string, stderr: string): AgentOutcome {
  const outcome = agentOutcome(code, stdout, stderr);
  return { ...outcome, text: maskSecrets(outcome.text) };
}

function agentOutcome(code: number | null, stdout: string, stderr: string): AgentOutcome {
  let result: Record<string, unknown> | null = null;
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    try {
      const json = JSON.parse(line) as Record<string, unknown>;
      if (json.type === "result" || (json.type === undefined && "subtype" in json)) result = json;
    } catch {
      // ligne partielle ou non JSON : ignorée
    }
  }
  const costUsd = typeof result?.total_cost_usd === "number" ? result.total_cost_usd : null;
  const turns = typeof result?.num_turns === "number" ? result.num_turns : null;
  const resultText = typeof result?.result === "string" ? result.result.trim() : "";
  const sessionId = typeof result?.session_id === "string" ? result.session_id : null;
  const failed = code !== 0 || result?.is_error === true
    || (typeof result?.subtype === "string" && result.subtype !== "success");

  if (failed) {
    // Une session introuvable se dit sur stderr, avec un résultat vide : le runner repart alors du brief.
    const lost = /No conversation found with session ID/i.test(stderr);
    const reason = (lost ? stderr.trim().split(/\r?\n/).slice(-1)[0] : "")
      || resultText
      || (typeof result?.subtype === "string" ? `Claude Code stopped: ${result.subtype}` : "")
      || stderr.trim().split(/\r?\n/).slice(-3).join(" | ")
      || `Claude Code exited with code ${code}`;
    return { ok: false, text: maskSecrets(reason).slice(0, 3900), costUsd, turns, sessionId, sessionLost: lost };
  }
  if (!resultText) {
    return { ok: false, text: "Claude Code finished without a summary.", costUsd, turns, sessionId };
  }
  return { ok: true, text: resultText, costUsd, turns, sessionId };
}
