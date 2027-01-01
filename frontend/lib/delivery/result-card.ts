import type { DeliveryRun, DeliveryRunActivity } from "@/lib/api/delivery-service";
import type { CONSTANTS_EN } from "@/lib/constants_en";
import { parseServerDate } from "@/lib/utils/server-date";
import { documentChanges, fileChanges } from "@/lib/window/work-view";
import { BRANCH_DRIFTED, BRANCH_MOVED } from "./verification";

// ---------------------------------------------------------------------------
// La carte de résultat d'une mission (R78, séance n°13 ; J3, R50) : ce qui est rendu, les contrôles tirés du dossier
// (jamais du résumé de l'agent), ce qui changera si l'on applique, et comment ce fut fait.
// ---------------------------------------------------------------------------

type ResultTexts = (typeof CONSTANTS_EN)["missions"]["result"];

export interface PullRequest {
  number: number;
  repo: string;
  url: string;
}

export interface Check {
  label: string;
  value: string;
  /** Vrai : passé ; faux : à regarder ; null : un fait sans jugement. */
  ok: boolean | null;
}

export interface Change {
  text: string;
  final: boolean;
}

/** Ce que le runner relit de la pull request une fois ouverte : il ne l'écrit que si elle ne porte pas le commit poussé. */
export const PULL_REQUEST_READ = "gh pr view";

export interface ResultCardModel {
  pr: PullRequest | null;
  /**
   * Ni pull request ni commit : le travail était déjà fait. Rien ne s'applique, la carte propose « Mark as done » (rejeu
   * de la 1.8.0, TESTTA-2 : « Apply » restait éteint sans dire pourquoi).
   */
  noChange: boolean;
  /** Ce que la mission a rendu, en une phrase : le titre de la carte. */
  delivered: string;
  /** Minutes de travail, du moment où le runner a pris la mission à sa fin ; null sans fin connue. */
  minutes: number | null;
  checks: Check[];
  /**
   * TaskForce n'a rien poussé parce que la branche a bougé (pendant les tests, ou après sa lecture) : la phrase qui le dit,
   * et quoi faire ; nulle sinon. Le résumé de la mission le dit aussi, mais la carte ne s'en remet pas à lui.
   */
  notPushed: string | null;
  /** GitHub ne montre pas le commit accordé sur la pull request ouverte : à lire avant d'appliquer, donc sur la carte aussi. */
  unconfirmed: boolean;
  changes: Change[];
  /** « Rules v12 · 38 steps · 2 requests, 2 answered » */
  how: string;
}

const PULL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d{1,9})(?:[/?#].*)?$/;

/** Chaque clé de la phrase prend sa valeur, écrite telle quelle, en une seule lecture ; une clé sans valeur reste écrite. */
const fill = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : whole));

/** La pull request que l'adresse du résultat désigne, si c'en est une de GitHub. */
export function pullRequestOf(url: string | null | undefined): PullRequest | null {
  const match = url ? PULL.exec(url) : null;
  return match ? { number: Number(match[2]), repo: match[1] ?? "", url: url as string } : null;
}

/** Les minutes de travail, arrondies au-dessus ; null tant que la mission n'a pas de fin. */
export function workMinutes(run: Pick<DeliveryRun, "claimedAt" | "createdAt" | "endedAt">): number | null {
  const start = run.claimedAt ?? run.createdAt;
  if (!run.endedAt || !start) return null;
  const ms = parseServerDate(run.endedAt).getTime() - parseServerDate(start).getTime();
  return Math.max(0, Math.ceil(ms / 60_000));
}

/**
 * Où en est la lecture de la mission après un geste qui a pu la changer : un fichier revient comme avant chez le runner, la
 * relecture est en cours, ou elle a échoué. Absent : elle est à jour. Tant qu'elle ne l'est pas, les tests ne se disent pas
 * passés : ils ont pu devenir périmés.
 */
