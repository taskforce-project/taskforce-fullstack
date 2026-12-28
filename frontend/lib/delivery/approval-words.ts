import type { DeliveryRunApproval } from "@/lib/api/delivery-service";
import type { CONSTANTS_EN } from "@/lib/constants_en";

// ---------------------------------------------------------------------------
// La demande d'accord dite en mots (R78, séance n°13 ; R46, R49) : ce que l'agent veut faire, pourquoi on la pose, ce
// qui se passe si l'on refuse. La raison vient de la règle qui demande ; une demande d'un runner plus ancien, sans
// action connue, garde le nom de l'outil.
// ---------------------------------------------------------------------------

type MissionTexts = (typeof CONSTANTS_EN)["missions"];
type ActionKey = keyof MissionTexts["actions"];

export interface ApprovalWords {
  /** « Claude Code wants to search the web » */
  title: string;
  will: string;
  why: string;
  ifRefused: string;
}

type Asked = Pick<DeliveryRunApproval, "tool" | "askedBy" | "action" | "reason"> & { readonly summary?: string };

/**
 * Un chemin absolu (`/home/…`, `C:\…`, `\\serveur\…`) : le runner montre ainsi un fichier hors de la copie, par son
 * chemin réel, et un fichier de la copie par son chemin relatif (R159 de #567, M5).
 */
const OUTSIDE = /^(?:[A-Za-z]:[\\/]|[\\/])/;

const isAction = (action: string | null | undefined, t: MissionTexts): action is ActionKey =>
  Boolean(action) && action !== "other" && Object.prototype.hasOwnProperty.call(t.actions, action as string);

/** `want` : l'action en mots, pour une action que les règles ne nomment pas ; à défaut, le nom de l'outil. */
export function approvalWords(approval: Asked, t: MissionTexts, want?: string): ApprovalWords {
  const actor = approval.askedBy === "runner" ? t.taskforce : t.agent;
  const known = isAction(approval.action, t) ? t.actions[approval.action] : null;
  const words = known ?? t.actions.other;
  // Un fichier hors de la copie ne se dit jamais « dans la copie » (R159 de #567, M5).
  const outside = "willOutside" in words && OUTSIDE.test(approval.summary ?? "");
  return {
    title: `${actor} ${t.wantsTo} ${known ? words.want : (want ?? `${words.want} ${approval.tool}`)}`,
    will: outside ? words.willOutside : words.will,
    why: approval.reason?.trim() || t.noRule,
    ifRefused: words.ifRefused,
  };
}

/**
 * Une poussée dont TaskForce n'a pas pu lire la visibilité du dépôt : sa carte ne la dit pas privée (a256b2e sur #609).
 * Lue sur la pull request montrée, sinon sur la demande telle que le runner l'écrit, la visibilité entre parenthèses à la
 * fin (`Push the branch … to … (visibility unknown)`).
 */
export function visibilityUnknown(approval: Pick<DeliveryRunApproval, "action" | "askedBy" | "summary" | "delivery">): boolean {
  if (approval.action !== "git.push") return false;
  if (approval.delivery) return approval.delivery.visibility !== "public" && approval.delivery.visibility !== "private";
  return approval.askedBy === "runner" && / \(visibility unknown\)$/.test(approval.summary.trim());
}

/** Le délai avant qu'une demande sans réponse vaille refus, en minutes entières. */
export function deadlineText(minutesLeft: number, t: MissionTexts): string {
  return minutesLeft <= 1 ? t.noAnswerSoon : t.noAnswerMeansNo.replace("{minutes}", String(minutesLeft));
}

/** Ce qu'une demande dit des personnes qu'une règle de l'entreprise lui demande (R98). */
type Obligations = Pick<DeliveryRunApproval, "waitingFor" | "signatures" | "separate">;

/** Ce qu'une demande tranchée dit de qui l'a tranchée. */
type Decided = Obligations & Pick<DeliveryRunApproval, "status" | "decidedBy" | "signedBy">;

/**
 * Une demande ordinaire : aucune règle de l'entreprise n'y désigne qui accorde (R98). Seule la personne qui a délégué y
 * répond, puisque l'action tourne sur sa machine (`RuleApprovers.ordinary` côté serveur).
 */
export function isOrdinary(approval: Obligations): boolean {
  return (approval.waitingFor?.length ?? 0) === 0 && (approval.signatures ?? 1) <= 1 && !approval.separate;
}

/**
 * Qui a tranché une demande, par son nom, dans l'ordre : chaque personne qui a signé l'accord qu'une règle demande (R98),
 * sinon la personne qui a décidé. Une personne que TaskForce ne connaît plus (son compte supprimé) se dit ainsi, jamais par
 * le nom d'une autre, et jamais par celui de la personne qui a délégué. « you » seulement quand c'est sûr : une demande
 * ordinaire, que seule la personne qui a délégué tranche, lue par elle. Le serveur ne donne que des noms : quand une règle
 * désigne qui accorde, la ligne nomme la personne, même quand c'est elle qui lit.
 */
export function decidersOf(
  approval: Decided,
  words: { readonly someone: string; readonly you?: string },
  readerDelegated = false,
): string[] {
  if (approval.status !== "ALLOWED" && approval.status !== "DENIED") return [];
  if (readerDelegated && words.you && isOrdinary(approval)) return [words.you];
  const signers: ReadonlyArray<string | null> = approval.status === "ALLOWED" ? approval.signedBy ?? [] : [];
  const names = signers.length > 0 ? signers : [approval.decidedBy];
  return [...new Set(names.map((name) => name?.trim() || words.someone))];
}

/** Des noms en une suite : « Sarah Chen », « Sarah Chen and Marcus Webb », « you, Sarah Chen and Marcus Webb ». */
export function namesText(names: readonly string[], and: string): string {
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")}${and}${names[names.length - 1]}`;
}

/** Ce qu'est devenue une demande, pour la chronologie ; null tant qu'elle attend. */
export function approvalOutcome(
  approval: Decided & Pick<DeliveryRunApproval, "scope">,
  t: MissionTexts,
): string | null {
  const who = namesText(decidersOf(approval, t), t.and);
  switch (approval.status) {
    case "ALLOWED":
      return (approval.scope === "MISSION" ? t.outcomeAllowedForMission : t.outcomeAllowed).replace("{who}", who);
    case "DENIED":
      return t.outcomeRefused.replace("{who}", who);
    case "EXPIRED":
      return t.outcomeNoAnswer;
    default:
      return null;
  }
}
