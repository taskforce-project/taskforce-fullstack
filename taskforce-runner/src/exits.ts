import type { Approval, Delivery, Ruling } from "./api.js";
import { decide, type Facts, type RulesBundle } from "./harness/engine/rules-engine.js";

/**
 * Les sorties du bac à sable que fait le runner, après l'agent : pousser la branche, ouvrir la pull request
 * (spécification de la v2, §8.4). Chacune suit sa règle : autorisée, elle part ; refusée, elle reste sur le poste ;
 * demandée, elle attend la décision de la personne qui a délégué, dans TaskForce.
 */

export interface ExitVerdict {
  go: boolean;
  /** Pourquoi, pour le journal et le résumé du run ; sans point final, la phrase qui le cite met le sien. */
  why: string;
  /** La règle qui a décidé, ou qui a demandé ; absente quand aucune ne s'applique. */
  rule?: string;
  /** Sur un refus, la raison de la règle, écrite pour la personne, sans son identifiant (R38) ; le dossier garde la règle. */
  reason?: string;
}

/**
 * Pose la demande dans TaskForce et rend la décision de la personne (`askInTaskForce`, ou un faux dans les tests). La
 * demande porte ce que les règles ont jugé, pour se dire en mots (R78).
 */
export type AskPerson = (tool: string, summary: string, ruling?: Ruling) => Promise<boolean>;

export async function judgeExit(rules: RulesBundle, facts: Facts, tool: string, summary: string, ask: AskPerson): Promise<ExitVerdict> {
  const d = decide(rules, facts);
  const rule = d.rule ? { rule: d.rule.id } : {};
  if (d.effect === "allow") return { go: true, why: `allowed by the rule ${d.rule?.id ?? "?"}`, ...rule };
  if (d.effect === "deny") {
    const reason = (d.rule?.text ?? d.rule?.reason ?? "").replace(/\.\s*$/, "");
    return { go: false, why: `refused by the rule ${d.rule?.id ?? "?"}: ${reason}`, reason, ...rule };
  }
  const allowed = await ask(tool, summary, {
    ...(facts.action ? { action: facts.action } : {}),
    ...(d.rule ? { rule: d.rule.id, reason: d.rule.text ?? d.rule.reason } : {}),
    // Les faits de la sortie : TaskForce la rejuge, et sait qui peut l'accorder (R98).
    facts: [facts],
  });
  const asked = d.rule ? `the rule ${d.rule.id} asks` : "no rule covers it";
  return { go: allowed, why: allowed ? `allowed in TaskForce (${asked})` : `not allowed in TaskForce (${asked})`, ...rule };
}

/** Pose la demande dans TaskForce et la rend telle qu'elle a fini ; nulle quand TaskForce ne l'a pas ouverte. */
export type AskApproval = (tool: string, summary: string, ruling: Ruling) => Promise<Approval | null>;

/** Une poussée jugée ; `agreement` : la personne a accordé la poussée et la pull request ensemble (B2). */
export interface PushVerdict extends ExitVerdict {
  /** L'accord qui couvre aussi la pull request : la demande de la pull request le cite (`coveredBy`). */
  agreement?: number;
  /** La personne a choisi « Push only » : aucune pull request ne s'ouvre, et rien ne se demande pour elle. */
  pushOnly?: boolean;
  /** Une personne l'a accordée dans TaskForce ; absent quand une règle l'a laissée partir sans demander. */
  approved?: boolean;
}

/**
 * La poussée, quand une pull request la suivra (B2) : si les règles la demandent, la personne accorde en une fois la
 * poussée et la pull request telle qu'elle partira (`delivery`), ou la poussée seule, ou rien. Un serveur d'avant ne
 * dit pas ce qu'elle a choisi : l'accord ne vaut que pour la poussée, et la pull request se demande à part, comme avant.
 * `unshownCommits` : une pull request suivra, mais ses commits ne tiennent pas sur la carte ; la carte dit combien partent.
 */
