import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { Claim, RunnerEvent, WorkPlace } from "./api.js";
import { ApprovalServer, exactAction, TOOL_TIME, type ApprovalApi, type Caller } from "./approvals.js";
import { agentGitEnv, withoutCdpath, withoutTaskforce } from "./child-env.js";
import type { RunnerConfig } from "./config.js";
import { EventRelay, type EventSink } from "./events.js";
import { DeclaredHooksOff } from "./git-hooks.js";
import { alarmEvents, GATE_SILENT, gateSilentText, SETTINGS_CHANGED, settingsChangedText, type ConfigGuard } from "./guard.js";
import { maskSecrets, type RulesBundle } from "./harness/engine/rules-engine.js";
import type { Exposure } from "./harness/exposure.js";
import { log } from "./log.js";
import { run, type StdinChannel } from "./proc.js";
import { buildFollowUpPrompt, buildPrompt, buildReplyPrompt } from "./prompt.js";
import {
  agentInfo, describeToolInput, GateWatch, parseAgentOutput, readEvent, ReadWatcher, toEvents, toolLabel, WriteWatcher,
  type AgentOutcome,
} from "./stream.js";
import { cut } from "./text.js";
import { TREE_RULE, WorkTree } from "./work-tree.js";

export type { AgentOutcome } from "./stream.js";
export { parseAgentOutput } from "./stream.js";

/** Nom du serveur MCP vu par Claude Code : ses outils s'appellent `mcp__taskforce__<outil>`. */
const MCP_SERVER = "taskforce";

/** En-tête qui désigne le run dont l'agent emprunte la session déléguée (cf. `DeliverySessionFilter`, ADR-013). */
const DELIVERY_RUN_HEADER = "X-TaskForce-Delivery-Run";

/** Variable d'environnement qui porte le jeton du serveur local de validations, lue par le hook. */
const HOOK_TOKEN_ENV = "TF_HOOK_TOKEN";

/**
 * Mode d'exécution de l'agent :
 * - `repo` : le projet a un dépôt, l'agent travaille dans un worktree git et livre par pull request ;
 * - `repoless` : le projet n'a pas de dépôt (tâche non-code), l'agent travaille dans un dossier temporaire
 *   jetable et rend son travail dans TaskForce (commentaire markdown). Rien à pousser.
 */
export type AgentMode = "repo" | "repoless";

/**
 * Jamais permis, même validé dans l'app : le runner pousse et ouvre la pull request lui-même, après l'agent. Puis les outils
 * de Claude Code qui ne servent à rien en mission et font sortir de la copie, ou agissent sur le compte en ligne de la
 * personne. Une règle de refus passe avant le hook de validation ; un nom qu'une version de Claude Code ne connaît pas est
 * une règle qui ne vise rien. Un agent ne change pas les réglages de git : Claude Code refuse `git config`, et la porte du
 * runner aussi (approvals.ts, `GIT_SETTINGS`).
 */
export const DENIED_TOOLS = ["Bash(git push)", "Bash(git push *)", "Bash(gh)", "Bash(gh *)",
  "Bash(git config)", "Bash(git config *)", "PowerShell(git config)", "PowerShell(git config *)",
  "EnterWorktree", "ExitWorktree", "CronCreate", "CronDelete", "RemoteTrigger", "PushNotification", "SendFeedback", "SendMessage",
  "Artifact", "ClaudeDesign", "Projects", "Workflow"];

/**
 * La version de la règle par laquelle ce runner compte ce que les outils de l'agent rapportent du dehors (`STAYS_IN_COPY`) :
 * le dossier la porte dès le début, et le vérificateur ne présume une action sortie que dans un dossier qui la porte.
 */
export const OUTSIDE_RULE = 1;

/**
 * Nom de modèle sûr à poser sur une ligne de commande, ou null. Le modèle choisi à la délégation vient du
 * serveur : on n'accepte que la forme d'un identifiant (`claude-sonnet-5`, `opus`, `sonnet[1m]`).
 */
export function safeModel(model: string | null | undefined): string | null {
  return typeof model === "string" && /^[A-Za-z0-9][A-Za-z0-9._\[\]-]{0,79}$/.test(model) ? model : null;
}

/** Identifiant de session de Claude Code sûr à poser sur une ligne de commande, ou null. Il revient du serveur. */
export function safeSession(session: string | null | undefined): string | null {
  return typeof session === "string" && /^[0-9a-fA-F-]{8,64}$/.test(session) ? session : null;
}

/** Une ligne de l'entrée `stream-json` : un message de la personne. */
export function userMessage(text: string): string {
  return `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`;
}

/** Sans nouvelle de l'agent après un résultat alors qu'une correction attend, l'entrée se ferme quand même. */
const CORRECTION_GRACE_MS = 120_000;

/**
 * La conversation avec l'agent pendant la mission (R140) : le brief, puis les corrections de la personne, qu'il lit à sa
 * prochaine étape. Claude Code attend sur son entrée tant qu'elle est ouverte : elle se ferme à son résultat. Une
 * correction restée sans réponse à ce résultat ouvre un dernier tour, qui finit par le sien.
 */
