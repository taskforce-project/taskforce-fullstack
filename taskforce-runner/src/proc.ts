import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, extname, join } from "node:path";

import { withoutGitHooks, withoutTaskforce } from "./child-env.js";

export interface ProcResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Arrêté par `signal` (le runner s'arrête) avant d'avoir fini. */
  aborted: boolean;
}

export interface ProcOptions {
  cwd?: string;
  /** Sans lui, le processus reçoit l'environnement du runner, sans ses propres variables (child-env.ts). */
  env?: NodeJS.ProcessEnv;
  /** Une commande du projet (`setup`) : si c'est git, il garde les hooks du dépôt, que `run` coupe sinon. */
  keepGitHooks?: boolean;
  /** Texte envoyé sur stdin (le prompt de l'agent : il ne passe jamais par une ligne de commande). */
  input?: string;
  timeoutMs?: number;
  /**
   * Appelé pour chaque ligne complète de stdout, au fil de l'eau (suivi en direct de l'agent). S'il lève une erreur, plus
   * aucune ligne ne lui passe, le processus s'arrête, et l'erreur revient à l'appelant une fois qu'il l'est.
   */
  onStdoutLine?: (line: string) => void;
  /** Arrête le processus et ses descendants quand le signal est levé. */
  signal?: AbortSignal;
  /**
   * L'entrée reste ouverte : l'appelant y écrit encore pendant que le processus travaille, et la ferme lui-même (une
   * correction de la personne, à l'étape suivante de l'agent, R140). Sans cela, `input` part et l'entrée se ferme.
   */
  onStdin?: (stdin: StdinChannel) => void;
  /** Rendre stdout tel quel : `runOrThrow` le rogne sinon, or une sortie `-z` ou un patch ont du sens jusqu'au bout. */
  raw?: boolean;
}

/** L'entrée d'un processus qui travaille encore. */
export interface StdinChannel {
  /** `false` si l'entrée est déjà fermée. */
  write(text: string): boolean;
  end(): void;
}

/**
 * Arrête un processus et ses descendants. Sous Windows, arrêter `cmd.exe` (lanceur `.cmd`) laisserait tourner le Node
 * de Claude Code : `taskkill /T` arrête tout l'arbre. Ailleurs, SIGTERM, puis SIGKILL après 10 s.
 */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", env: withoutTaskforce(process.env) })
      .on("error", () => child.kill());
    return;
  }
  child.kill("SIGTERM");
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, 10_000).unref();
}