export async function judgePush(
  rules: RulesBundle, facts: Facts, tool: string, summary: string, ask: AskApproval, delivery?: Delivery,
  unshownCommits?: number,
): Promise<PushVerdict> {
  const d = decide(rules, facts);
  const rule = d.rule ? { rule: d.rule.id } : {};
  if (d.effect === "allow") return { go: true, why: `allowed by the rule ${d.rule?.id ?? "?"}`, ...rule };
  if (d.effect === "deny") {
    const reason = (d.rule?.text ?? d.rule?.reason ?? "").replace(/\.\s*$/, "");
    return { go: false, why: `refused by the rule ${d.rule?.id ?? "?"}: ${reason}`, reason, ...rule };
  }
  const approval = await ask(tool, summary, {
    ...(facts.action ? { action: facts.action } : {}),
    ...(d.rule ? { rule: d.rule.id, reason: d.rule.text ?? d.rule.reason } : {}),
    facts: [facts],
    ...(delivery ? { covers: ["pr.open"], delivery } : {}),
    // Sans la pull request, faute de place sur la carte : combien de commits partent, que la carte dit.
    ...(!delivery && unshownCommits !== undefined && unshownCommits > 0 ? { unshownCommits } : {}),
  });
  const allowed = approval?.status === "ALLOWED";
  return {
    go: allowed, why: allowed ? allowedWhy(rules, facts) : `not allowed in TaskForce (${askedBy(d.rule?.id)})`, ...rule,
    ...(allowed ? { approved: true } : {}),
    ...(allowed && delivery && approval?.choice === "PUSH_AND_OPEN" ? { agreement: approval.approvalId } : {}),
    ...(allowed && delivery && approval?.choice === "PUSH_ONLY" ? { pushOnly: true } : {}),
  };
}

function askedBy(rule: string | undefined): string {
  return rule ? `the rule ${rule} asks` : "no rule covers it";
}

/** Pourquoi une sortie que les règles demandent est partie : la phrase d'un accord dans TaskForce, connue avant lui. */
export function allowedWhy(rules: RulesBundle, facts: Facts): string {
  return `allowed in TaskForce (${askedBy(decide(rules, facts).rule?.id)})`;
}

/** Ce que la poussée dit d'elle dans le corps de la pull request, la même phrase avant la demande et après. */
export function pushedLine(branch: string, commits: number, why: string): string {
  return `Pushed the branch \`${branch}\` (${commits} commit${commits > 1 ? "s" : ""}): ${why}.`;
}

/**
 * Ce que la pull request dit d'elle quand la personne a accordé une demande qui la montrait : avec la poussée, ou sur une
 * seconde carte quand l'accord ne la couvrait plus. Vrai dans les deux cas.
 */
export const OPENED_AS_SHOWN = "Opened this pull request: allowed in TaskForce, with this title and this text.";

/**
 * La poussée peut porter aussi sa pull request (B2), le même calcul que le serveur (`DeliveryAgreements.canCover`) : une
 * visibilité connue, privée ou publique, une poussée que les règles demandent, et une pull request qu'elles ne refusent
 * pas sur les faits de la poussée. L'une et l'autre ne demandent que la personne qui a délégué : une règle qui nomme
 * d'autres personnes, ou plus d'une signature, garde la pull request à part. Sinon la carte ne propose pas « Push and
 * open », et la pull request se demande à part.
 */
export function canCover(rules: RulesBundle, pushFacts: Facts): boolean {
  const visibility = pushFacts.repoVisibility;
  if (visibility !== "public" && visibility !== "private") return false;
  const push = decide(rules, pushFacts);
  const opening = decide(rules, { ...pushFacts, action: "pr.open" });
  return push.effect === "ask" && !push.require && opening.effect !== "deny" && !(opening.effect === "ask" && opening.require);
}