export class AgentConversation {
  private unanswered = 0;
  private grace: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(private readonly stdin: StdinChannel, private readonly graceMs = CORRECTION_GRACE_MS) {}

  start(prompt: string): void {
    this.stdin.write(userMessage(prompt));
  }

  /** Vrai si le texte est parti ; faux si l'agent a déjà fini. */
  tell(text: string): boolean {
    if (this.closed) return false;
    const sent = this.stdin.write(userMessage(text));
    if (sent) this.unanswered++;
    return sent;
  }

  /** Chaque ligne de la sortie, déjà lue en JSON. */
  heard(message: unknown): void {
    if (this.grace) clearTimeout(this.grace);
    this.grace = null;
    const type = message && typeof message === "object" ? (message as { type?: unknown }).type : undefined;
    if (type === "assistant") {
      this.unanswered = 0;
    } else if (type === "result") {
      if (this.unanswered === 0) {
        this.close();
      } else {
        this.unanswered = 0;
        this.grace = setTimeout(() => this.close(), this.graceMs);
        this.grace.unref();
      }
    }
  }

  close(): void {
    if (this.grace) clearTimeout(this.grace);
    this.grace = null;
    this.closed = true;
    this.stdin.end();
  }
}

/** Arguments de `claude -p`. Exporté pour les tests : c'est la frontière de sécurité de l'exécution locale. */
export function agentArgs(config: RunnerConfig, claim: Claim, mcpConfigPath: string, settingsPath: string, resume: string | null = null): string[] {
  const args = [
    "-p",
    // Suivi en direct : une ligne JSON par message, relayée à la chronologie du run dans TaskForce.
    "--output-format", "stream-json",
    "--verbose",
    // Le brief et les corrections de la personne passent par l'entrée, jamais par la ligne de commande (R140).
    "--input-format", "stream-json",
    // Les règles de la mission jugent chaque action (hook PreToolUse du fichier --settings). Une action qu'elles
    // demandent attend, dans ce même hook, la décision de la personne qui a délégué ; sans décision, refus.
    "--permission-mode", "manual",
    "--permission-prompts", "none",
    "--disallowedTools", DENIED_TOOLS.join(","),
    "--mcp-config", mcpConfigPath,
    "--strict-mcp-config",
    // Seuls les réglages du runner (--settings) et ceux que l'organisation gère sont lus : ni ceux du dépôt cloné (en -p,
    // Claude Code charge sinon `.claude/settings*.json` du dépôt sans demander, et un dépôt piégé pourrait y déclarer des
    // hooks ou rediriger l'URL de l'API), ni ceux de la personne : ses skills, ses agents et ses plugins font tourner des
    // commandes hors de la porte, et le garde ne les voit pas (R159, revue de la porte, B1). Vérifié sur la CLI 2.1.312,
    // avec la connexion par abonnement : la session part, sans aucune de ces sources ; les hooks du runner tiennent.
    "--setting-sources", "",
    // Aucun skill ni aucune commande, pas même ceux livrés avec Claude Code.
    "--disable-slash-commands",
    "--settings", settingsPath,
    "--max-turns", String(config.agent.maxTurns),
  ];
  // Rien n'est autorisé d'avance, sauf ce que la personne ajoute sur son poste : une autorisation d'avance passerait
  // outre une règle qui demande (une règle qui refuse la bloque toujours).
  const extra = config.agent.extraAllowedTools;
  if (extra.length > 0) args.push("--allowedTools", extra.join(","));
  const model = safeModel(config.agent.model) ?? safeModel(claim.model);
  if (model) args.push("--model", model);
  // Une reprise continue la conversation de l'agent : il sait déjà ce qu'il a fait et pourquoi (R139).
  const session = safeSession(resume);
  if (session) args.push("--resume", session);
  return args;
}

/**
 * Environnement de l'agent. Par défaut (`auth: "subscription"`) la clé API ambiante est RETIRÉE : sinon
 * Claude Code la préfère au login de l'abonnement, et la facture part sur le compte API sans prévenir.
 */
export function agentEnv(
  config: RunnerConfig, base: NodeJS.ProcessEnv = process.env, hookToken?: string, hooksOff?: string, taskList?: string, tree = false,
): NodeJS.ProcessEnv {
  // Rien du runner ne descend dans le processus de l'agent : ni ses identifiants machine, ni son dossier, ni son adresse,
  // ni le dossier de l'alerte de la porte (R159, L9). Son git ne lance pas les hooks du dépôt (README, « Git hooks »), et
  // ses `cd` partent du dossier où il est.
  const env: NodeJS.ProcessEnv = agentGitEnv(withoutCdpath(withoutTaskforce(base)), hooksOff);
  if (config.agent.auth === "subscription") {
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
  } else if (!env.ANTHROPIC_API_KEY) {
    throw new Error('agent.auth is "api-key" but ANTHROPIC_API_KEY is not set in the environment');
  }
  if (hookToken) env[HOOK_TOKEN_ENV] = hookToken;
  else delete env[HOOK_TOKEN_ENV];
  // La liste de tâches de l'agent est celle de la mission ({@link taskListId}) : jamais celle que la personne partage entre
  // ses sessions, ni celle d'une équipe d'agents.
  delete env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;
  if (taskList) env.CLAUDE_CODE_TASK_LIST_ID = taskList;
  else delete env.CLAUDE_CODE_TASK_LIST_ID;
  // Pour l'arbre du travail, la sortie montre aussi ce que disent et font les sous-agents, à toute profondeur (2.1.219).
  if (tree) env.CLAUDE_CODE_FORWARD_SUBAGENT_TEXT = "1";
  return env;
}