export type Reread = "reverting" | "reading" | "unread";

function testsCheck(run: DeliveryRun, t: ResultTexts, reread?: Reread): Check {
  const tests = run.tests;
  if (reread === "reverting") return { label: t.testsReverting, value: "", ok: null };
  if (reread === "reading") return { label: t.testsRereading, value: "", ok: null };
  if (reread === "unread") return { label: t.testsUnread, value: "", ok: null };
  if (!tests) return { label: t.noTestCommand, value: "", ok: null };
  if (!tests.ran) return { label: t.testsNotRun, value: t.testsNotRunValue, ok: false };
  // Un fichier remis comme avant après leur passage : leur résultat porte sur une version qui n'existe plus (R139).
  if (tests.stale) return { label: t.testsStale, value: "", ok: null };
  const counted = tests.passedCount != null && tests.total != null;
  const value = counted
    ? fill(t.testsCount, { passed: tests.passedCount as number, total: tests.total as number })
    : tests.passed ? t.testsPassedNoCount : t.testsFailedNoCount;
  return { label: tests.passed ? t.testsRan : t.testsFailed, value, ok: tests.passed };
}

export function resultCard(
  run: DeliveryRun,
  activity: DeliveryRunActivity | undefined,
  issueKey: string | null,
  t: ResultTexts,
  reread?: Reread,
): ResultCardModel {
  const pr = pullRequestOf(run.resultUrl);
  const approvals = activity?.approvals ?? [];
  const asked = approvals.length;
  const answered = approvals.filter((a) => a.status === "ALLOWED" || a.status === "DENIED").length;
  const checks: Check[] = [testsCheck(run, t, reread)];
  if (asked > 0) checks.push({ label: t.requestsAnswered, value: fill(t.requestsCount, { answered, asked }), ok: answered === asked });
  const noChange = changedNothing(run);
  const push = [...(activity?.events ?? [])].reverse().find((e) => e.kind === "exit" && e.tool === "git push");
  const notPushed = push?.text === BRANCH_MOVED ? t.branchMoved : push?.text === BRANCH_DRIFTED ? t.branchDrifted : null;
  const move: Change[] = issueKey ? [{ text: fill(t.moveChange, { key: issueKey }), final: false }] : [];
  const changes: Change[] = pr ? [{ text: fill(t.mergeChange, { number: pr.number }), final: true }, ...move]
    : noChange ? move : [];
  return {
    pr,
    noChange,
    delivered: deliveredLine(run, activity, issueKey, t),
    minutes: workMinutes(run),
    checks,
    notPushed,
    unconfirmed: pr !== null && (activity?.events ?? []).some((e) => e.kind === "exit" && e.tool === PULL_REQUEST_READ),
    changes,
    how: fill(t.howItWasDoneValue, {
      version: run.rulesVersion ?? "?", actions: activity?.events.length ?? 0, asked, answered,
    }),
  };
}

/**
 * Une mission qui n'a rien changé : ni pull request, ni commit sur sa branche. Le serveur lit les mêmes faits avant de
 * terminer l'issue (`MissionResultService.markDone`).
 */
export function changedNothing(run: Pick<DeliveryRun, "resultUrl" | "branch" | "commits">): boolean {
  return !pullRequestOf(run.resultUrl) && !(run.branch && run.commits);
}

/** L'agent à l'essai de R51 : la boucle de TaskForce sur un modèle, qui répond en commentaire. À l'écran, c'est Cortex (R144). */
export const TRIAL_AGENT = "taskforce-agent";

/** La phrase du résultat : la pull request, sinon la branche, sinon le commentaire de l'agent à l'essai, sinon rien. */
export function resultLine(run: DeliveryRun, t: ResultTexts): string {
  const pr = pullRequestOf(run.resultUrl);
  if (pr) return fill(t.pullRequest, { number: pr.number, repo: pr.repo });
  if (run.branch && run.commits) {
    return run.commits === 1 ? fill(t.branchOnlyOne, { branch: run.branch }) : fill(t.branchOnly, { commits: run.commits, branch: run.branch });
  }
  return run.providerKey === TRIAL_AGENT ? t.answeredInComment : t.noChange;
}