/** La visibilité du dépôt telle que GitHub la donne ; null quand elle ne se lit pas. */
export type Visibility = "public" | "private" | null;

/** Combien de fois une poussée se juge de nouveau quand la visibilité du dépôt change entre l'accord et la poussée. */
export const PUSH_ROUNDS = 3;

/**
 * La poussée jugée à la visibilité que la carte dit, puis relue juste avant de pousser : changée depuis, rien ne part, et la
 * poussée se juge de nouveau à la visibilité du moment (la carte se redemande, et dit pourquoi). Après {@link PUSH_ROUNDS}
 * changements, rien ne part. `judge` rend le verdict et ce qui l'accompagne (la livraison montrée), avec le tour d'avant quand
 * il y en a un : la visibilité qu'il disait et son verdict ; `changed` est appelé pour chaque accord que la visibilité a rendu caduc.
 * La pull request se juge de même entre son accord et son ouverture (`exit` : `opening`).
 */
export async function judgeAtVisibility<T extends { push: PushVerdict }>(
  visibility: () => Promise<Visibility>,
  judge: (shown: Visibility, before: Before | undefined) => Promise<T>,
  changed: (judged: T, shown: Visibility, now: Visibility) => Promise<void>,
  exit: "push" | "opening" = "push",
): Promise<T & { shown: Visibility }> {
  let shown = await visibility();
  let before: Before | undefined;
  for (let round = 1; ; round++) {
    const judged = await judge(shown, before);
    if (!judged.push.go) return { ...judged, shown };
    const now = await visibility();
    if (now === shown) return { ...judged, shown };
    await changed(judged, shown, now);
    if (round >= PUSH_ROUNDS) {
      return { ...judged, push: { go: false, why: `the repository's visibility changed ${round} times between the approval and the ${exit}` }, shown: now };
    }
    before = { visibility: shown, push: judged.push };
    shown = now;
  }
}

/** Le tour d'avant d'une poussée que la visibilité a rendue caduque : ce qu'il disait du dépôt, et son verdict. */
export interface Before {
  visibility: Visibility;
  push: PushVerdict;
}

/**
 * La fin de la demande d'une poussée redemandée parce que la visibilité a changé depuis le tour d'avant : « when you approved »
 * quand une personne l'avait accordée, « when the rules allowed it » quand une règle l'avait laissée partir sans demander. La
 * carte la lit pour dire pourquoi elle se redemande. Vide au premier tour.
 */
export function visibilityAgain(before: Before | undefined, now: Visibility): string {
  if (!before) return "";
  const word = (visibility: Visibility): string => visibility ?? "of unknown visibility";
  return `: the repository was ${word(before.visibility)} when ${before.push.approved ? "you approved" : "the rules allowed it"}, it is ${word(now)} now`;
}

/**
 * L'accord couvre encore la pull request : la personne l'a accordée avec la poussée, et la visibilité relue juste avant
 * l'ouverture est celle que la carte a montrée. Privé devenu public, ou l'inverse : une nouvelle demande.
 */
export function stillCovered(push: PushVerdict, shown: string | null, now: string | null): boolean {
  return push.agreement !== undefined && (now === "public" || now === "private") && now === shown;
}

/** Les faits d'une sortie vers le dépôt : la visibilité seulement quand on la connaît (sinon aucune règle qui la demande ne s'applique). */
export function exitFacts(action: "git.push" | "pr.open", branch: string, visibility: "public" | "private" | null): Facts {
  return { action, branch, ...(visibility ? { repoVisibility: visibility } : {}) };
}