/** La liste de tâches d'une mission : une par run, et par dossier du runner, deux runners d'un même poste comptant chacun. */
export function taskListId(home: string, runId: number): string {
  return `taskforce-${createHash("sha256").update(home).digest("hex").slice(0, 12)}-run-${runId}`;
}

/** Serveur MCP de l'instance pour ce run : HTTP, jeton de session déléguée, en-tête du run. */
export function mcpConfig(config: RunnerConfig, claim: Claim, sessionToken: string): Record<string, unknown> {
  return {
    mcpServers: {
      [MCP_SERVER]: {
        type: "http",
        url: `${config.apiUrl}/workspaces/${encodeURIComponent(claim.workspaceSlug)}/mcp`,
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          [DELIVERY_RUN_HEADER]: String(claim.runId),
        },
      },
    },
  };
}

/** Délai d'un hook `ConfigChange`, en secondes : le serveur local répond tout de suite. */
const CONFIG_CHANGE_TIMEOUT_S = 30;
/** Délai d'un hook qui lit la réponse d'un outil, en secondes : le serveur local répond tout de suite. */
const READ_TIMEOUT_S = 30;

/**
 * Réglages imposés à la session : pas d'attribution (sauf choix contraire), des hooks vers le serveur local du runner
 * (les règles avant chaque action, avec la décision humaine pour ce qu'elles demandent ; en secours, ce que Claude Code
 * demande encore ; les réglages de la personne qui changent en cours de route ; la réponse de chaque outil du serveur MCP
 * de TaskForce, qui dit ce qu'elle rend du dehors), et ce qui pourrait faire taire ces hooks, figé. Le délai des deux premiers dépasse l'attente du serveur : c'est le serveur qui répond « refusé ».
 *
 * Ce fichier passe au-dessus des réglages de la personne et ne change plus une fois la session partie (vérifié sur la
 * CLI 2.1.312) : une clé posée ici tient toute la mission. Les listes, elles, s'ajoutent à celles des autres fichiers.
 */
