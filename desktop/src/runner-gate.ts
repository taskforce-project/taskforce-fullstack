import { readFileSync } from "node:fs";
import { join } from "node:path";

import { runCommand, type RunResult } from "./proc";

/**
 * L'alerte de la porte du runner, vue de l'app (taskforce-runner/src/checkpoints.ts). Quand une mission s'arrête parce que
 * les réglages de Claude Code ont changé sur cet ordinateur, l'alerte tient : les missions suivantes ne partent pas tant
 * que ce changement n'est pas revenu, ou que la personne ne l'accepte pas. L'app le montre là où la mission s'arrête, et
 * l'accepte par la même commande que `npm run accept-settings` (N1, revue de #571).
 */

/**
 * L'alerte qui tient : la mission arrêtée (son numéro, et la clé de son issue, null si le runner ne l'a pas gardée), les
 * clés des réglages qui ont changé, et si c'est la politique du registre.
 */
export interface GateHoldView {
  run: number;
  issue: string | null;
  keys: string[];
  policy: boolean;
}

/** Ce que la page reçoit d'une action de la coque. */
export type GateResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Lance une commande courte (proc.ts) ; remplaçable dans les essais. */
type Run = (command: string, args: string[], options: { env?: NodeJS.ProcessEnv; timeoutMs?: number }) => Promise<RunResult>;

/** Le dossier du runner que l'app lance (runner.ts, `TASKFORCE_RUNNER_HOME`). */
export function runnerHome(dataDir: string): string {
  return join(dataDir, "runner");
}

/**
 * L'alerte qui tient dans le dossier du runner, ou null. Seuls les noms des clés en sortent : le fichier garde aussi
 * l'empreinte de ce qu'elles valaient, que la page n'a pas à lire.
 */
export function readGateHold(home: string): GateHoldView | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(home, "gate-hold.json"), "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const hold = raw as { run?: unknown; issue?: unknown; user?: unknown };
  if (typeof hold.run !== "number" || !hold.user || typeof hold.user !== "object") return null;
  // La clé d'une issue (`WEB-12`) : rien d'autre ne passe pour elle.
  const issue = typeof hold.issue === "string" && /^[\p{L}\p{N}_-]{1,40}$/u.test(hold.issue) ? hold.issue : null;
  return { run: hold.run, issue, keys: Object.keys(hold.user).sort(), policy: "policy" in hold };
}

/** L'environnement de la commande : celui de la personne, sans les variables d'Electron ni de TaskForce, et le dossier. */
export function runnerEnv(home: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (!/^(ELECTRON_|TASKFORCE_)/i.test(name)) env[name] = value;
  }
  return { ...env, ELECTRON_RUN_AS_NODE: "1", TASKFORCE_RUNNER_HOME: home };
}

/**
 * Lance le runner avec `--accept-settings`, sous le Node d'Electron, comme l'app le lance : la même fonction que la
 * commande lève l'alerte. Vrai quand elle a fini sans erreur.
 */
export async function acceptRunnerSettings(script: string, home: string, run: Run = runCommand): Promise<boolean> {
  const result = await run(process.execPath, [script, "--accept-settings"], { env: runnerEnv(home), timeoutMs: 30_000 });
  return result.code === 0;
}

/** Ce que l'IPC de la coque offre à ces canaux (`ipcMain`). */
export interface GateIpc {
  handle(channel: string, listener: () => unknown): void;
}

/**
 * Les canaux de l'alerte, pour la page : lire l'alerte qui tient, et l'accepter. `home` : le dossier du runner, null
 * avant que l'app ne l'ait préparé ; `accept` : la commande, lancée dans ce dossier.
 */
export function registerRunnerGate(ipc: GateIpc, home: () => string | null, accept: (home: string) => Promise<boolean>): void {
  ipc.handle("desktop:runner-gate-hold", () => {
    const dir = home();
    return dir ? readGateHold(dir) : null;
  });
  ipc.handle("desktop:runner-accept-settings", async (): Promise<GateResult<boolean>> => {
    const dir = home();
    if (!dir) return { ok: false, error: "TaskForce is still starting. Try again in a moment." };
    try {
      if (!(await accept(dir))) return { ok: false, error: "The runner could not accept these settings. Try again." };
    } catch {
      return { ok: false, error: "The runner could not accept these settings. Try again." };
    }
    return { ok: true, value: readGateHold(dir) === null };
  });
}
