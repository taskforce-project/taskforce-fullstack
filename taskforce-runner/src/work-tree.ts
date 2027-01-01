import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";

import type { MissionUsage, RunnerEvent, Tokens, WorkPlace } from "./api.js";
import type { Caller } from "./approvals.js";
import { maskSecrets } from "./harness/engine/rules-engine.js";
import { shown, toolLabel, type Places } from "./stream.js";
import { cut } from "./text.js";

/**
 * La version de la règle par laquelle le runner dit de quel sous-agent vient chaque action (contracts/README.md, « The work
 * tree ») : dans un dossier qui la porte, une action sans sous-agent est de l'agent principal.
 */
export const TREE_RULE = 1;

/** Le plus long nom d'un sous-agent ou d'un modèle que le dossier garde. */
const MAX_NAME = 120;
/** La plus longue consigne que le dossier garde à côté de sa chaîne, comme le brief de la mission. */
const MAX_BRIEF = 200_000;
/** Au-delà, la conversation d'un sous-agent ne se lit pas : ses jetons de sortie manquent. */
const MAX_TRANSCRIPT = 64_000_000;
/** Combien de temps la fin d'un sous-agent attend que Claude Code ait écrit sa dernière réponse, et avant chaque lecture. */
const TRANSCRIPT_WAIT_MS = 3_000;
const TRANSCRIPT_RETRY_MS = 200;
/** Les modèles qu'un résultat détaille, au plus. */
const MAX_MODELS = 20;
/** Les modèles que les réponses d'un sous-agent nomment, au plus. */
const MAX_NAMED = 10;
/**
 * Le plus grand numéro d'appel ou de sous-agent, et le plus grand compte d'actions, de résumés ou de tours, que TaskForce
 * accepte. Ces bornes sont au contrat (contracts/evidence/work-tree-bounds.json), et le serveur les accepte toutes.
 */
const MAX_NUMBER = 1_000_000;

/** Ce que le nœud d'un sous-agent retient, de son lancement à sa fin. */
interface Node {
  n: number;
  /** Son lancement est au dossier. */
  started: boolean;
  /** Claude Code a dit comment il a fini. */
  over: boolean;
  type?: string;
  /** Les jetons de chaque réponse que la sortie a montrée, par l'identifiant de la réponse : une réponse tient en plusieurs lignes. */
  answers: Map<string, Tokens>;
  models: Set<string>;
}

interface Call {
  n: number;
  tool?: string;
  /** Le modèle demandé, quand l'appel lance un sous-agent. */
  model?: string;
  agent?: number;
  durationMs?: number;
  /** Le dossier a déjà la demande de cet appel, ou son jugement : son résultat peut le nommer. */
  said: boolean;
}

/** Une fin qui attend que la conversation du sous-agent soit écrite en entier. */
interface Ending {
  id: string;
  node: Node;
  event: (tokens: Pick<NonNullable<WorkPlace["ended"]>, "tokens" | "tokensFrom" | "models" | "compactions">) => RunnerEvent;
  since: number;
  readAt: number;
}

export interface WorkTreeOptions {
  /** Le dossier où Claude Code range ses conversations (`projects`) : rien ne se lit hors de lui. */
  projects: string;
  /** Les lectures du web ont déjà leur propre résultat au dossier (`read`). */
  readsKept?: boolean;
  now?: () => number;
}

/**
 * L'arbre du travail d'une mission : de quel appel et de quel sous-agent vient chaque événement, qui a lancé qui, comment
 * chacun a fini, et ce que la mission a consommé. Il ne dit que ce que Claude Code montre : la sortie de la CLI (les lignes des
 * sous-agents portent `agent_id`), ses hooks (chaque appel, à toute profondeur, avec son `agent_id`), et la conversation du
 * sous-agent, que Claude Code garde sur ce poste, pour ses jetons de sortie, que la sortie de la CLI ne donne pas. Ce qui
 * manque reste absent, jamais zéro. Vérifié sur la CLI 2.1.312.
 */
export class WorkTree implements Places {
  private readonly calls = new Map<string, Call>();
  private readonly agents = new Map<string, Node>();
  /** Le sous-agent que chaque appel a lancé. */
  private readonly launched = new Map<string, string>();
  private readonly endings: Ending[] = [];
  private readonly results: Array<Record<string, unknown>> = [];
  private transcript: string | null = null;
  /** La session que Claude Code annonce dans sa sortie : le fichier de sa conversation porte ce nom. */
  private session: string | null = null;
  private readonly now: () => number;