/** Une variable d'un environnement, telle que le système la lit : sous Windows, sans la casse de son nom (`Path`, `COMSPEC`). */
function variable(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (process.platform !== "win32") return env[name];
  const key = Object.keys(env).sort().find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

/**
 * Sous Windows, un exécutable installé par npm est un lanceur `.cmd`. On cherche donc le vrai fichier dans
 * le PATH : un `.exe` se lance directement, un `.cmd` doit passer par `cmd.exe`. Ailleurs, la commande est
 * rendue telle quelle.
 */
export function resolveCommand(command: string, env: NodeJS.ProcessEnv = process.env): { file: string; viaCmd: boolean } {
  if (process.platform !== "win32") return { file: command, viaCmd: false };
  if (extname(command)) return { file: command, viaCmd: /\.(cmd|bat)$/i.test(command) };
  if (command.includes("/") || command.includes("\\")) {
    for (const ext of [".exe", ".cmd", ".bat"]) {
      if (existsSync(command + ext)) return { file: command + ext, viaCmd: ext !== ".exe" };
    }
    return { file: command, viaCmd: false };
  }
  const dirs = (variable(env, "PATH") ?? "").split(delimiter).filter(Boolean);
  for (const ext of [".exe", ".cmd", ".bat"]) {
    for (const dir of dirs) {
      const candidate = join(dir, command + ext);
      if (existsSync(candidate)) return { file: candidate, viaCmd: ext !== ".exe" };
    }
  }
  return { file: command, viaCmd: false };
}

/**
 * Protège un argument pour `cmd.exe`. Entre guillemets, `& | < > ^ ( )` sont littéraux ; restent deux
 * dangers qu'aucune protection ne neutralise, donc on REFUSE : `%` (cmd développe `%VAR%` même entre
 * guillemets) et les sauts de ligne (ils coupent la ligne de commande).
 */
export function quoteForCmd(arg: string): string {
  if (/[%\r\n]/.test(arg)) {
    throw new Error("Argument refused for cmd.exe: a % sign or a line break");
  }
  if (arg !== "" && !/[\s"&|<>^(),;=!]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '""')}"`;
}

/** Les programmes par lesquels le runner touche lui-même au dépôt : git, et `gh`, qui appelle git. */
const OWN_GIT: ReadonlySet<string> = new Set(["git", "gh"]);

/** Les options que git lit avant le nom de la commande, telles que le runner les passe (`-C <dossier>`, `-c <réglage>`). */
function leadingOptions(args: string[]): string[] {
  let end = 0;
  while (args[end] === "-C" || args[end] === "-c") end += 2;
  return args.slice(0, end);
}

/**
 * Les hooks que git trouve déclarés dans ses réglages (`hook.<nom>`), là où `cwd` et `leading` le placent. Une lecture qui
 * échoue n'en rend aucun : la commande qui la suit, au même endroit, dit elle-même ce qui ne va pas.
 */
export async function declaredHooks(options: Pick<ProcOptions, "cwd" | "env">, leading: string[] = []): Promise<string[]> {
  const read = await run("git", [...leading, "config", "-z", "--name-only", "--get-regexp", "^hook\\."],
    { ...options, timeoutMs: 20_000, keepGitHooks: true }).catch(() => null);
  const keys = (read?.stdout ?? "").split("\0").filter((key) => key.startsWith("hook."));
  return [...new Set(keys.map((key) => key.slice(0, key.lastIndexOf("."))))];
}

/**
 * Lance un processus et attend sa fin. Ne lève pas sur un code non nul : l'appelant décide. Git et `gh` n'y lancent pas
 * les hooks du dépôt : cela se tient ici, pour tous les appels (README, « Git hooks »). Les hooks déclarés se relisent avant
 * chacun : la préparation du dépôt, par exemple, a pu en ajouter un.
 *
 * Jamais d'option `shell` : les arguments sont toujours un tableau. Seule exception imposée par Windows,
 * un lanceur `.cmd` est exécuté par `cmd.exe /d /s /c` avec une ligne dont CHAQUE argument a été protégé
 * (et refusé s'il ne peut pas l'être). Aucune chaîne venue de TaskForce n'y figure sans validation : le
 * prompt passe par stdin, le nom de branche est réduit à `[a-z0-9-/]`, le modèle est validé par l'appelant.
 */
export async function run(command: string, args: string[], options: ProcOptions = {}): Promise<ProcResult> {
  let env = options.env ?? withoutTaskforce(process.env);
  if (OWN_GIT.has(command) && !options.keepGitHooks) {
    env = withoutGitHooks(env, await declaredHooks({ cwd: options.cwd, env }, leadingOptions(args)));
  }
  const resolved = resolveCommand(command, env);
  if (resolved.viaCmd) {
    const line = [quoteForCmd(resolved.file), ...args.map(quoteForCmd)].join(" ");
    return spawnCollect(variable(env, "ComSpec") ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], true, env, options);
  }
  return spawnCollect(resolved.file, args, false, env, options);
}

/**
 * Une ligne de commande passée telle quelle au shell du système (`cmd.exe` sous Windows, `sh` ailleurs). Seul usage :
 * la commande de test déclarée d'un projet (S1, R32), qu'une personne a acceptée sur cet ordinateur avant tout
 * lancement. C'est la seule chaîne venue de TaskForce qui s'exécute sans être un tableau d'arguments validés.
 */
export function runShell(commandLine: string, options: ProcOptions = {}): Promise<ProcResult> {
  const env = options.env ?? withoutTaskforce(process.env);
  return process.platform === "win32"
    ? spawnCollect(variable(env, "ComSpec") ?? "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], true, env, options)
    : spawnCollect("sh", ["-c", commandLine], false, env, options);
}

function spawnCollect(file: string, finalArgs: string[], verbatim: boolean, env: NodeJS.ProcessEnv, options: ProcOptions): Promise<ProcResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(file, finalArgs, {
      cwd: options.cwd,
      env,
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let pending = "";
    let timedOut = false;
    let aborted = false;
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
        }, options.timeoutMs)
      : null;
    const abort = () => {
      aborted = true;
      killTree(child);
    };
    if (options.signal?.aborted) abort();
    else options.signal?.addEventListener("abort", abort, { once: true });

    let failure: { cause: unknown } | null = null;
    const heard = (line: string): void => {
      if (failure) return;
      try {
        options.onStdoutLine?.(line);
      } catch (cause) {
        failure = { cause };
        if (child.exitCode === null && child.signalCode === null) killTree(child);
      }
    };

    // Décodé par le flux : un caractère coupé entre deux morceaux (un patch accentué, une longue sortie) reste entier.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      stdout += text;
      if (!options.onStdoutLine) return;
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) heard(line);
    });
    child.stderr.on("data", (text: string) => (stderr += text));
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      reject(err);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (pending.trim()) heard(pending);
      if (failure) reject(failure.cause);
      else resolvePromise({ code, stdout, stderr, timedOut, aborted });
    });

    if (options.onStdin) {
      let open = true;
      // Le processus peut partir pendant une écriture : l'erreur de tube ne doit pas faire tomber le runner.
      child.stdin.on("error", () => { open = false; });
      options.onStdin({
        write: (text) => {
          if (!open) return false;
          child.stdin.write(text);
          return true;
        },
        end: () => {
          if (open) child.stdin.end();
          open = false;
        },
      });
      return;
    }
    if (options.input !== undefined) child.stdin.write(options.input);
    child.stdin.end();
  });
}

/** Variante qui lève si le code de sortie n'est pas 0. */
export async function runOrThrow(command: string, args: string[], options: ProcOptions = {}): Promise<string> {
  const result = await run(command, args, options);
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().split(/\r?\n/).slice(-5).join(" | ");
    throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed (code ${result.code}): ${detail}`);
  }
  return options.raw ? result.stdout : result.stdout.trim();
}
