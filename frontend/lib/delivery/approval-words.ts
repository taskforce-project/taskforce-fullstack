import type { DeliveryRunApproval, NotCovered, PullRequestDelivery } from "@/lib/api/delivery-service";
import type { CONSTANTS_EN } from "@/lib/constants_en";
import { namedPlainly } from "@/lib/delivery/approval-command";
import { fillText } from "@/lib/delivery/result-card";
import { parseServerDate } from "@/lib/utils/server-date";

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
  /** La phrase ne nomme pas la commande : la boîte de la commande la montre alors, ouverte. */
  openCommand?: boolean;
  /** Un oui qui dure au-delà de cette demande : la carte compacte, sans la phrase entière, le dit à côté de ses boutons. */
  kept?: string;
}

type Asked = Pick<DeliveryRunApproval, "tool" | "askedBy" | "action" | "reason"> & { readonly summary?: string };

/**
 * Un chemin absolu (`/home/…`, `C:\…`, `\\serveur\…`) : le runner montre ainsi un fichier hors de la copie, par son
 * chemin réel, et un fichier de la copie par son chemin relatif (R159 de #567, M5).
 */
const OUTSIDE = /^(?:[A-Za-z]:[\\/]|[\\/])/;

const isAction = (action: string | null | undefined, t: MissionTexts): action is ActionKey =>
  Boolean(action) && action !== "other" && Object.prototype.hasOwnProperty.call(t.actions, action as string);

/** La demande que TaskForce fait lui-même pour lancer les tests du projet, après l'agent (`runProjectTests` du runner). */
const PROJECT_TESTS = "Run the project's tests";
/**
 * Cette demande, telle que le runner l'écrit : « `npm test` in acme/web, on your computer: … ». Lue jusqu'à sa fin fixe, au
 * plus long : la commande est tout ce qui se tient entre le premier accent grave et le dernier.
 */
const TEST_REQUEST = /^`([\s\S]+)` in [^,]+, on your computer: it runs the code of this branch, the agent.s included$/;
/** Au-delà, la commande ne se lit plus dans une phrase. */
const NAMED_LENGTH = 80;
/** Ce qu'une phrase montre tel quel : des caractères ASCII visibles, sans accent grave, et des espaces seuls. */
const PLAIN_COMMAND = /^[!-_a-~]+(?: [!-_a-~]+)*$/;

/** La commande que la phrase peut nommer, entière ; null quand la demande a une autre forme, ou qu'une phrase la montrerait mal. */
function namedCommand(summary: string | undefined): string | null {
  const command = TEST_REQUEST.exec(summary ?? "")?.[1] ?? "";
  return command.length <= NAMED_LENGTH && PLAIN_COMMAND.test(command) ? command : null;
}