export function agentSettings(
  config: RunnerConfig, hookUrl: string, preToolUseUrl: string, configChangeUrl: string, tree = false,
): Record<string, unknown> {
  // Garde fermée : un serveur local injoignable bloque l'action au lieu de la laisser passer (onFailure, 2.1.295).
  const gate = (url: string, timeout: number) => ({
    type: "http",
    url,
    headers: { Authorization: `Bearer $${HOOK_TOKEN_ENV}` },
    allowedEnvVars: [HOOK_TOKEN_ENV],
    timeout,
    onFailure: "block",
  });
  const wait = config.agent.approvalTimeoutMinutes * 60 + 60;
  const readUrl = new URL("/post-tool-use", preToolUseUrl).href;
  // Le temps de chaque outil, pour l'arbre du travail : ce hook ne garde rien, une action va jusqu'au bout sans lui.
  const times = tree
    ? [{ matcher: ".*", hooks: [{ ...gate(new URL(TOOL_TIME, preToolUseUrl).href, READ_TIMEOUT_S), onFailure: "continue" }] }] : [];
  return {
    // Les deux clés, l'ancienne et la nouvelle, pour couvrir les versions de Claude Code.
    ...(config.agent.attribution ? {} : { includeCoAuthoredBy: false, attribution: { commit: "", pr: "" } }),
    // Les hooks restent allumés, quoi que disent les autres réglages.
    disableAllHooks: false,
    // L'adresse et la variable de nos hooks restent permises. Une liste posée ici en fait une liste fermée pour la
    // mission : les hooks HTTP de la personne vers d'autres adresses n'y tournent que si ses réglages les permettent.
    allowedHttpHookUrls: [`${new URL(preToolUseUrl).origin}/*`],
    httpHookAllowedEnvVars: [HOOK_TOKEN_ENV],
    // Ni le mode sans échec ni le mode minimal (`--bare`), qui partent sans hooks. Une mention `@fichier` reste du texte :
    // l'agent ouvre le fichier avec ses outils, par la porte. Et la mission part sans les notes de Claude Code.
    env: { CLAUDE_CODE_SAFE_MODE: "0", CLAUDE_CODE_SIMPLE: "0", CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
    hooks: {
      // Avant CHAQUE action, autorisée d'avance ou non : les règles de la mission, jugées sur place, et la personne pour
      // ce qu'elles demandent.
      PreToolUse: [{ matcher: ".*", hooks: [gate(preToolUseUrl, wait)] }],
      PermissionRequest: [{ matcher: ".*", hooks: [gate(hookUrl, wait)] }],
      // La mission garde les réglages de la personne avec lesquels elle est partie (guard.ts).
      ConfigChange: [{ matcher: "user_settings", hooks: [gate(configChangeUrl, CONFIG_CHANGE_TIMEOUT_S)] }],
      // Ce que rend un outil du serveur MCP de TaskForce, lu avant la suite : ce qu'il dit avoir rendu du dehors (V142).
      // Sans réponse, l'appel compte comme un texte du dehors.
      PostToolUse: [{ matcher: `mcp__${MCP_SERVER}__.*`, hooks: [gate(readUrl, READ_TIMEOUT_S)] }, ...times],
      PostToolUseFailure: [{ matcher: `mcp__${MCP_SERVER}__.*`, hooks: [gate(readUrl, READ_TIMEOUT_S)] }, ...times],
    },
  };
}

export interface AgentRunOptions {
  mode: AgentMode;
  /** Les règles de la mission, déjà vérifiées par leur empreinte. */
  rules: RulesBundle;
  /** Ce que la mission a en main pour le socle (R158) : partagé avec les sorties qui suivent le travail de l'agent. */
  exposure?: Exposure;
  /** Nom de la branche git (mode `repo`) ; absent en mode `repoless`. */
  branch?: string;
  /** Arrêt du runner : Claude Code est arrêté tout de suite, le run finit en échec. */
  signal?: AbortSignal;
  /** Un outil qui a pu écrire vient de finir : le relevé des changements repart (R139). */
  onWrite?: () => void;
  /** Le moyen de parler à l'agent pendant son travail, le temps qu'il tourne (R140). */
  onConversation?: (tell: ((text: string) => boolean) | null) => void;
  /**
   * La chronologie de la mission, numérotée d'un bout à l'autre du run (TF-J2-7) : le runner la tient, l'agent y ajoute.
   * Absente, l'agent a la sienne, fermée à sa fin.
   */
  relay?: EventRelay;
  /** Où garder la session brute de l'agent sur ce poste ; le dossier la référence par son empreinte (R212). */
  sessionFile?: string;
  /**
   * Ce qui tient la porte du côté de Claude Code, relevé au début de la mission (guard.ts) : un changement des réglages
   * de la personne en cours de route n'arrête la mission que s'il touche la porte. Absent : tout changement l'arrête.
   */
  guard?: ConfigGuard;
}

/** Le plus long brief que le dossier garde à côté de sa chaîne. */
const MAX_BRIEF = 200_000;

/**
 * Le brief tel qu'il entre au dossier, son texte à côté de la chaîne : chaque secret masqué, puis coupé (R159 de #565, L3).
 * Une personne a pu coller un jeton dans l'issue : l'agent reçoit le brief tel quel, le dossier le garde sans lui.
 */
export function briefEvent(prompt: string): RunnerEvent {
  return { kind: "brief", text: "The brief given to Claude Code", body: cut(maskSecrets(prompt), MAX_BRIEF) };
}

/**
 * Ce que le dossier garde d'une action que le runner n'a pas su juger, et qu'il a donc refusée : une décision sans règle ni
 * faits, que le vérificateur compte parmi celles qu'il ne rejuge pas.
 */
export function unjudgedEvent(tool: string, work?: WorkPlace): RunnerEvent {
  return {
    kind: "decision", tool: toolLabel(tool), text: "The runner could not judge this action, so it refused it.", effect: "deny",
    ...(work ? { work } : {}),
  };
}

/** Une étape de l'agent que la chronologie n'a pas su dire : elle y laisse sa marque. */
export const STEP_NOT_SHOWN: RunnerEvent = { kind: "error", text: "The runner could not read one step of Claude Code, so it is not shown here." };

/**
 * Ce qu'une ligne de la sortie de l'agent ajoute : à la chronologie ce que `shown` en dit, puis au dossier les lectures du
 * web qu'elle achève (`read`, absent pour un serveur qui ne les connaît pas). Une ligne que la chronologie ne sait pas dire
 * n'arrête pas la mission, et n'empêche pas sa lecture d'entrer au dossier : chacune a son essai (R159 de #570, second
 * tour). Ce qui manque y laisse sa marque. `tree` : ce qu'elle ajoute à l'arbre du travail, de même.
 */
export function recordLine(
  relay: Pick<EventRelay, "push">, shown: () => RunnerEvent[], read: (() => RunnerEvent[]) | null, tree: (() => RunnerEvent[]) | null = null,
): void {
  try {
    relay.push(shown());
  } catch (e) {
    log.error(`One step of Claude Code is not in the timeline: ${(e as Error).name}`);
    relay.push([STEP_NOT_SHOWN]);
  }
  for (const [what, more] of [["One reading of the web by Claude Code", read], ["One step of the work tree", tree]] as const) {
    if (!more) continue;
    try {
      relay.push(more());
    } catch (e) {
      log.error(`${what} is not in the record: ${(e as Error).name}`);
      relay.push([STEP_NOT_SHOWN]);
    }
  }
}

const truthy = (value: string | undefined): boolean => value !== undefined && /^(1|true|yes|on)$/i.test(value.trim());

/**
 * Qui sert le modèle, lu dans l'environnement que Claude Code reçoit (R159, L5) : Amazon Bedrock, Google Vertex, une
 * autre adresse que celle d'Anthropic (une passerelle, un modèle local : son adresse n'entre pas au dossier), ou
 * Anthropic.
 */
export function providerOf(env: NodeJS.ProcessEnv): string {
  if (truthy(env.CLAUDE_CODE_USE_BEDROCK)) return "amazon-bedrock";
  if (truthy(env.CLAUDE_CODE_USE_VERTEX)) return "google-vertex";
  const base = env.ANTHROPIC_BASE_URL?.trim();
  if (base) {
    try {
      if (new URL(base).hostname !== "api.anthropic.com") return "another-endpoint";
    } catch {
      return "another-endpoint";
    }
  }
  return "anthropic";
}

/**
 * Le dossier des réglages gérés par l'organisation, que Claude Code lit toujours, selon le système (R159 de #551,
 * troisième tour, c-a), d'après https://code.claude.com/docs/en/managed-settings : `managed-settings.json` et les
 * `*.json` de `managed-settings.d/` à côté. Sous Windows, Claude Code ne lit plus l'ancien chemin sous `ProgramData`.
 */
export function managedSettingsDir(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode";
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode";
  return "/etc/claude-code";
}

/**
 * Ce que le runner ne lit pas des réglages gérés, et que le dossier dit (c-a) : les réglages poussés par le serveur
 * d'Anthropic, et ceux du système, le registre de Windows ou le profil géré de macOS.
 */
export function providerUnread(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "win32") return ["windows-registry", "server-managed-settings"];
  if (platform === "darwin") return ["macos-managed-preferences", "server-managed-settings"];
  return ["server-managed-settings"];
}

