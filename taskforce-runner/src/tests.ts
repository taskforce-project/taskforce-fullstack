import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { maskSecrets } from "./harness/engine/rules-engine.js";
import { runShell, type ProcOptions, type ProcResult } from "./proc.js";
import { cutEnd } from "./text.js";

/**
 * Les tests du projet, lancés par le runner après le travail de l'agent (niveau S1, décidé le 28/10/2026, R32) : la
 * commande déclarée dans TaskForce, jamais une commande de l'agent, qui n'a plus le droit de lancer les scripts du dépôt.
 *
 * Elle s'exécute sur cet ordinateur et peut faire tourner du code que l'agent a écrit : la personne qui délègue
 * l'accepte une première fois depuis TaskForce, et de nouveau quand elle change. L'accord se garde sur le poste, par
 * dépôt et par commande exacte. L'isolation de la machine (S3) reste la vraie réponse.
 */

export interface TestRun {
  command: string;
  /** Faux : pas lancés (refusés par la personne). */
  ran: boolean;
  passed: boolean;
  /** Une ligne pour la chronologie et le résumé du run. */
  summary: string;
  /** La fin de la sortie, pour la pull request et le dossier. */
  tail: string;
  /** Combien ont passé, sur combien, quand la sortie le dit (carte de résultat, R78). */
  counts?: TestCounts;
  /**
   * La preuve : l'empreinte de la sortie entière (stdout, une ligne, stderr), que le runner garde sur ce poste ; le
   * dossier la porte (R212, rubrique 4). Absente quand les tests n'ont pas tourné.
   */
  output?: { sha256: string; bytes: number };
  /** Demandés dans cette mission et acceptés : le oui s'est gardé sur ce poste (vrai), ou ne s'est pas écrit (faux). */
  kept?: boolean;
  /** Lancés sous un oui gardé plus tôt sur ce poste, sans rien demander : son origine, quand le fichier la garde. */
  earlier?: YesOrigin;
}

/**
 * D'où vient un oui gardé : la clé de la tâche, le numéro de la mission et la date du oui. Rien d'autre, ni titre ni résumé :
 * le dossier qui le porte se partage, et ne raconte rien d'une autre mission. Un oui gardé avant cette origine n'en a pas.
 */
export interface YesOrigin {
  run?: number;
  issue?: string;
  at?: string;
}

export interface TestCounts {
  passed: number;
  total: number;
}

const ANSI = /\x1b\[[0-9;]*m/g;

/** La dernière correspondance d'une expression dans le texte : un résumé final suit les résumés intermédiaires. */
function lastMatch(text: string, pattern: RegExp): RegExpExecArray | null {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  let last: RegExpExecArray | null = null;
  for (let m = global.exec(text); m; m = global.exec(text)) last = m;
  return last;
}

const count = (text: string, word: RegExp): number => Number(word.exec(text)?.[1] ?? 0);

/**
 * Combien de tests ont passé, sur combien, lu dans la ligne de résumé des outils courants : Vitest, Jest, Maven
 * (Surefire), `node:test` et pytest. Null quand la sortie n'en a pas : la carte dit alors seulement s'ils ont passé.
 */
export function testCounts(output: string): TestCounts | null {
  const text = output.replace(ANSI, "");
  // Vitest : « Tests  2 failed | 1246 passed (1248) »
  const vitest = lastMatch(text, /^\s*Tests\s+(.*?)\s*\((\d+)\)\s*$/m);
  const vitestParts = vitest?.[1] ?? "";
  if (vitest && /\d+ (passed|failed)/.test(vitestParts)) return { passed: count(vitestParts, /(\d+) passed/), total: Number(vitest[2]) };
  // Jest : « Tests:       1 failed, 11 passed, 12 total »
  const jest = lastMatch(text, /^Tests:\s+(.*?)(\d+) total/m);
  if (jest) return { passed: count(jest[1] ?? "", /(\d+) passed/), total: Number(jest[2]) };
  // Maven : « Tests run: 231, Failures: 0, Errors: 0, Skipped: 0 », le dernier est le total.
  const maven = lastMatch(text, /Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)/);
  if (maven) {
    const [run = 0, failures = 0, errors = 0, skipped = 0] = maven.slice(1, 5).map(Number);
    return { passed: run - failures - errors - skipped, total: run };
  }
  // node:test : « ℹ tests 331 » puis « ℹ pass 331 »
  const nodeTests = lastMatch(text, /^ℹ tests (\d+)\s*$/m);
  const nodePass = lastMatch(text, /^ℹ pass (\d+)\s*$/m);
  if (nodeTests && nodePass) return { passed: Number(nodePass[1]), total: Number(nodeTests[1]) };
  // pytest : « ==== 12 passed, 1 failed in 0.12s ==== »
  const pytest = lastMatch(text, /^=+ (.*?\d+ (?:passed|failed).*?) in [\d.]+s/m);
  if (pytest) {
    const parts = pytest[1] ?? "";
    const passed = count(parts, /(\d+) passed/);
    return { passed, total: passed + count(parts, /(\d+) failed/) + count(parts, /(\d+) errors?/) };
  }
  return null;
}

