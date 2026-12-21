import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

import type { RunnerEvent } from "./api.js";
import { run } from "./proc.js";

/**
 * Ce qui tient la porte du côté de Claude Code, surveillé le temps d'une mission (spécification de la v2, §7.1).
 *
 * Le runner fige dans ses propres réglages (`--settings`, agent.ts) ce qui pourrait faire taire ses hooks. Restent deux
 * sources qu'il ne commande pas, lues ici avant la mission, avant l'agent, après lui et après les tests du projet :
 * - les réglages de la personne (`~/.claude/settings.json`), pour les clés qui touchent aux hooks, aux permissions, à
 *   l'environnement ou aux commandes que Claude Code lance lui-même ;
 * - sous Windows, la politique de Claude Code dans le registre de l'utilisateur, que Claude Code lit comme des réglages
 *   gérés quand aucune politique d'administrateur n'existe : elle passe au-dessus des réglages du runner.
 */

/** Les clés qui touchent la porte, ou qui font lancer une commande à Claude Code hors d'elle. */
export const GATE_KEYS: readonly string[] = [
  "disableAllHooks", "allowManagedHooksOnly", "hooks", "allowedHttpHookUrls", "httpHookAllowedEnvVars", "permissions",
  "env", "apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "otelHeadersHelper", "statusLine", "fileSuggestion",
  "enabledPlugins", "extraKnownMarketplaces", "agent", "sandbox",
  // D'autres réglages qui font lancer une commande à Claude Code (R159, revue de la porte, L1).
  "proxyAuthHelper", "gcpAuthRefresh", "subagentStatusLine",
];

/** La politique de Claude Code dans le registre de l'utilisateur (Windows), valeur `Settings`. */
export const POLICY_KEY = "HKCU\\SOFTWARE\\Policies\\ClaudeCode";

/** Les règles du runner au nom desquelles une mission s'arrête : elles se lisent dans le dossier de preuve. */
export const GATE_SILENT = "runner:gate-silent";
export const SETTINGS_CHANGED = "runner:settings-changed";
export const POLICY_CHANGED = "runner:policy-changed";

/** Marque d'un fichier de réglages présent mais illisible : Claude Code l'ignore alors en entier. */
const UNREADABLE = "(unreadable)";

/** Lance une commande ; remplaçable dans les tests. */
type Exec = typeof run;

/** Le fichier des réglages de la personne, là où Claude Code le lit. */
export function userSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json");
}

/** Un chemin dit à la personne : sous son dossier personnel, à partir de `~`. */
export function homeRelative(path: string, home: string = homedir()): string {
  const rel = relative(home, path);
  const inside = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  return (inside ? `~/${rel}` : path).split("\\").join("/");
}

/** Une valeur sous une forme comparable : les clés d'un objet dans l'ordre, la mise en page ignorée. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Les clés de la porte d'un objet de réglages, chacune sous une forme comparable. */
export function gateValues(settings: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return out;
  for (const key of GATE_KEYS) {
    if (Object.hasOwn(settings, key)) out[key] = stable((settings as Record<string, unknown>)[key]);
  }
  return out;
}

/** Les clés de la porte des réglages de la personne ; un fichier absent n'en a aucune, un fichier illisible en a une à part. */
export function readUserSettings(path: string = userSettingsPath()): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? {} : { "settings.json": UNREADABLE };
  }
  try {
    return gateValues(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    return { "settings.json": UNREADABLE };
  }
}

/**
 * La valeur `Settings` de la politique du registre, telle que `reg query` la donne ; null sans politique, ou hors de
 * Windows. `reg` ne lance aucun shell.
 */
export async function readPolicy(exec: Exec = run, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform !== "win32") return null;
  const out = await exec("reg", ["query", POLICY_KEY, "/v", "Settings"], { timeoutMs: 10_000 }).catch(() => null);
  if (!out || out.code !== 0) return null;
  const match = /^\s*Settings\s+REG_(?:EXPAND_)?SZ[ \t]*(.*)$/m.exec(out.stdout);
  return match ? (match[1] ?? "").trim() : null;
}

/** Les clés de la porte que pose la politique du registre ; une valeur illisible compte, Claude Code en ferait autre chose. */
export function policyGateKeys(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    return Object.keys(gateValues(JSON.parse(raw)));
  } catch {
    return [`Settings ${UNREADABLE}`];
  }
}

/** Les clés dont la valeur diffère entre deux relevés, ou qui n'existent que dans l'un. */
export function changedKeys(before: Record<string, string>, after: Record<string, string>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]).sort();
}

const CHECK_BEFORE = "before delegating again";

/** Comment accepter un changement qu'on a fait soi-même (N1, revue de #571) : l'alerte tombe, les missions repartent. */
export const ACCEPT = "If you made this change yourself, run `npm run accept-settings` in the runner's folder.";