  constructor(private readonly options: WorkTreeOptions) {
    this.now = options.now ?? Date.now;
  }

  // ------------------------------------------------------------- la place d'un événement

  /** La place d'un appel que la porte juge : elle entre au dossier avec son jugement. */
  judged(caller: Caller): WorkPlace | undefined {
    const agent = caller.agent ? this.node(caller.agent).n : undefined;
    if (!caller.id) return agent === undefined ? undefined : bounded({ agent });
    const call = this.call(caller.id, caller.tool);
    call.said = true;
    // Ce que cette source dit, l'agent principal compris : deux sources qui ne s'accordent pas se contredisent au dossier.
    call.agent = agent;
    return this.placed(call);
  }

  /** La place d'un appel qu'une ligne de la sortie montre. */
  asked(message: unknown, id: unknown): WorkPlace | undefined {
    if (typeof id !== "string") return this.said(message);
    const call = this.seen(message, id);
    call.said = true;
    return this.placed(call);
  }

  /** La place d'un résultat, avec le temps de l'outil ; sans appel au dossier, il ne nomme que son sous-agent. */
  answered(message: unknown, id: unknown): WorkPlace | undefined {
    const call = typeof id === "string" ? this.calls.get(id) : undefined;
    if (!call?.said) return this.said(message);
    return { ...this.placed(call), ...(call.durationMs !== undefined ? { durationMs: call.durationMs } : {}) };
  }

  /** La place d'un texte : le sous-agent qui l'écrit ; rien pour l'agent principal. */
  said(message: unknown): WorkPlace | undefined {
    const agent = this.speaker(message);
    return agent ? bounded({ agent: agent.n }) : undefined;
  }

  /** Le temps d'un outil, que Claude Code donne avant d'écrire son résultat dans la sortie ; celui d'un appel inconnu se perd. */
  took(id: string, durationMs: number): void {
    const call = this.calls.get(id);
    const took = count(durationMs);
    if (call && took !== undefined) call.durationMs = took;
  }

  /** Où Claude Code garde la conversation de la mission ; celles de ses sous-agents sont à côté. */
  keptIn(path: string): void {
    if (this.session === null || basename(path) === `${this.session}.jsonl`) this.transcript = path;
  }

  // ------------------------------------------------------------- ce qu'une ligne de la sortie ajoute

  /** Ce que cette ligne ajoute à l'arbre : un lancement, une fin, les appels qui ont rendu leur résultat. */
  read(message: unknown): RunnerEvent[] {
    const events = this.ripe(false);
    if (!isRecord(message)) return events;
    if (message.type === "system") {
      if (message.subtype === "init" && typeof message.session_id === "string") this.session = message.session_id;
      else if (message.subtype === "task_started") events.push(...this.start(message));
      else if (message.subtype === "task_notification") events.push(...this.end(message));
    } else if (message.type === "assistant") {
      this.answer(message);
    } else if (message.type === "user") {
      events.push(...this.done(message));
    } else if (message.type === "result") {
      this.results.push(message);
    }
    return events;
  }

  /**
   * L'agent a fini : les fins qui attendaient encore, puis chaque sous-agent que le dossier nomme sans que son lancement se
   * soit vu. Le dossier le dit tel quel : personne ne sait qui l'a lancé.
   */
  settle(): RunnerEvent[] {
    const events = this.ripe(true);
    for (const node of this.agents.values()) {
      if (!node.started) events.push(this.unseen(node));
    }
    return events;
  }

  /** Un sous-agent que le dossier nomme sans que son lancement se soit vu. */
  private unseen(node: Node): RunnerEvent {
    node.started = true;
    return { kind: "agent-started", text: "", work: bounded({ agent: node.n, started: { ...(node.type ? { type: node.type } : {}), unseen: true } }) };
  }

  // ------------------------------------------------------------- ce que la mission a consommé