/** Le dernier morceau de la sortie, borné : la fin dit le plus souvent ce qui a échoué. La coupe se dit (R159, L4). */
/**
 * La fin de la sortie des tests, telle qu'elle part (au dossier, à la pull request) : chaque secret d'un format reconnu y
 * est retenu sur la sortie entière, avant la coupe, pour qu'aucun début de secret ne reste au bord (R157).
 */
export function outputTail(result: Pick<ProcResult, "stdout" | "stderr">, max = 3000): string {
  return cutEnd(maskSecrets(`${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`.trim()), max);
}

export function seconds(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** Un oui gardé : la commande seule (un oui d'avant son origine), ou la commande et d'où vient le oui. */
type KeptYes = string | ({ command: string } & YesOrigin);

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9]{0,19}-\d{1,9}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** L'origine telle que le fichier la garde, réduite à ce qu'elle doit être : un champ d'une autre forme ne se lit pas. */
function originOf(entry: Record<string, unknown>): YesOrigin {
  const { run, issue, at } = entry;
  return {
    ...(typeof run === "number" && Number.isSafeInteger(run) && run > 0 ? { run } : {}),
    ...(typeof issue === "string" && ISSUE_KEY.test(issue) ? { issue } : {}),
    ...(typeof at === "string" && INSTANT.test(at) ? { at } : {}),
  };
}

/**
 * Les commandes déjà acceptées sur ce poste, par dépôt, chacune avec l'origine de son oui quand il en a une. Un fichier
 * illisible vaut une liste vide : on redemande. Les commandes gardées sans origine, d'avant elle, restent acceptées.
 */
export class ApprovedTests {
  constructor(private readonly file: string) {}

  static in(home: string): ApprovedTests {
    return new ApprovedTests(join(home, "approved-tests.json"));
  }

  private read(): Record<string, KeptYes[]> {
    if (!existsSync(this.file)) return {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const all: Record<string, KeptYes[]> = {};
      for (const [repo, list] of Object.entries(parsed as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        all[repo] = list.flatMap((entry): KeptYes[] => {
          if (typeof entry === "string") return [entry];
          if (entry && typeof entry === "object" && typeof (entry as { command?: unknown }).command === "string") {
            const kept = entry as Record<string, unknown>;
            return [{ command: kept.command as string, ...originOf(kept) }];
          }
          return [];
        });
      }
      return all;
    } catch {
      return {};
    }
  }

  /** Le oui gardé pour cette commande dans ce dépôt : son origine, vide quand il n'en a pas ; null sans oui. */
  find(repo: string, command: string): YesOrigin | null {
    for (const entry of this.read()[repo] ?? []) {
      if (entry === command) return {};
      if (typeof entry !== "string" && entry.command === command) {
        const { command: _command, ...origin } = entry;
        return origin;
      }
    }
    return null;
  }

  has(repo: string, command: string): boolean {
    return this.find(repo, command) !== null;
  }

  /** Garde le oui, avec son origine ; faux quand il ne s'écrit pas (disque, droits) : la même commande se redemandera. */
  add(repo: string, command: string, origin: YesOrigin = {}): boolean {
    try {
      const all = this.read();
      const others = (all[repo] ?? []).filter((entry) => (typeof entry === "string" ? entry : entry.command) !== command);
      all[repo] = [...others, { command, ...originOf({ ...origin }) }];
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(all, null, 2), { encoding: "utf8", mode: 0o600 });
      return this.has(repo, command);
    } catch {
      return false;
    }
  }
}

export interface TestDeps {
  /** Pose la demande dans TaskForce ; vrai si la personne accepte. */
  ask: (tool: string, summary: string) => Promise<boolean>;
  approved: ApprovedTests;
  /** Lance la ligne de commande (le shell du système, ou un faux dans les tests). */
  shell?: (commandLine: string, options: ProcOptions) => Promise<ProcResult>;
  /** Où garder la sortie entière sur ce poste ; le dossier n'en porte que l'empreinte. */
  outputFile?: string;
  /** La mission qui demande : l'origine que garde un oui donné maintenant, avec sa date. */
  origin?: Pick<YesOrigin, "run" | "issue">;
  /** L'heure du oui (l'horloge du poste, ou une fausse dans les tests). */
  now?: () => Date;
}

/** La sortie entière telle que le dossier l'empreinte : stdout, un saut de ligne, stderr. */
export function fullOutput(result: Pick<ProcResult, "stdout" | "stderr">): string {
  return `${result.stdout}\n${result.stderr}`;
}

/** Lance la commande de test déclarée dans la copie, après accord pour une commande nouvelle sur ce poste. */
export async function runProjectTests(
  command: string, repo: string, cwd: string, timeoutMs: number, deps: TestDeps, signal?: AbortSignal,
): Promise<TestRun> {
  const earlier = deps.approved.find(repo, command);
  // Le oui de cette mission, et s'il s'est gardé : le dossier le dit, la page aussi, jamais comme une promesse.
  let kept: boolean | undefined;
  if (earlier === null) {
    // Sans point final, comme les autres demandes : l'écran ajoute « : Allowed by ... » une fois la réponse donnée.
    const ok = await deps.ask("Run the project's tests",
      `\`${command}\` in ${repo}, on your computer: it runs the code of this branch, the agent's included`);
    if (!ok) {
      return { command, ran: false, passed: false, summary: `Tests not run: \`${command}\` was not allowed on this computer.`, tail: "" };
    }
    kept = deps.approved.add(repo, command, { ...deps.origin, at: (deps.now ?? (() => new Date()))().toISOString() });
  }
  const yes = earlier !== null ? { earlier } : kept !== undefined ? { kept } : {};
  const started = Date.now();
  const result = await (deps.shell ?? runShell)(command, { cwd, timeoutMs, signal });
  const took = seconds(Date.now() - started);
  const tail = outputTail(result);
  const all = fullOutput(result);
  const bytes = Buffer.from(all, "utf8");
  const output = { sha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, bytes: bytes.length };
  if (deps.outputFile) {
    try {
      mkdirSync(dirname(deps.outputFile), { recursive: true });
      writeFileSync(deps.outputFile, bytes, { mode: 0o600 });
    } catch {
      // la sortie ne se garde pas : son empreinte reste au dossier
    }
  }
  if (result.timedOut) {
    return { command, ran: true, passed: false, summary: `Tests stopped after ${took}: \`${command}\` took too long.`, tail, output, ...yes };
  }
  const passed = result.code === 0;
  const counts = testCounts(all);
  return {
    command, ran: true, passed,
    summary: passed ? `Tests passed: \`${command}\` (${took}).` : `Tests failed: \`${command}\` exited with code ${result.code} (${took}).`,
    tail,
    ...(counts ? { counts } : {}),
    output,
    ...yes,
  };
}