/** L'`env` d'un fichier de réglages de Claude Code ; vide s'il manque ou ne se lit pas. */
function settingsEnv(path: string): Record<string, string> {
  try {
    const env = (JSON.parse(readFileSync(path, "utf8")) as { env?: unknown }).env;
    if (!env || typeof env !== "object" || Array.isArray(env)) return {};
    return Object.fromEntries(Object.entries(env as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

/**
 * L'`env` des réglages gérés, comme Claude Code le fusionne : `managed-settings.json` d'abord, puis chaque `*.json` de
 * `managed-settings.d/` par ordre alphabétique, les fichiers cachés écartés ; variable par variable, le dernier l'emporte.
 */
function managedEnv(dir: string): Record<string, string> {
  let dropIns: string[] = [];
  try {
    dropIns = readdirSync(join(dir, "managed-settings.d")).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort();
  } catch {
    dropIns = [];
  }
  return Object.assign({}, settingsEnv(join(dir, "managed-settings.json")),
    ...dropIns.map((name) => settingsEnv(join(dir, "managed-settings.d", name))));
}

/**
 * L'environnement qui choisit le fournisseur au lancement de Claude Code (R159, second tour, L-c) : celui que le runner
 * lui passe, puis l'`env` des réglages de l'organisation, qui l'emporte. Ni ceux du dépôt ni ceux de la personne n'y
 * sont : le runner lance Claude Code avec `--setting-sources ""` (voir {@link agentArgs}), qui ne les lit pas (R159, revue
 * de la porte, B1). Le dossier dit que c'est la configuration du lancement.
 */
export function launchEnv(env: NodeJS.ProcessEnv, managed: string = managedSettingsDir()): NodeJS.ProcessEnv {
  return { ...env, ...managedEnv(managed) };
}

/** Le modèle qui a réellement répondu, tel qu'une réponse de l'agent le nomme ; null pour les autres lignes. */
export function servedModel(message: unknown): string | null {
  if (!message || typeof message !== "object") return null;
  const line = message as { type?: unknown; message?: { model?: unknown } };
  const model = line.type === "assistant" ? line.message?.model : undefined;
  return typeof model === "string" && model.trim() && !model.startsWith("<") ? model.trim().slice(0, 120) : null;
}

/**
 * Le dernier mot du runner sur l'agent : sa version, le modèle de la configuration, ceux que les réponses ont nommés, le
 * premier d'entre eux comme modèle de la mission, et qui l'a servi. Le dernier événement `agent` fait l'en-tête du dossier.
 */
export function agentEvent(info: { version?: string; model?: string; session?: string }, served: readonly string[],
  provider: string, tree = false): RunnerEvent {
  const model = served[0] ?? info.model;
  return {
    kind: "agent",
    text: `Claude Code ${info.version ?? ""} with ${model ?? "its default model"}`.replace(/\s+/g, " "),
    agent: {
      outsideRule: OUTSIDE_RULE,
      ...(tree ? { treeRule: TREE_RULE } : {}),
      ...(info.version ? { version: info.version } : {}),
      ...(model ? { model } : {}),
      ...(info.model ? { configured: info.model } : {}),
      served: [...served],
      ...(info.session ? { session: info.session } : {}),
      provider,
      // Le fournisseur tel que la configuration le disait au lancement (R159, second tour, L-c), et ce qui n'en est pas
      // lu : le registre ou le profil géré du système, les réglages du serveur (troisième tour, c-a).
      providerFrom: "launch-configuration",
      providerUnread: providerUnread(),
    },
  };
}

/**
 * La session brute de l'agent telle que le runner la lit (sa sortie `stream-json`, ligne à ligne) : gardée sur ce poste,
 * à part, et référencée au dossier par son empreinte (R212). Elle sert à l'enquête, pas à la lecture.
 */
export class SessionRecord {
  private readonly hash = createHash("sha256");
  private bytes = 0;

  constructor(private readonly file?: string) {
    if (file) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "", { encoding: "utf8", mode: 0o600 });
    }
  }

  line(text: string): void {
    const data = `${text}\n`;
    this.hash.update(data, "utf8");
    this.bytes += Buffer.byteLength(data, "utf8");
    if (this.file) {
      try {
        appendFileSync(this.file, data, "utf8");
      } catch {
        // le disque plein ne coûte pas la mission : l'empreinte dit encore ce qui a été lu
      }
    }
  }

  digest(): { sha256: string; bytes: number } {
    return { sha256: `sha256:${this.hash.copy().digest("hex")}`, bytes: this.bytes };
  }
}

/**
 * Lance Claude Code sans interface dans le dossier de travail (worktree git en mode `repo`, dossier
 * temporaire jetable en mode `repoless`), branché sur le serveur MCP de l'instance avec la session déléguée du run.
 *
 * Le jeton de session est de COURTE durée (jamais le secret du runner) et ne vaut que dans le périmètre de ce
 * run. Les fichiers qui le portent vivent hors du dossier de travail et sont supprimés à la fin.
 */
export async function runAgent(
  config: RunnerConfig, claim: Claim, workDir: string, sessionToken: string, opts: AgentRunOptions,
  api: ApprovalApi & EventSink,
): Promise<AgentOutcome> {
  const tmp = join(config.home, "tmp");
  mkdirSync(tmp, { recursive: true });
  const mcpConfigPath = join(tmp, `run-${claim.runId}-mcp.json`);
  const settingsPath = join(tmp, `run-${claim.runId}-settings.json`);
  // Les hooks que les réglages de git déclarent : relus avant chaque départ de l'agent, puis après chaque outil qui a pu écrire.
  const gitHooks = new DeclaredHooksOff(join(tmp, `run-${claim.runId}-hooks.gitconfig`), workDir);
  const { onWrite } = opts;
  opts = { ...opts, onWrite: () => { onWrite?.(); void gitHooks.update(); } };

  const relay = opts.relay ?? new EventRelay(api, claim.runId);
  // L'arbre du travail (contracts/README.md, « The work tree ») : seulement pour un serveur qui dit le garder.
  const tree = claim.keepsWorkTree === true
    ? new WorkTree({ projects: join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects"), readsKept: Boolean(claim.sources) })
    : null;
  // La porte cède (une action qui ne passe pas par elle, des réglages qui la touchent) : Claude Code s'arrête tout de
  // suite, le dossier de preuve garde la décision du runner, et le run finit en échec avec la raison.
  const stopped = new AbortController();
  let alarm: string | null = null;
  const raise = (rule: string, text: string, tool?: string): void => {
    if (alarm !== null) return;
    alarm = text;
    log.error(text);
    relay.push(alarmEvents(rule, text, tool));
    stopped.abort();
  };
  // La mission s'arrête, ou la porte cède : Claude Code s'arrête, et le hook refuse toute action d'ici là.
  const signal = opts.signal ? AbortSignal.any([opts.signal, stopped.signal]) : stopped.signal;
  const approvals = new ApprovalServer(api, claim.runId, workDir, {
    waitMs: config.agent.approvalTimeoutMinutes * 60_000,
    // La mission s'arrête, ou la porte cède : le hook refuse toute action avant même que Claude Code ne s'arrête (R159,
    // troisième tour, c-c ; revue de la porte, M2 b).
    stopped: signal,
    rules: opts.rules,
    exposure: opts.exposure,
    // Les sources fournies de la mission : une page lue dit si une personne l'a donnée (ADR-032).
    ...(claim.sources ? { sources: claim.sources } : {}),
    // Sa propre issue : la coche d'une ligne de sa checklist n'envoie rien hors de TaskForce (B2a).
    missionIssue: claim.issueId,
    allowedInAdvance: config.agent.extraAllowedTools,
    // Au-delà de ce nombre de changements dans TaskForce sur la mission, chacun se demande (R110).
    maxTaskForceChanges: config.agent.maxTaskForceChanges,
    // Chaque décision des règles va au dossier de preuve de la mission (le serveur ne l'affiche pas dans la chronologie),
    // avec les faits jugés et l'action exacte : un tiers la rejuge avec le paquet exporté (TF-J2-7).
    onDecision: (tool, d, input, facts, cwd, work) => {
      log.info(`Rule decision: ${tool} ${d.effect}${d.rule ? ` (${d.rule.id})` : ""}`);
      relay.push([{
        kind: "decision", tool: toolLabel(tool), text: describeToolInput(tool, input, workDir, cwd) || "(no details)",
        effect: d.effect, ...(d.rule ? { rule: d.rule.id } : {}),
        ...(facts.length > 0 ? { facts } : {}), ...exactAction(tool, input, workDir), ...(work ? { work } : {}),
      }]);
    },
    onUnjudged: (tool, work) => relay.push([unjudgedEvent(tool, work)]),
    ...(tree ? {
      place: (caller: Caller) => tree.judged(caller),
      onToolTime: (id: string, durationMs: number) => tree.took(id, durationMs),
      onTranscript: (path: string) => tree.keptIn(path),
    } : {}),
    // Ce qu'une commande sortie de la copie rapporte compte dès que l'agent le reçoit ; le dossier dit quand (`output`).
    keepsOutputs: claim.keepsCommandOutputs === true,
    onOutput: (tool, input, seen, work) => relay.push([{
      kind: "output", tool: toolLabel(tool),
      text: seen ? "The agent got the output of a command that left the copy." : "The output of a command that left the copy was not seen in time: it counts as received.",
      ...exactAction(tool, input, workDir), ...(work ? { work } : {}),
    }]),
    beforeAsk: () => relay.flush(),
    // Déjà autorisée pour toute la mission (R46) : la décision de la personne s'applique encore, et le dossier le garde.
    onMissionAllowed: (tool, scope, input, cwd, work) => {
      const rule = `allowed for this mission (${scope})`;
      relay.push([{
        kind: "decision", tool: toolLabel(tool), text: describeToolInput(tool, input, workDir, cwd) || "(no details)",
        effect: "allow", rule: rule.length > 80 ? `${rule.slice(0, 78)}.)` : rule, ...exactAction(tool, input, workDir),
        ...(work ? { work } : {}),
      }]);
    },
    // Le changement n'est jamais appliqué à la session ; il n'arrête la mission que s'il touche la porte.
    onConfigChange: () => {
      const keys = opts.guard ? opts.guard.userChanges() : ["settings.json"];
      if (keys.length > 0) raise(SETTINGS_CHANGED, settingsChangedText(keys));
      else log.info("Nothing in that change touches the rules: the mission goes on with the settings it started with.");
    },
  });

  const prompt = opts.mode === "repoless" ? buildReplyPrompt(claim)
    : claim.followUp ? buildFollowUpPrompt(claim, opts.branch ?? "", claim.followUp.comments)
    : buildPrompt(claim, opts.branch ?? "");
  const session = new SessionRecord(opts.sessionFile);
  // agentEnv ne touche pas à ce qui choisit le fournisseur (Bedrock, Vertex, l'adresse de l'API) : il se lit ici, avec
  // les réglages que Claude Code charge au lancement (R159, second tour, L-c).
  const provider = providerOf(launchEnv(process.env));
  // Ce que Claude Code dit de lui au démarrage, et chaque modèle que ses réponses nomment (R159, L5).
  let started: { version?: string; model?: string; session?: string } | null = null;
  const served: string[] = [];

  // Ce que l'agent lit sur le web, gardé au dossier à chaque résultat (ADR-032) : seulement pour un serveur qui le connaît,
  // c'est-à-dire qui donne les sources de la mission ; un serveur plus ancien refuserait tout le lot.
  const reads = claim.sources ? new ReadWatcher(claim.sources) : null;

  /** Ce qu'une ligne de l'agent ajoute à la chronologie, puis au dossier ce qu'elle achève de lectures du web. */
  const timeline = (message: unknown): void => recordLine(relay, () => {
    // L'agent réellement lancé, tel qu'il se présente : sa version, son modèle, sa session (R198) ; puis chaque
    // modèle qui a réellement répondu.
    const info = agentInfo(message);
    if (info) {
      started = { ...(started ?? {}), ...info };
      relay.push([agentEvent(started, served, provider, tree !== null)]);
    }
    const model = servedModel(message);
    if (model && !served.includes(model)) served.push(model);
    return toEvents(message, workDir, tree ?? undefined);
  }, reads ? () => reads.reads(message).map((entry) => readEvent(entry, tree?.answered(message, entry.id))) : null,
  tree ? () => tree.read(message) : null);

  /** Le temps que Claude Code a tourné, et s'il a repris une session, pour ce que la mission a consommé. */
  let ranMs = 0;
  let resumes = false;

  /** Un passage de l'agent ; `resume` : la session à continuer. */
  const attempt = async (resume: string | null): Promise<AgentOutcome> => {
    let conversation: AgentConversation | null = null;
    const watcher = new WriteWatcher();
    const gate = new GateWatch();
    const from = performance.now();
    try {
      const result = await run(config.agent.command, agentArgs(config, claim, mcpConfigPath, settingsPath, resume), {
        cwd: workDir,
        env: agentEnv(config, process.env, approvals.token, await gitHooks.update(), taskListId(config.home, claim.runId), tree !== null),
        timeoutMs: config.agent.timeoutMinutes * 60_000,
        signal,
        onStdin: (stdin) => {
          conversation = new AgentConversation(stdin);
          conversation.start(prompt);
          opts.onConversation?.((text) => conversation?.tell(text) ?? false);
        },
        onStdoutLine: (line) => {
          session.line(line);
          let message: unknown;
          try {
            message = JSON.parse(line);
          } catch {
            return; // ligne non JSON (avertissement de la CLI) : rien pour la chronologie
          }
          // La porte d'abord, sans rien devant elle : une action qui a tourné sans passer par elle arrête la mission, que la
          // chronologie sache dire cette ligne ou non.
          const bypass = gate.check(message, (id) => approvals.passedGate(id));
          approvals.streamed(message);
          timeline(message);
          if (bypass) raise(GATE_SILENT, gateSilentText(toolLabel(bypass.tool)), toolLabel(bypass.tool));
          if (watcher.wrote(message)) opts.onWrite?.();
          (conversation as AgentConversation | null)?.heard(message);
        },
      });
      if (alarm !== null) return { ok: false, text: alarm, costUsd: null, turns: null, alarm: true };
      if (result.aborted) {
        return { ok: false, text: "The runner stopped while Claude Code was working (TaskForce was closed). Delegate the task again.", costUsd: null, turns: null };
      }
      if (result.timedOut) {
        return { ok: false, text: `The agent was stopped after ${config.agent.timeoutMinutes} min (timeout).`, costUsd: null, turns: null };
      }
      ranMs += performance.now() - from;
      resumes = resume !== null;
      const outcome = parseAgentOutput(result.code, result.stdout, result.stderr);
      // Arrêté en route, Claude Code n'a pas fini ses comptes : rien ne s'en dit. Ici il a rendu son dernier résultat.
      const usage = tree?.usage(ranMs, resumes);
      return usage ? { ...outcome, usage } : outcome;
    } finally {
      opts.onConversation?.(null);
      (conversation as AgentConversation | null)?.close();
    }
  };

  // À partir d'ici, tout ce qui s'ouvre se referme, quoi qu'il arrive : le serveur de la porte, et les fichiers, dont l'un porte
  // le jeton de la mission.
  try {
    const hookUrl = await approvals.start();
    writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig(config, claim, sessionToken)), { encoding: "utf8", mode: 0o600 });
    writeFileSync(settingsPath, JSON.stringify(agentSettings(config, hookUrl, approvals.preToolUseUrl, approvals.configChangeUrl, tree !== null)),
      { encoding: "utf8", mode: 0o600 });
    // Le brief tel qu'il part à l'agent entre au dossier par son empreinte, son texte à côté de la chaîne (R198) ; trop
    // long, il est coupé entre deux caractères, et la coupe se dit (R159, L4).
    relay.push([briefEvent(prompt)]);
    const resumed = claim.followUp?.sessionId ?? null;
    let outcome = await attempt(resumed);
    if (resumed && outcome.sessionLost && !outcome.alarm) {
      // Le brief d'une reprise se suffit à lui-même : l'agent repart de lui, sans sa conversation d'avant.
      log.warn("The agent's session is no longer on this computer: it starts again from the comments alone.");
      outcome = await attempt(null);
    }
    if (!started && served.length === 0) {
      log.warn("Claude Code did not say which model it ran: the evidence will say so.");
    } else {
      // Le dernier mot sur l'agent : le modèle que ses réponses ont nommé, plus seulement celui de sa configuration.
      relay.push([agentEvent(started ?? {}, served, provider, tree !== null)]);
    }
    return { ...outcome, session: { ...(outcome.sessionId ? { id: outcome.sessionId } : {}), ...session.digest() } };
  } finally {
    // Ce que l'agent a reçu sans que la sortie le montre compte avant les sorties de la mission.
    approvals.settle();
    if (tree) recordLine(relay, () => [], null, () => tree.settle());
    // La chronologie du runner continue après l'agent (les sorties, les tests) : il la ferme lui-même.
    const done = opts.relay ? relay.flush() : relay.close();
    await done.catch((e: unknown) => log.warn(`Live timeline: ${(e as Error).message}`));
    await approvals.stop();
    rmSync(mcpConfigPath, { force: true });
    rmSync(settingsPath, { force: true });
    await gitHooks.close();
  }
}