  /**
   * Ce que Claude Code annonce avoir consommé, de tous ses résultats : une session en rend plusieurs quand un sous-agent finit
   * après l'agent principal. Chaque résultat dit les tours et les jetons de l'agent principal depuis le précédent, et ceux de
   * chaque modèle (`model_usage_since_last_result`) ; sans cette part, le dernier dit le total de la session, qui recompte la
   * mission d'avant quand elle est reprise (`resumed`). Rien quand Claude Code n'a rendu aucun résultat.
   */
  usage(durationMs: number, resumed: boolean): MissionUsage | undefined {
    const last = this.results.at(-1);
    if (!last) return undefined;
    const usage: MissionUsage = { durationMs: Math.max(0, Math.round(durationMs)) };
    const turns = this.results.map((result) => count(result.num_turns));
    const played = turns.every((n) => n !== undefined) ? count(turns.reduce((sum, n) => sum + n, 0), MAX_NUMBER) : undefined;
    if (played !== undefined) usage.turns = played;
    const mains = this.results.map((result) => tokensOf(result.usage));
    if (mains.every((tokens) => tokens !== undefined)) usage.main = total(mains);
    const parts = this.results.map((result) => result.model_usage_since_last_result);
    const own = parts.every(isRecord);
    const models = modelsOf(own ? parts : [last.modelUsage]);
    if (models && models.length > 0 && models.length <= MAX_MODELS) usage.models = models;
    const prices = models?.map((model) => model.apiPriceMicroUsd) ?? [];
    const price = own && prices.length > 0 && prices.every((p) => p !== undefined) ? prices.reduce((sum, p) => sum + p, 0)
      : own ? undefined : micros(last.total_cost_usd);
    if (price !== undefined) usage.apiPriceMicroUsd = price;
    if (!own && resumed) usage.includesEarlier = true;
    return usage;
  }

  // ------------------------------------------------------------- lancements, fins, résultats

  private start(line: Record<string, unknown>): RunnerEvent[] {
    if (typeof line.task_id !== "string" || (line.task_type !== "local_agent" && typeof line.subagent_type !== "string")) return [];
    const by = typeof line.tool_use_id === "string" ? this.call(line.tool_use_id) : undefined;
    if (typeof line.tool_use_id === "string") this.named(line.tool_use_id, line.task_id);
    const node = this.node(line.task_id);
    if (node.started) return []; // repris : il garde son numéro et son lancement
    node.started = true;
    const parent = typeof line.parent_task_id === "string" ? this.node(line.parent_task_id).n : by?.agent;
    // Lancé par un autre sous-agent, sans que rien ne dise lequel : le dossier ne le donne pas à l'agent principal.
    const unseen = parent === undefined && typeof line.spawn_depth === "number" && line.spawn_depth > 1;
    const name = typeof line.description === "string" ? line.description.trim() : "";
    return [{
      kind: "agent-started", text: "",
      ...(typeof line.prompt === "string" && line.prompt ? { body: cut(maskSecrets(line.prompt), MAX_BRIEF) } : {}),
      work: bounded({
        ...(by ? { call: by.n } : {}), agent: node.n,
        started: {
          ...(parent !== undefined ? { parent } : {}),
          ...(name ? { name: shown(name, MAX_NAME) } : {}),
          ...(typeof line.subagent_type === "string" && line.subagent_type ? { type: shown(line.subagent_type, MAX_NAME) } : {}),
          ...(by?.model ? { modelAsked: by.model } : {}),
          ...(typeof line.is_backgrounded === "boolean" ? { background: line.is_backgrounded } : {}),
          ...(unseen ? { unseen: true as const } : {}),
        },
      }),
    }];
  }

  private end(line: Record<string, unknown>): RunnerEvent[] {
    const id = typeof line.task_id === "string" ? line.task_id : "";
    const node = this.agents.get(id);
    const status = line.status;
    // La fin d'une autre tâche (une commande en arrière-plan), ou un état que ce runner ne connaît pas : rien ne se dit.
    if (!node || node.over || (status !== "completed" && status !== "failed" && status !== "stopped")) return [];
    node.over = true;
    const said = isRecord(line.usage) ? line.usage : {};
    const durationMs = count(said.duration_ms);
    const actions = count(said.tool_uses, MAX_NUMBER);
    // Sa dernière réponse est déjà un texte du dossier ; une fin sans réponse dit pourquoi.
    const why = status !== "completed" && typeof line.summary === "string" ? shown(line.summary) : "";
    // Son lancement ne s'est pas vu : le dossier le dit avant sa fin, qui sinon viendrait d'un sous-agent jamais lancé.
    const launch = node.started ? [] : [this.unseen(node)];
    this.endings.push({
      // La dernière réponse n'est écrite qu'environ 100 ms après cette ligne (CLI 2.1.312) : la lire tout de suite serait trop tôt.
      id, node, since: this.now(), readAt: this.now(),
      event: (tokens) => ({
        kind: "agent-ended", text: why,
        work: bounded({ agent: node.n, ended: { status, ...(durationMs !== undefined ? { durationMs } : {}), ...(actions !== undefined ? { actions } : {}), ...tokens } }),
      }),
    });
    return [...launch, ...this.ripe(false)];
  }

