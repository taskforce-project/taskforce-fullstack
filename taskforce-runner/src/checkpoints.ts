import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { RunnerEvent } from "./api.js";
import type { RunnerConfig } from "./config.js";
import {
  alarmEvents, heldPolicyText, heldSettingsText, POLICY_CHANGED, readUserSettings, SETTINGS_CHANGED, userSettingsPath,
  type ConfigGuard, type GateChange,
} from "./guard.js";
import { sha256 } from "./harness/written.js";
import { log } from "./log.js";

/**
 * Les points de contrôle de la porte autour d'une mission (R159, revue de la porte, M3 et M4) : au départ, avant l'agent,
 * après lui et après les tests du projet, ce qui tient la porte du côté de Claude Code n'a pas bougé (guard.ts). Sinon la
 * mission s'arrête : la décision du runner au dossier et une ligne d'échec, numérotées à la suite de la chronologie de la
 * mission, puis l'échec du run.
 *
 * Une alerte tient d'une mission à la suivante : tant que ce qu'elle a vu changer n'est pas revenu, la mission suivante ne
 * part pas. Un changement fait entre deux missions ne bloque rien : c'est celui de la personne, et les missions partent
 * sans ses réglages (`--setting-sources ""`, agent.ts). L'alerte vaut pour le compte de l'ordinateur, dont la porte
 * surveille les réglages : chaque runner du compte la lit (config.ts, `gateHome`).
 */

/** Ce que les points de contrôle demandent à la chronologie de la mission (EventRelay). */
export interface GateRelay {
  push(events: RunnerEvent[]): void;
  flush(): Promise<void>;
}

/** Ce qu'ils demandent au garde. */
export type Guard = Pick<ConfigGuard, "changes" | "snapshot" | "env">;

/**
 * Une alerte qui tient : la mission arrêtée (son numéro, et la clé de son issue, qui la nomme dans l'app), sa règle, et
 * l'empreinte de ce que valaient au départ de cette mission les clés qu'elle a vues changer (`null` : absente), par
 * fichier de réglages surveillé : un runner en lit un autre que celui de la personne avec `CLAUDE_CONFIG_DIR`. Jamais la
 * valeur : une `env` peut porter des jetons, et l'empreinte suffit à voir si elle est revenue (R159, second tour de #571).
 * `policy` n'est là que si c'est la politique du registre qui a changé. `home` : le dossier du runner qui l'a posée, où
 * l'app de bureau reconnaît une alerte de son propre travail (F1, troisième tour de #571).
 */
export interface GateHold {
  run: number;
  issue?: string;
  rule: string;
  at: string;
  home?: string;
  settings: Record<string, Record<string, string | null>>;
  policy?: string | null;
}

/** Le fichier de l'alerte qui tient, dans le dossier de l'alerte, un pour le compte de l'ordinateur (config.ts). */
export function holdFile(gateHome: string): string {
  return join(gateHome, "gate-hold.json");
}

/** Les réglages que garde une alerte : par fichier, l'empreinte de chaque clé. */
function keptSettings(value: unknown): value is GateHold["settings"] {
  return Boolean(value) && typeof value === "object" && Object.values(value as object).every((keys) => keys && typeof keys === "object");
}

/** L'empreinte d'une valeur de la porte (`sha256:`), ou null pour une clé absente. */
export function fingerprint(value: string | null | undefined): string | null {
  return value == null ? null : sha256(value);
}

/**
 * L'alerte qui tient, ou null. Un fichier illisible ne bloque rien : il ne dit plus ce qu'il faudrait voir revenir, et
 * le garde relève de toute façon la porte au départ de chaque mission.
 *
 * Une version d'avant gardait les clés sans leur fichier (`user`) : elles sont à celui que ce runner surveille (`env`).
 */
export function readHold(file: string, env: NodeJS.ProcessEnv = process.env): GateHold | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  try {
    const { user, ...hold } = JSON.parse(text) as Partial<GateHold> & { user?: GateHold["settings"][string] };
    if (user && !hold.settings) hold.settings = { [userSettingsPath(env)]: user };
    if (typeof hold.run === "number" && typeof hold.rule === "string" && keptSettings(hold.settings)) {
      return hold as GateHold;
    }
  } catch {
    // illisible : comme absent
  }
  log.warn(`${file} cannot be read: the alert it kept no longer holds.`);
  rmSync(file, { force: true });
  return null;
}