/** `want` : l'action en mots, pour une action que les règles ne nomment pas ; à défaut, le nom de l'outil. */
export function approvalWords(approval: Asked, t: MissionTexts, want?: string): ApprovalWords {
  const actor = approval.askedBy === "runner" ? t.taskforce : t.agent;
  const known = isAction(approval.action, t) ? t.actions[approval.action] : null;
  const words = known ?? t.actions.other;
  if (!known && approval.askedBy === "runner" && approval.tool === PROJECT_TESTS) {
    const tests = t.projectTests;
    const command = namedCommand(approval.summary);
    return {
      title: `${actor} ${t.wantsTo} ${want ?? `${words.want} ${approval.tool}`}`,
      will: fillText(tests.will, { command: command ?? tests.command }),
      why: approval.reason?.trim() || tests.why,
      ifRefused: tests.ifRefused,
      openCommand: command === null,
      kept: tests.kept,
    };
  }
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
 * Une poussée dont TaskForce n'a pas pu lire la visibilité du dépôt : sa carte ne la dit pas privée.
 * Lue sur la pull request montrée, sinon sur la demande telle que le runner l'écrit, la visibilité entre parenthèses à la
 * fin (`Push the branch … to … (visibility unknown)`).
 */
export function visibilityUnknown(approval: Pick<DeliveryRunApproval, "action" | "askedBy" | "summary" | "delivery">): boolean {
  if (approval.action !== "git.push") return false;
  if (approval.delivery) return approval.delivery.visibility !== "public" && approval.delivery.visibility !== "private";
  // Une carte redemandée ajoute après la visibilité ce qui a changé depuis l'accord.
  return approval.askedBy === "runner" && / \(visibility unknown\)(?:$|: )/.test(approval.summary.trim());
}

/** Au-delà, la poussée se demande seule : la carte ne montrerait pas tout ce qui part (`DeliveryAgreements`). */
const MAX_COMMITS = 100;

/** Ce qui part, morceau par morceau : la phrase de tête et ses pastilles disent les mêmes. */
export interface LeavesParts {
  /** « 4 commits » ; null quand la carte ne sait pas combien. */
  readonly commits: string | null;
  /** « 3 files » ; null quand le runner ne le dit pas. */
  readonly files: string | null;
  /** Le runner n'a pas pu compter les fichiers : la carte le dit sur sa ligne ; null sinon. */
  readonly uncounted: string | null;
  /** « public », « private » ou « visibility unknown ». */
  readonly visibility: string;
}

/**
 * Les nombres et la visibilité de ce qui part. `unshown` : une pull request qui se demande seule après une poussée dont les
 * commits ne tenaient pas sur la carte ; elle ne les liste pas, et dit combien partent.
 */
export function leavesParts(delivery: PullRequestDelivery, t: MissionTexts, unshown?: number | null): LeavesParts {
  const w = t.delivery.leaves;
  const listed = delivery.commits?.length ?? 0;
  const commits = listed > 0 ? listed : unshown && unshown > 0 ? unshown : 0;
  const files = delivery.files;
  return {
    commits: commits > 0 ? (commits === 1 ? w.commitOne : fillText(w.commits, { count: commits.toLocaleString("en-US") })) : null,
    files: typeof files === "number" ? (files === 1 ? w.fileOne : fillText(w.files, { count: files.toLocaleString("en-US") })) : null,
    uncounted: typeof files !== "number" && delivery.filesUnknown === true ? w.filesUnknown : null,
    visibility: delivery.visibility === "public" ? w.public : delivery.visibility === "private" ? w.private : w.unknown,
  };
}

/**
 * La première ligne d'une carte de livraison, avant le texte de la pull request : ce qui part, en dix secondes. « 1 commit,
 * 3 files, from tf/web-12 into main on acme/web, public » : la branche part sous son nom, et la pull request propose de la
 * fusionner dans la base. Le nombre de fichiers manque quand le runner ne le dit pas, la branche quand le serveur ne la dit pas.
 */
export function leavesLine(delivery: PullRequestDelivery, t: MissionTexts, unshown?: number | null): string {
  const w = t.delivery.leaves;
  const { commits, files, visibility } = leavesParts(delivery, t, unshown);
  const base = namedPlainly(delivery.base);
  const repo = namedPlainly(delivery.repo);
  return [
    commits,
    files,
    delivery.branch ? fillText(w.fromInto, { branch: namedPlainly(delivery.branch), base, repo }) : fillText(w.into, { base, repo }),
    visibility,
  ].filter((part): part is string => part !== null).join(", ");
}

/** Une poussée dont les commits ne tiennent pas sur la carte : combien partent, et que la pull request se demandera après. */
export function unshownLine(count: number, t: MissionTexts): string {
  const d = t.delivery;
  if (count > MAX_COMMITS) return fillText(d.unshownMany, { count: count.toLocaleString("en-US") });
  return count === 1 ? d.unshownLongOne : fillText(d.unshownLong, { count: count.toLocaleString("en-US") });
}

/**
 * Pourquoi une pull request se demande alors que la personne l'avait accordée avec sa poussée, en une phrase, à l'heure de
 * cet accord. Une raison qu'un serveur plus récent nomme se dit comme le reste : jamais un code brut.
 */
export function againLine(notCovered: NotCovered, t: MissionTexts): string {
  const w = t.delivery.again;
  const time = notCovered.allowedAt
    ? parseServerDate(notCovered.allowedAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : "?";
  const was = notCovered.allowedVisibility === "public" ? w.public : w.private;
  switch (notCovered.reason) {
    case "late": return fillText(w.late, { time });
    case "changed": return fillText(w.changed, { time });
    case "rules": return fillText(w.rules, { time });
    case "used": return fillText(w.used, { time });
    // La visibilité d'alors est connue : l'accord ne couvre qu'un dépôt privé ou public. Celle de maintenant, la carte la montre.
    case "visibility": return fillText(w.visibility, { time, was });
    default: return fillText(w.other, { time });
  }
}

/**
 * Une poussée, ou la pull request qui la suit, que le runner redemande parce que la visibilité du dépôt a changé depuis
 * l'accord : il le relit juste avant de pousser, puis avant la pull request, et l'écrit à la fin de la demande
 * (« …: the repository was private when you approved, it is public now »). Une poussée qu'une règle avait laissée partir
 * sans demander le dit autrement (« when the rules allowed it ») : personne ne l'avait accordée. La phrase de tête le dit ;
 * null sinon.
 */
export function visibilityAgainLine(approval: Pick<DeliveryRunApproval, "action" | "askedBy" | "summary">, t: MissionTexts): string | null {
  if (approval.askedBy !== "runner" || (approval.action !== "git.push" && approval.action !== "pr.open")) return null;
  const said = /: the repository was (public|private|of unknown visibility) when (you approved|the rules allowed it), it is (public|private|of unknown visibility) now$/
    .exec(approval.summary.trim());
  if (!said) return null;
  const w = t.delivery.again;
  const word = (v: string) => (v === "public" ? w.public : v === "private" ? w.private : w.unread);
  const push = approval.action === "git.push";
  const byRules = said[2] === "the rules allowed it";
  // Une règle ne laisse partir qu'une poussée : une pull request que l'accord de la poussée couvrait, une personne l'a accordée.
  if (byRules && !push) return null;
  const unread = said[3] === "of unknown visibility";
  const text = byRules ? (unread ? w.pushVisibilityRulesUnread : w.pushVisibilityRules)
    : push ? (unread ? w.pushVisibilityUnread : w.pushVisibility) : (unread ? w.pullRequestVisibilityUnread : w.pullRequestVisibility);
  return fillText(text, { was: word(said[1]), now: word(said[3]) });
}

/** Le délai avant qu'une demande sans réponse vaille refus, en minutes entières. */
export function deadlineText(minutesLeft: number, t: MissionTexts): string {
  return minutesLeft <= 1 ? t.noAnswerSoon : fillText(t.noAnswerMeansNo, { minutes: minutesLeft });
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
      return fillText(approval.scope === "MISSION" ? t.outcomeAllowedForMission : t.outcomeAllowed, { who });
    case "DENIED":
      return fillText(t.outcomeRefused, { who });
    case "EXPIRED":
      return t.outcomeNoAnswer;
    default:
      return null;
  }
}