  /** Les appels que l'agent voit rendre leur résultat, sans erreur : une erreur a son texte (`toEvents`), une lecture du web le sien. */
  private done(line: Record<string, unknown>): RunnerEvent[] {
    const events: RunnerEvent[] = [];
    for (const part of partsOf(line)) {
      if (part.type !== "tool_result" || part.is_error === true || typeof part.tool_use_id !== "string") continue;
      const call = this.calls.get(part.tool_use_id);
      if (!call?.said || !call.tool || (this.options.readsKept && (call.tool === "WebFetch" || call.tool === "WebSearch"))) continue;
      events.push({ kind: "done", tool: toolLabel(call.tool), text: "", work: this.answered(line, part.tool_use_id) });
    }
    return events;
  }

  /** Les jetons et le modèle d'une réponse d'un sous-agent, et les appels qu'elle fait. */
  private answer(line: Record<string, unknown>): void {
    for (const part of partsOf(line)) {
      if (part.type !== "tool_use" || typeof part.id !== "string") continue;
      const call = this.seen(line, part.id);
      if (typeof part.name === "string") call.tool = part.name;
      const model = isRecord(part.input) ? part.input.model : undefined;
      if ((part.name === "Agent" || part.name === "Task") && typeof model === "string" && model) call.model = shown(model, MAX_NAME);
    }
    const node = this.speaker(line);
    const said = isRecord(line.message) ? line.message : {};
    // Une réponse que Claude Code écrit lui-même (`<synthetic>`, une erreur de l'API) n'est d'aucun modèle.
    if (!node || typeof said.model !== "string" || said.model.startsWith("<")) return;
    node.models.add(shown(said.model, MAX_NAME));
    const tokens = tokensOf(said.usage);
    if (typeof said.id === "string" && tokens) node.answers.set(said.id, tokens);
  }

  // ------------------------------------------------------------- les jetons d'un sous-agent

  /** Les fins dont les jetons se savent : sa conversation est écrite en entier, ou elle ne le sera plus. */
  private ripe(now: boolean): RunnerEvent[] {
    const events: RunnerEvent[] = [];
    while (this.endings.length > 0) {
      const ending = this.endings[0]!;
      const at = this.now();
      const late = now || at - ending.since >= TRANSCRIPT_WAIT_MS;
      if (!late && at - ending.readAt < TRANSCRIPT_RETRY_MS) break;
      ending.readAt = at;
      const read = this.conversation(ending.id, ending.node);
      if (!read && !late && ending.node.answers.size > 0) break; // l'ordre des fins tient : les suivantes attendent aussi
      this.endings.shift();
      const { models, answers } = ending.node;
      const named = models.size > 0 && models.size <= MAX_NAMED ? { models: [...models] } : {};
      if (read) events.push(ending.event({ ...read, tokensFrom: "transcript", ...named }));
      else if (answers.size > 0) {
        // La sortie donne l'entrée et le cache de chaque réponse, jamais sa sortie : elle manque, et le dossier le dit.
        const { input, cacheRead, cacheWrite } = total([...answers.values()]);
        const tokens = { input, cacheRead, cacheWrite };
        events.push(ending.event(exact(tokens) ? { tokens, tokensFrom: "stream", ...named } : named));
      } else events.push(ending.event(named));
    }
    return events;
  }