/**
 * L'alerte s'écrit à côté, puis prend sa place d'un coup : un autre runner ne la lit jamais à moitié écrite. Windows refuse de
 * remplacer un fichier pendant qu'on le lit : la lecture est courte, on recommence ; au pire, elle s'écrit sur place.
 */
function writeHold(file: string, hold: GateHold): void {
  const write = (path: string): void => writeFileSync(path, JSON.stringify(hold, null, 2), { encoding: "utf8", mode: 0o600 });
  const beside = `${file}.${process.pid}`;
  mkdirSync(dirname(file), { recursive: true });
  write(beside);
  for (let tries = 0; tries < 50; tries++) {
    try {
      return renameSync(beside, file);
    } catch {
      // lue à cet instant
    }
  }
  rmSync(beside, { force: true });
  write(file);
}

/**
 * `--accept-settings` : la personne a fait elle-même le changement qu'une alerte a vu (N1, revue de #571). L'alerte tombe,
 * et les missions partent avec les réglages tels qu'ils sont. Rend l'alerte levée, ou null s'il n'y en avait pas.
 */
export function acceptSettings(file: string): GateHold | null {
  const hold = readHold(file);
  rmSync(file, { force: true });
  return hold;
}

/** Ce qu'un passage de l'agent rend aux points de contrôle. */
export interface AgentRun {
  ok: boolean;
  alarm?: boolean;
  text: string;
}

/**
 * Ce que la porte encadre (M3) : la préparation, l'agent, ce qui se fait quand la mission s'arrête après lui, et la suite.
 * Ce que rend la préparation (le dossier de travail, ce qui suit ses changements) passe aux étapes suivantes.
 */
export interface GuardedSteps<P, T extends AgentRun, R> {
  /** Prépare la mission (son démarrage par les règles, le dossier de travail, la préparation du dépôt). */
  prepare(): Promise<P>;
  /** Lance l'agent, la préparation faite. */
  agent(prepared: P): Promise<T>;
  /** L'agent a échoué, ou la porte a bougé pendant sa session : ce qui se fait avant l'arrêt (garder ses traces). */
  stopped(prepared: P): Promise<void>;
  /** La suite, quand l'agent a réussi et que la porte tient : les commits, les tests du projet. */
  then(outcome: T, prepared: P): Promise<R>;
}

export class MissionGate {
  constructor(
    private readonly guard: Guard,
    private readonly relay: GateRelay,
    private readonly file: string,
    private readonly runId: number,
    /** La clé de l'issue de la mission (`WEB-12`) : l'app nomme ainsi la mission dont l'alerte tient. */
    private readonly issue?: string,
    /** Le dossier du runner, que l'alerte garde : l'app de bureau y reconnaît une alerte de son propre travail. */
    private readonly home?: string,
  ) {}

  /**
   * La porte d'une mission de ce runner. Son alerte est celle du compte de l'ordinateur, dans le dossier de l'alerte, et
   * non dans le dossier du runner, qui change d'un profil à l'autre (F1, troisième tour de #571) : une alerte posée depuis
   * un profil refuse la mission d'un autre.
   */
  static forRunner(config: Pick<RunnerConfig, "home" | "gateHome">, guard: Guard, relay: GateRelay, runId: number,
                   issue?: string): MissionGate {
    return new MissionGate(guard, relay, holdFile(config.gateHome), runId, issue, config.home);
  }

  /**
   * Au départ de la mission : une alerte d'une mission d'avant tient tant que ce qu'elle a vu changer n'est pas revenu
   * (M4). Revenu, elle tombe, et la mission part. La comparaison se fait par empreintes : le fichier ne garde pas les
   * valeurs.
   */
  async start(): Promise<void> {
    const hold = readHold(this.file, this.guard.env);
    if (!hold) return;
    const now = this.guard.snapshot();
    const own = userSettingsPath(this.guard.env);
    // Chaque fichier se compare au sien : celui que ce runner surveille, relevé au départ ; un autre, relu tel qu'il est.
    const still = Object.entries(hold.settings).map(([path, kept]) => {
      const values = path === own ? now.user : readUserSettings(path);
      return [path, Object.keys(kept).filter((key) => fingerprint(values[key]) !== kept[key]).sort()] as const;
    }).filter(([, keys]) => keys.length > 0);
    const policy = "policy" in hold && hold.policy !== fingerprint(now.policy);
    if (!policy && still.length === 0) {
      rmSync(this.file, { force: true });
      log.info(`What stopped run #${hold.run} is back as it was: missions start again.`);
      return;
    }
    const text = policy ? heldPolicyText() : heldSettingsText(still);
    await this.trace({ rule: policy ? POLICY_CHANGED : SETTINGS_CHANGED, text });
  }