const amount = (count: number, one: string, many: string): string | null =>
  count === 0 ? null : count === 1 ? one : fill(many, { count });

/**
 * Ce que la mission a rendu : la pull request ou la branche quand il y en a, sinon ce qu'elle a écrit. « No code change
 * was needed » ne titre pas une mission qui a livré quatre commentaires (recette 1.13, étape 8) : il reste pour celle
 * qui n'a vraiment rien produit.
 */
export function deliveredLine(
  run: DeliveryRun,
  activity: DeliveryRunActivity | undefined,
  issueKey: string | null,
  t: ResultTexts,
): string {
  if (!changedNothing(run) || run.providerKey === TRIAL_AGENT) return resultLine(run, t);
  const events = activity?.events ?? [];
  const documents = documentChanges(events);
  const made = (gesture: (typeof documents)[number]["gesture"]): number => documents.filter((d) => d.gesture === gesture).length;
  const what = [
    amount(made("comment"), t.oneComment, t.comments),
    amount(made("issue"), t.oneIssue, t.issues),
    amount(made("update"), t.oneUpdate, t.updates),
    amount(made("checklist"), t.oneChecked, t.checked),
  ].filter((part): part is string => part !== null);
  if (what.length > 0) {
    const list = what.length > 1 ? `${what.slice(0, -1).join(", ")}${t.and}${what[what.length - 1]}` : what[0];
    return issueKey ? fill(t.deliveredOn, { what: list, key: issueKey }) : fill(t.delivered, { what: list });
  }
  const files = amount(fileChanges(events).length, t.oneFile, t.files);
  return files ? fill(t.delivered, { what: files }) : t.noChange;
}

/** Le compte rendu de l'agent, sans la phrase que le runner met devant celui d'une mission sans commit : elle ne le titre pas. */
export function agentWords(summary: string): string {
  return summary.replace(/^No code change was needed\.\s*/, "");
}

/** En dessous, le reste d'un compte rendu ne vaut pas un clic : il se lit à la suite. */
const SHORT_REST = 140;

/**
 * Un compte rendu en deux : son premier paragraphe (avec le titre qui l'annonce), puis le reste. Un reste court ne se sépare
 * pas, et un bloc de code ne se coupe jamais.
 */
export function leadAndRest(words: string): { lead: string; rest: string } {
  const text = words.trim();
  const blocks = text.split(/\n{2,}/);
  const first = /^#+ [^\n]*$/.test(blocks[0]) ? 2 : 1;
  const lead = blocks.slice(0, first).join("\n\n");
  const rest = blocks.slice(first).join("\n\n");
  return rest.length > SHORT_REST && !lead.includes("```") ? { lead, rest } : { lead: text, rest: "" };
}

/** Combien de paragraphes un texte a : un bloc de code en est un, ses lignes vides comprises ; un titre va avec ce qu'il annonce. */
export function paragraphCount(text: string): number {
  const blocks = text.replace(/```[\s\S]*?(?:```|$)/g, "code").split(/\n\s*\n/).filter((block) => block.trim() !== "");
  return blocks.filter((block) => !/^#+ [^\n]*$/.test(block.trim())).length || blocks.length;
}

/** Le nom de l'agent d'une mission : Cortex suivi de son modèle pour l'agent de TaskForce (R144) ; sinon {@code fallback}. */
export function missionAgentName(run: Pick<DeliveryRun, "providerKey" | "model">, fallback: string): string {
  if (run.providerKey !== TRIAL_AGENT) return fallback;
  return run.model ? `Cortex · ${run.model}` : "Cortex";
}

export { fill as fillText };