  /**
   * La conversation du sous-agent, que Claude Code garde sur ce poste : ses jetons, sortie comprise, et combien de fois elle a
   * été résumée. Null tant qu'il y manque une réponse que la sortie a montrée : un total partiel ne se donne pas pour le total.
   */
  private conversation(id: string, node: Node): { tokens: Tokens; compactions?: number } | null {
    const file = this.transcriptOf(id);
    if (!file || node.answers.size === 0) return null;
    let text: string;
    try {
      // Aucun lien n'y mène ailleurs : le chemin réel est celui que Claude Code donne, sous son dossier.
      const real = relative(realpathSync(this.options.projects), realpathSync(file));
      if (real !== relative(this.options.projects, file)) return null;
      const stat = statSync(file);
      if (!stat.isFile() || stat.size > MAX_TRANSCRIPT) return null;
      text = readFileSync(file, "utf8");
    } catch {
      return null;
    }
    const answers = new Map<string, Tokens>();
    let compactions = 0;
    for (const raw of text.split("\n")) {
      let line: unknown;
      try {
        line = JSON.parse(raw);
      } catch {
        continue; // une ligne vide, ou que Claude Code n'a pas fini d'écrire
      }
      if (!isRecord(line)) continue;
      if (line.type === "system" && line.subtype === "compact_boundary") compactions++;
      if (line.type !== "assistant" || !isRecord(line.message)) continue;
      const { id: answer, model, usage } = line.message;
      const tokens = tokensOf(usage);
      if (typeof answer === "string" && tokens?.output !== undefined && !(typeof model === "string" && model.startsWith("<"))) answers.set(answer, tokens);
    }
    const tokens = total([...answers.values()]);
    // Une somme que le dossier ne relirait pas exactement ne se garde pas.
    if (![...node.answers.keys()].every((answer) => answers.has(answer)) || !exact(tokens)) return null;
    // Un compte hors des bornes manque, lui seul : il ne fait pas perdre la place de cette fin.
    const summed = count(compactions, MAX_NUMBER);
    return { tokens, ...(summed !== undefined ? { compactions: summed } : {}) };
  }