  /**
   * La mission de bout en bout (M3 et M4, revue de #571). D'abord l'alerte d'une mission d'avant, qui l'arrête avant
   * qu'elle ne prépare quoi que ce soit ; puis un relevé avant l'agent (la préparation du dépôt a tourné), après lui (avant
   * tout commit) et après la suite (les tests du projet ont fait tourner le code du dépôt sur ce poste). Les relevés ne se
   * sautent pas : ils encadrent l'agent lui-même. Rien ne sort du poste avant le dernier.
   */
  async around<P, T extends AgentRun, R>(steps: GuardedSteps<P, T, R>): Promise<R> {
    await this.start();
    const prepared = await steps.prepare();
    await this.hold();
    const outcome = await steps.agent(prepared);
    const change = await this.afterAgent(outcome);
    if (!outcome.ok || change) {
      await steps.stopped(prepared);
      if (change) await this.stop(change);
      throw new Error(outcome.text);
    }
    const result = await steps.then(outcome, prepared);
    await this.hold();
    return result;
  }

  /** Avant l'agent, et après les tests du projet : la mission s'arrête si la porte a bougé depuis son départ. */
  async hold(): Promise<void> {
    const change = await this.guard.changes();
    if (change) await this.stop(change);
  }

  /**
   * Après l'agent : ce que sa session a changé de la porte, à arrêter avant tout commit ; null sinon. Un agent déjà arrêté
   * pour la porte a son alarme au dossier : rien à redire, mais l'alerte tient pour la suite si des réglages ont changé.
   */
  async afterAgent(outcome: { alarm?: boolean }): Promise<GateChange | null> {
    const change = await this.guard.changes();
    if (!outcome.alarm) return change;
    if (change) this.keep(change);
    return null;
  }

  /** L'arrêt : la décision du runner et la ligne d'échec, à la suite de la chronologie ; l'alerte tient pour la suite. */
  async stop(change: GateChange): Promise<never> {
    this.keep(change);
    return this.trace(change);
  }

  private async trace(change: { rule: string; text: string }): Promise<never> {
    this.relay.push(alarmEvents(change.rule, change.text));
    await this.relay.flush();
    throw new Error(change.text);
  }

  /**
   * Garde l'alerte pour la mission suivante : les clés qui ont changé, avec l'empreinte de ce qu'elles valaient au départ,
   * jamais la valeur. Une alerte qui tient déjà, posée par un autre runner pendant cette mission, est complétée : elle
   * garde sa mission, et l'empreinte la plus ancienne d'une clé que les deux ont vue changer.
   */
  private keep(change: GateChange): void {
    const start = this.guard.snapshot();
    const own = userSettingsPath(this.guard.env);
    const seen: GateHold["settings"] = change.keys?.length
      ? { [own]: Object.fromEntries(change.keys.map((key) => [key, fingerprint(start.user[key])])) }
      : {};
    const policy = change.rule === POLICY_CHANGED ? { policy: fingerprint(start.policy) } : {};
    const held = readHold(this.file, this.guard.env);
    const files = [...new Set([...Object.keys(seen), ...Object.keys(held?.settings ?? {})])];
    const hold: GateHold = held
      ? { ...policy, ...held, settings: Object.fromEntries(files.map((path) => [path, { ...seen[path], ...held.settings[path] }])) }
      : {
        run: this.runId, ...(this.issue ? { issue: this.issue } : {}), rule: change.rule, at: new Date().toISOString(),
        ...(this.home ? { home: this.home } : {}), settings: seen, ...policy,
      };
    try {
      writeHold(this.file, hold);
    } catch (e) {
      log.warn(`The alert could not be kept for the next mission: ${(e as Error).message}`);
    }
  }
}