/** Ce qu'il faut pour juger la pull request qui suit une poussée partie ({@link judgeOpening}). */
export interface OpeningInput {
  branch: string;
  repo: string;
  /** Le verdict de la poussée, son accord quand la personne a choisi « Push and open ». */
  push: PushVerdict;
  /** La pull request que la carte de la poussée a montrée, quand l'accord la couvre. */
  delivery?: Delivery;
  /** La visibilité que la carte de la poussée a dite, et celle relue après la poussée. */
  shown: Visibility;
  now: Visibility;
  /** La visibilité relue juste avant d'ouvrir, après l'accord de la pull request. */
  visibility: () => Promise<Visibility>;
  /** Les faits de la session (ce que l'agent a eu du dehors), ajoutés à ceux de la sortie. */
  session: Facts;
  /** La pull request telle qu'elle partira, quand elle se demande seule : son titre, son corps, sa tête, ses commits. */
  alone: () => Delivery;
  /** Les commits d'une poussée qui ne tenaient pas sur la carte : la carte de la pull request dit combien partent. */
  unshown?: number;
  ask: AskPerson;
  /** Chaque verdict, pour le journal et le dossier. */
  trace: (verdict: ExitVerdict) => Promise<void>;
  warn: (line: string) => void;
}

/**
 * La pull request qui suit une poussée partie : couverte par l'accord de la poussée tant que la visibilité est celle que la
 * carte a montrée ; sinon jugée par les règles, et demandée seule avec son texte quand elles demandent. Elle se juge à la
 * visibilité relue après la poussée, puis de nouveau après son accord, juste avant de l'ouvrir : la personne peut mettre
 * des minutes à répondre, et un dépôt devenu public entre-temps ne reçoit pas une pull request accordée en privé ; elle se
 * redemande à la visibilité du moment, comme la poussée ({@link judgeAtVisibility}).
 */
export async function judgeOpening(rules: RulesBundle, o: OpeningInput): Promise<{ pr: PushVerdict; covered: boolean; alone?: Delivery }> {
  let read = false;
  const word = (visibility: Visibility): string => visibility ?? "of unknown visibility";
  const judged = await judgeAtVisibility(
    async () => {
      if (read) return o.visibility();
      read = true;
      return o.now;
    },
    async (seen, before) => {
      const covered = before === undefined && o.delivery !== undefined && stillCovered(o.push, o.shown, seen);
      // La visibilité a changé depuis l'accord : la pull request se redemande, et la carte dit pourquoi.
      const changed = before !== undefined ? visibilityAgain(before, seen)
        : o.push.agreement !== undefined && !covered ? `: the repository was ${word(o.shown)} when you approved, it is ${word(seen)} now` : "";
      if (changed) o.warn(`Pull request asked again${changed}.`);
      const facts = { ...exitFacts("pr.open", o.branch, seen), ...o.session };
      const asks = decide(rules, facts).effect === "ask";
      const alone = !covered && asks ? o.alone() : undefined;
      // Ses commits ne tenaient pas sur la carte de la poussée : celle de la pull request dit combien partent.
      const count = alone && (alone.commits ?? []).length === 0 && o.unshown !== undefined && o.unshown > 0 ? { unshownCommits: o.unshown } : {};
      const verdict = await judgeExit(rules, facts, "gh pr create",
        `Open a pull request from ${o.branch} on ${o.repo} (${seen ?? "visibility unknown"})${changed}`,
        covered ? (tool, summary, ruling) => o.ask(tool, summary, { ...ruling, coveredBy: o.push.agreement, delivery: o.delivery })
          : alone ? (tool, summary, ruling) => o.ask(tool, summary, { ...ruling, delivery: alone, ...count }) : o.ask);
      await o.trace(verdict);
      const pr: PushVerdict = { ...verdict, ...(asks && verdict.go ? { approved: true } : {}) };
      return { push: pr, covered, alone };
    },
    async (_judged, was, later) => {
      const why = `the repository was ${word(was)} when it was allowed, it is ${word(later)} now: no pull request was opened`;
      o.warn(`Pull request judged again: ${why}.`);
      await o.trace({ go: false, why });
    },
    "opening",
  );
  return { pr: judged.push, covered: judged.covered, ...(judged.alone ? { alone: judged.alone } : {}) };
}