/** La porte a cédé pendant une action : Claude Code a voulu la lancer sans la faire juger. */
export function gateSilentText(tool: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const where = platform === "win32" ? `${homeRelative(userSettingsPath(env))} and ${POLICY_KEY}` : homeRelative(userSettingsPath(env));
  // « tried to » : souvent, Claude Code a refusé l'action lui-même, et rien n'a tourné (L4).
  return `Claude Code tried to run ${tool} without passing it to the mission's rules first, so the runner stopped the mission. `
    + `Check Claude Code's settings on this computer (${where}) ${CHECK_BEFORE}.`;
}

/** Les réglages de la personne ont changé pendant la mission, sur des clés qui touchent la porte. */
export function settingsChangedText(keys: string[], env: NodeJS.ProcessEnv = process.env): string {
  return `Claude Code's settings on this computer changed during the mission (${keys.join(", ")} in `
    + `${homeRelative(userSettingsPath(env))}), so the runner stopped the mission. Check this file ${CHECK_BEFORE}. ${ACCEPT}`;
}

/**
 * Une mission d'avant s'est arrêtée sur un changement des réglages de la personne, et ce changement est encore là : la
 * mission ne part pas (R159, revue de la porte, M4). `files` : chaque fichier de réglages, et ses clés qui diffèrent.
 */
export function heldSettingsText(files: ReadonlyArray<readonly [path: string, keys: readonly string[]]>): string {
  const where = files.map(([path, keys]) => `${keys.join(", ")} in ${homeRelative(path)}`).join("; ");
  return `Claude Code's settings on this computer still differ from before the mission that stopped (${where}), so the runner `
    + `does not start this mission. Check ${files.length > 1 ? "these files" : "this file"} ${CHECK_BEFORE}. ${ACCEPT}`;
}

/** De même pour la politique du registre. */
export function heldPolicyText(): string {
  return `Claude Code's policy in the Windows registry (${POLICY_KEY}) still differs from before the mission that stopped, `
    + `so the runner does not start this mission. Check this policy ${CHECK_BEFORE}. ${ACCEPT}`;
}

/** La politique du registre a changé pendant la mission. */
export function policyChangedText(): string {
  return `Claude Code's policy in the Windows registry (${POLICY_KEY}) changed during the mission, so the runner stopped `
    + `the mission. Check this policy ${CHECK_BEFORE}. ${ACCEPT}`;
}

/**
 * Ce que le dossier de preuve et la chronologie gardent d'un arrêt : la décision du runner (au seul dossier), puis une
 * ligne d'échec dans la chronologie. Le texte entier finit aussi dans le résultat du run.
 */
export function alarmEvents(rule: string, text: string, tool = "runner"): RunnerEvent[] {
  return [{ kind: "decision", tool, text, effect: "deny", rule }, { kind: "error", text }];
}

/** Un relevé de ce qui tient la porte du côté de Claude Code. */
export interface GateConfig {
  user: Record<string, string>;
  policy: string | null;
}

export interface GuardSources {
  readUser: () => Record<string, string>;
  readPolicy: () => Promise<string | null>;
  env?: NodeJS.ProcessEnv;
}

/** Un arrêt de la mission : la règle du runner et ce que la personne lit. */
export interface GateChange {
  rule: string;
  text: string;
  /** Les clés des réglages de la personne qui ont changé ; absentes quand c'est la politique du registre. */
  keys?: string[];
}

/** Ce qui tient la porte, relevé au début d'une mission puis comparé à chaque étape. */
export class ConfigGuard {
  private constructor(private readonly start: GateConfig, private readonly sources: GuardSources) {}

  static async begin(sources: Partial<GuardSources> = {}): Promise<ConfigGuard> {
    const env = sources.env ?? process.env;
    const full: GuardSources = {
      readUser: sources.readUser ?? (() => readUserSettings(userSettingsPath(env))),
      readPolicy: sources.readPolicy ?? (() => readPolicy()),
      env,
    };
    return new ConfigGuard({ user: full.readUser(), policy: await full.readPolicy() }, full);
  }

  /** Les clés de la porte des réglages de la personne qui ont changé depuis le début de la mission. */
  userChanges(): string[] {
    return changedKeys(this.start.user, this.sources.readUser());
  }

  /** Ce qui a changé depuis le début de la mission, ou null : la politique du registre d'abord, puis les réglages. */
  async changes(): Promise<GateChange | null> {
    if ((await this.sources.readPolicy()) !== this.start.policy) return { rule: POLICY_CHANGED, text: policyChangedText() };
    const keys = this.userChanges();
    return keys.length > 0 ? { rule: SETTINGS_CHANGED, text: settingsChangedText(keys, this.sources.env), keys } : null;
  }

  /** Ce que la porte était au début de la mission : une alerte le garde pour la mission suivante (checkpoints.ts). */
  snapshot(): GateConfig {
    return { user: { ...this.start.user }, policy: this.start.policy };
  }

  /** Le fichier des réglages de la personne, dit dans les messages. */
  get env(): NodeJS.ProcessEnv | undefined {
    return this.sources.env;
  }
}
