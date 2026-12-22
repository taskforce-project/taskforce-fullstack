import { basename, isAbsolute } from "node:path";

import { maskSecrets } from "./harness/engine/rules-engine.js";
import { inputCarriesSecret, withhold, WITHHELD } from "./harness/facts.js";
import { place, toolPath, type Place } from "./harness/tool-path.js";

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

/**
 * Ce que Claude Code refuse lui-même avant le hook : une entrée qu'il rejette, un outil inconnu, la vérification propre à
 * un outil (texte à remplacer introuvable, fichier absent). L'outil n'a pas tourné, et le résultat le dit dans cette
 * enveloppe entière ; un outil qui a tourné ne la produit pas (le résultat d'une commande commence par son code de
 * sortie). Vérifié sur la CLI 2.1.312.
 */
const REFUSED_BEFORE_HOOK = /^<tool_use_error>[\s\S]*<\/tool_use_error>$/;

/** Les outils pour lesquels `PreToolUse` ne s'appelle pas (documentation des hooks). */
const WITHOUT_HOOK: ReadonlySet<string> = new Set(["EndConversation"]);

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
function shown(text: string, max = MAX_TEXT): string {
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
    case "WebFetch":
      return shown(String(args.url ?? ""), 300);
    case "WebSearch":
      return shown(String(args.query ?? ""), 200);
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
      // Où la recherche regarde, par son chemin réel entier hors de la copie (R159, revue de la porte, M1), retenu comme le
      // motif et comme le chemin d'un fichier (troisième tour de #571, B1).
      const where = searchedIn(tool, args, workDir, cwd);
      return where ? `${whole(args.pattern)} in ${withhold(where.path)}` : whole(args.pattern);
    }
    case "WebFetch":
      return whole(args.url);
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

/** Événements de la chronologie portés par une ligne de la sortie, souvent aucun. */
export function toEvents(message: unknown, workDir: string): RunEvent[] {
  if (!message || typeof message !== "object") return [];
  const line = message as Record<string, unknown>;

  if (line.type === "system" && line.subtype === "init") {
    const model = typeof line.model === "string" ? line.model : "";
    const version = typeof line.claude_code_version === "string" ? line.claude_code_version : "";
    return [{ kind: "start", text: clip(`Claude Code ${version} started${model ? ` with ${model}` : ""}`.replace(/\s+/g, " ")) }];
  }
  if (line.type === "system" && line.subtype === "permission_denied") {
    const tool = typeof line.tool_name === "string" ? line.tool_name : "";
    return [{ kind: "denied", tool: toolLabel(tool), text: shown(String(line.message ?? "Denied")) }];
  }

  const inner = (line.message ?? {}) as Record<string, unknown>;
  const content = Array.isArray(inner.content) ? parts(inner.content) : [];
  const events: RunEvent[] = [];
  if (line.type === "assistant") {
    for (const part of content) {
      if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
        events.push({ kind: "text", text: shown(part.text) });
      } else if (part.type === "tool_use" && typeof part.name === "string" && part.name !== "ToolSearch") {
        events.push({ kind: "tool", tool: toolLabel(part.name), text: describeToolInput(part.name, part.input, workDir) });
      }
    }
  } else if (line.type === "user") {
    for (const part of content) {
      // Seuls les échecs d'outils comptent pour la chronologie : un résultat réussi suit son appel.
      if (part.type === "tool_result" && part.is_error === true) {
        const text = contentText(part.content);
        if (!/^Denied in TaskForce/.test(text)) events.push({ kind: "error", text: shown(text || "Tool error", 300) });
      }
    }
  }
  return events;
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