  /**
   * Le fichier de cette conversation : à côté de celle de la mission, que les hooks nomment. Un hook peut venir d'une commande de
   * l'agent, qui hérite de son jeton : seule se lit la conversation de la session que la sortie annonce, dans le dossier de
   * Claude Code, et il n'en sort que des nombres.
   */
  private transcriptOf(id: string): string | null {
    const session = this.transcript;
    if (!session || this.session === null || basename(session) !== `${this.session}.jsonl` || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return null;
    const inside = relative(this.options.projects, session);
    if (!inside || isAbsolute(inside) || inside.startsWith("..")) return null;
    return join(session.slice(0, -".jsonl".length), "subagents", `agent-${id}.jsonl`);
  }

  // ------------------------------------------------------------- les numéros

  /** Le sous-agent qui écrit une ligne de la sortie ; null pour l'agent principal. */
  private speaker(message: unknown): Node | null {
    if (!isRecord(message)) return null;
    if (typeof message.agent_id === "string") return this.node(message.agent_id, message.subagent_type);
    const by = message.parent_tool_use_id;
    return typeof by === "string" ? this.node(this.launched.get(by) ?? byCall(by), message.subagent_type) : null;
  }

  /** Le sous-agent que cet appel lance a un nom : s'il avait déjà un numéro, vu par son seul appel, il le garde. */
  private named(call: string, id: string): void {
    this.launched.set(call, id);
    const known = this.agents.get(byCall(call));
    if (!known || this.agents.has(id)) return;
    this.agents.delete(byCall(call));
    this.agents.set(id, known);
  }

  private node(id: string, type?: unknown): Node {
    let node = this.agents.get(id);
    if (!node) {
      node = { n: this.agents.size + 1, started: false, over: false, answers: new Map(), models: new Set() };
      this.agents.set(id, node);
    }
    if (typeof type === "string" && type) node.type = shown(type, MAX_NAME);
    return node;
  }

  /** L'appel qu'une ligne de la sortie montre, avec le sous-agent qui le fait. */
  private seen(message: unknown, id: string): Call {
    const call = this.call(id);
    call.agent = this.speaker(message)?.n;
    return call;
  }

  private call(id: string, tool?: string): Call {
    let call = this.calls.get(id);
    if (!call) {
      call = { n: this.calls.size + 1, said: false };
      this.calls.set(id, call);
    }
    if (tool) call.tool = tool;
    return call;
  }

  private placed(call: Call): WorkPlace {
    return bounded({ call: call.n, ...(call.agent !== undefined ? { agent: call.agent } : {}) });
  }
}

/**
 * Une place que TaskForce accepte. Un numéro hors de ses bornes laisse tomber la place, jamais l'événement ni son lot ; et
 * l'événement dit que sa place manque (`unplaced`), sans quoi il passerait pour l'agent principal.
 */
export function bounded(work: WorkPlace): WorkPlace {
  const fits = [work.call, work.agent, work.started?.parent].every((n) => n === undefined || (Number.isSafeInteger(n) && n >= 1 && n <= MAX_NUMBER));
  return fits ? work : { unplaced: true };
}

/** Un sous-agent que la sortie ne montre que par l'appel qui l'a lancé ; ce nom n'est celui d'aucun `task_id`. */
const byCall = (call: string): string => `launched by ${call}`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function partsOf(line: Record<string, unknown>): Array<Record<string, unknown>> {
  const content = isRecord(line.message) ? line.message.content : undefined;
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

/** Un compte que le dossier peut garder : un entier que tout JSON relit exactement, `max` au plus ; autre chose manque. */
function count(value: unknown, max = Number.MAX_SAFE_INTEGER): number | undefined {
  if (typeof value !== "number" || !(value >= 0)) return undefined;
  const whole = Math.round(value);
  return whole <= max ? whole : undefined;
}

/** Un prix en dollars, en millionièmes : la chaîne ne garde que des entiers. */
function micros(usd: unknown): number | undefined {
  return typeof usd === "number" ? count(usd * 1_000_000) : undefined;
}

/** Les jetons d'un `usage` de l'API ; rien quand il en manque un, que personne n'invente. */
function tokensOf(usage: unknown): Tokens | undefined {
  if (!isRecord(usage)) return undefined;
  const input = count(usage.input_tokens);
  const output = count(usage.output_tokens);
  const cacheRead = count(usage.cache_read_input_tokens ?? 0);
  const cacheWrite = count(usage.cache_creation_input_tokens ?? 0);
  if (input === undefined || cacheRead === undefined || cacheWrite === undefined) return undefined;
  return { input, ...(output !== undefined ? { output } : {}), cacheRead, cacheWrite };
}

function total(all: readonly Tokens[]): Tokens {
  const sum = (of: (tokens: Tokens) => number): number => all.reduce((so, tokens) => so + of(tokens), 0);
  return {
    input: sum((t) => t.input),
    ...(all.every((t) => t.output !== undefined) ? { output: sum((t) => t.output ?? 0) } : {}),
    cacheRead: sum((t) => t.cacheRead), cacheWrite: sum((t) => t.cacheWrite),
  };
}

/** Des jetons que tout JSON relit exactement. */
function exact(tokens: Tokens): boolean {
  return Object.values(tokens).every(Number.isSafeInteger);
}

/** Ce que chaque modèle a consommé, sommé sur ces parts ; rien quand l'une ne se lit pas. */
function modelsOf(parts: readonly unknown[]): MissionUsage["models"] | undefined {
  const models = new Map<string, NonNullable<MissionUsage["models"]>[number]>();
  for (const part of parts) {
    if (!isRecord(part)) return undefined;
    for (const [name, said] of Object.entries(part)) {
      if (!isRecord(said)) return undefined;
      const [input, output, cacheRead, cacheWrite] = [said.inputTokens, said.outputTokens, said.cacheReadInputTokens, said.cacheCreationInputTokens].map((n) => count(n));
      if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) return undefined;
      const model = shown(name, MAX_NAME);
      const so = models.get(model);
      const price = micros(said.costUSD);
      const apiPriceMicroUsd = price === undefined || (so && so.apiPriceMicroUsd === undefined) ? undefined : price + (so?.apiPriceMicroUsd ?? 0);
      models.set(model, {
        model, input: input + (so?.input ?? 0), output: output + (so?.output ?? 0), cacheRead: cacheRead + (so?.cacheRead ?? 0),
        cacheWrite: cacheWrite + (so?.cacheWrite ?? 0), ...(apiPriceMicroUsd !== undefined ? { apiPriceMicroUsd } : {}),
      });
    }
  }
  return [...models.values()];
}
