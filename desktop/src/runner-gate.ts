import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { runCommand, type RunResult } from "./proc";

/**
 * L'alerte de la porte du runner, vue de l'app (taskforce-runner/src/checkpoints.ts). Quand une mission s'arrête parce que
 * les réglages de Claude Code ont changé sur cet ordinateur, l'alerte tient : les missions suivantes ne partent pas tant
 * que ce changement n'est pas revenu, ou que la personne ne l'accepte pas. L'app le montre là où la mission s'arrête, et
 * l'accepte par la même commande que `npm run accept-settings` (N1, revue de #571). L'alerte est celle du compte de
 * l'ordinateur : chaque profil la voit, et l'accepte (F1, troisième tour de #571).
 */

/**
 * L'alerte qui tient, vue d'un profil : la mission arrêtée (son numéro, et la clé de son issue, null si le runner ne l'a
 * pas gardée), quand elle a été posée, les clés des réglages qui ont changé, et si c'est la politique du registre. Posée
 * ailleurs sur l'ordinateur (un autre profil, un runner lancé à la main), elle ne dit ni son numéro de mission, qui vient
 * d'une autre base, ni la clé de son issue, qui est à un autre travail : `run` et `issue` sont null.
 */
export interface GateHoldView {
  run: number | null;
  issue: string | null;
  at: string | null;
  keys: string[];
  policy: boolean;
}

/** Ce que la page reçoit d'une action de la coque. */
export type GateResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Lance une commande courte (proc.ts) ; remplaçable dans les essais. */
type Run = (command: string, args: string[], options: { env?: NodeJS.ProcessEnv; timeoutMs?: number }) => Promise<RunResult>;

/** Le dossier du runner que l'app lance pour un profil (runner.ts, `TASKFORCE_RUNNER_HOME`). */
export function runnerHome(dataDir: string): string {
  return join(dataDir, "runner");
}

/**
 * Le dossier de l'alerte, celui que le runner prend (taskforce-runner/src/config.ts, `gateHome`) : un pour le compte de
 * l'ordinateur, dont la porte surveille les réglages. Le runner de chaque profil, comme un runner lancé à la main, lit la
 * même alerte, dans `~/.taskforce-runner`, hors des profils. `TASKFORCE_GATE_HOME` le change : l'app la suit et la passe
 * au runner qu'elle lance, et les essais y mettent un dossier jetable.
 */
export function gateHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return env.TASKFORCE_GATE_HOME || join(home, ".taskforce-runner");
}

/**
 * L'alerte du compte qui tient dans `gate`, vue du profil dont le runner travaille dans `here`, ou null. Seuls les noms des
 * clés en sortent : le fichier garde aussi l'empreinte de ce qu'elles valaient, que la page n'a pas à lire.
 */
export function readGateHold(gate: string, here: string): GateHoldView | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(gate, "gate-hold.json"), "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const hold = raw as { run?: unknown; issue?: unknown; at?: unknown; home?: unknown; settings?: unknown; user?: unknown };
  // Une version d'avant gardait les clés sans leur fichier (`user`).
  const settings = hold.settings ?? (hold.user && typeof hold.user === "object" ? [hold.user] : null);
  if (typeof hold.run !== "number" || !settings || typeof settings !== "object") return null;
  // Par fichier de réglages surveillé : les noms des clés, tous fichiers confondus.
  const keys = [...new Set(Object.values(settings).flatMap((kept) => (kept && typeof kept === "object" ? Object.keys(kept) : [])))].sort();
  const policy = "policy" in hold;
  const at = typeof hold.at === "string" && !Number.isNaN(Date.parse(hold.at)) ? new Date(hold.at).toISOString() : null;
  // Posée par le runner d'un autre profil, ou d'ailleurs : ni le numéro d'une autre base, ni l'issue d'un autre travail.
  if (hold.home !== here) return { run: null, issue: null, at, keys, policy };
  // La clé d'une issue (`WEB-12`) : rien d'autre ne passe pour elle.
  const issue = typeof hold.issue === "string" && /^[\p{L}\p{N}_-]{1,40}$/u.test(hold.issue) ? hold.issue : null;
  return { run: hold.run, issue, at, keys, policy };
}

/**
 * L'environnement de la commande : celui de la personne, sans les variables d'Electron ni de TaskForce, puis le dossier du
 * runner et celui de l'alerte.
 */
export function runnerEnv(home: string, gate: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (!/^(ELECTRON_|TASKFORCE_)/i.test(name)) env[name] = value;
  }
  return { ...env, ELECTRON_RUN_AS_NODE: "1", TASKFORCE_RUNNER_HOME: home, TASKFORCE_GATE_HOME: gate };
}

/**
 * Lance le runner avec `--accept-settings`, sous le Node d'Electron, comme l'app le lance : la même fonction que la
 * commande lève l'alerte du compte. Vrai quand elle a fini sans erreur.
 */
export async function acceptRunnerSettings(script: string, home: string, gate: string, run: Run = runCommand): Promise<boolean> {
  const result = await run(process.execPath, [script, "--accept-settings"], { env: runnerEnv(home, gate), timeoutMs: 30_000 });
  return result.code === 0;
}

/** Ce que l'IPC de la coque offre à ces canaux (`ipcMain`). */
export interface GateIpc {
  handle(channel: string, listener: () => unknown): void;
}

/**
 * Les canaux de l'alerte, pour la page : lire l'alerte qui tient, et l'accepter. `gate` : le dossier de l'alerte du
 * compte ; `home` : le dossier du runner du profil ouvert, null avant que l'app ne l'ait préparé ; `accept` : la
 * commande, lancée pour ce runner.
 */
export function registerRunnerGate(ipc: GateIpc, gate: string, home: () => string | null,
                                   accept: (home: string) => Promise<boolean>): void {
  ipc.handle("desktop:runner-gate-hold", () => {
    const dir = home();
    return dir ? readGateHold(gate, dir) : null;
  });
  ipc.handle("desktop:runner-accept-settings", async (): Promise<GateResult<boolean>> => {
    const dir = home();
    if (!dir) return { ok: false, error: "TaskForce is still starting. Try again in a moment." };
    try {
      if (!(await accept(dir))) return { ok: false, error: "The runner could not accept these settings. Try again." };
    } catch {
      return { ok: false, error: "The runner could not accept these settings. Try again." };
    }
    return { ok: true, value: readGateHold(gate, dir) === null };
  });
}
