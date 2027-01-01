import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { MAX_FACT, type Approval, type AskedBy, type Ruling, type WorkPlace } from "./api.js";
import { readCommand } from "./harness/command-line.js";
import { decide, decideAll, type Decision, type Facts, type Rule, type RulesBundle } from "./harness/engine/rules-engine.js";
import type { Exposure } from "./harness/exposure.js";
import { carriesSecret, changesTaskForce, inputCarriesSecret, toolFacts, withhold } from "./harness/facts.js";
import { binding, bindingCall } from "./harness/verifier/binding.js";
import { leavesCopy, runsGitConfig } from "./harness/verifier/commands.js";
import type { ProvidedSource } from "./harness/verifier/sources.js";
import { inputHash, sensitivePath, sha256, written, type Written } from "./harness/written.js";
import { log } from "./log.js";
import { approvalText, MAX_APPROVAL_TEXT, toolLabel, toolParts } from "./stream.js";

/**
 * La porte locale de Claude Code (spécification de la v2, §7.1), deux hooks HTTP servis par ce serveur local :
 * - `PreToolUse`, avant chaque action : les règles de la mission la jugent sur place. Ce qu'elles autorisent ou refusent
 *   se tranche aussitôt ; ce qu'elles demandent est demandé ici même : le serveur ouvre la demande dans TaskForce, attend
 *   la décision de la personne qui a délégué, puis répond autoriser ou refuser. Aucune action ne repart sans décision :
 *   ce que les règles demandent, la personne le décide avant que l'action parte, quelles que soient les permissions
 *   propres de Claude Code. Au-delà d'un plafond par mission, un changement dans TaskForce que les règles autorisent se
 *   demande de la même façon (R110) ;
 * - `PermissionRequest` (OSS-5.4), en secours : ce que Claude Code demande encore (un outil que la personne a autorisé
 *   d'avance sur son poste, `allowedInAdvance`, dont les demandes lui reviennent) est demandé de la même façon ;
 * - `ConfigChange`, quand les réglages de la personne changent pendant la mission : le changement n'est pas appliqué à
 *   la session, et le runner décide s'il arrête la mission (`onConfigChange`, guard.ts).
 *
 * Chaque appel `PreToolUse` reçu est noté par son `tool_use_id` : le runner vérifie dans la sortie de Claude Code que
 * chaque action est bien passée par ici (`passedGate`, stream.ts).
 *
 * - `PostToolUse` et `PostToolUseFailure`, après chaque outil du serveur MCP de TaskForce : la réponse dit ce qu'elle
 *   rend du dehors, et Claude Code attend ce hook avant de la rendre à l'agent. Un hook qui échoue ou expire laisse
 *   passer la réponse sans qu'elle soit lue : la sortie de Claude Code le montre (`streamed`), et elle compte alors comme
 *   un texte du dehors entier.
 *
 * Refus par défaut, à chaque maillon : TaskForce injoignable, demande expirée, réponse illisible, ou délai du hook
 * dépassé (Claude Code refuse alors de lui-même, vérifié sur la CLI 2.1.293).
 *
 * Le serveur n'écoute que sur 127.0.0.1, sur un port libre, et exige un jeton aléatoire propre au run, transmis à
 * Claude Code par une variable d'environnement (jamais écrit dans un fichier).
 */

/** Ce que le serveur attend de l'API TaskForce (le client réel, ou un faux dans les tests). */
export interface ApprovalApi {
  requestApproval(runId: number, tool: string, summary: string, askedBy?: AskedBy, ruling?: Ruling): Promise<Approval>;
  approvalStatus(runId: number, approvalId: number): Promise<Approval>;
}

/** Qui fait un appel, tel que le hook le dit : l'appel (`tool_use_id`), son sous-agent (`agent_id`, absent pour l'agent principal). */
export interface Caller {
  id?: string;
  agent?: string;
  tool?: string;
}

export interface ApprovalServerOptions {
  /** Les règles de la mission : le hook `PreToolUse` juge chaque action avec elles, sur place. */
  rules?: RulesBundle;
  /**
   * Chaque décision prise sur place, avec l'entrée de l'outil, les faits jugés et le dossier où Claude Code est alors, pour la
   * trace : le dossier les garde pour qu'un tiers rejuge l'action avec le paquet exporté (TF-J2-7).
   */
  onDecision?: (tool: string, decision: Decision, input: unknown, facts: Facts[], cwd: string, work?: WorkPlace) => void;
  /**
   * Une action que le runner n'a pas su juger (une erreur, une entrée trop longue pour être lue) : elle est refusée, et la
   * trace garde ce refus, sans règle ni faits.
   */
  onUnjudged?: (tool: string, work?: WorkPlace) => void;
  /** Avant d'ouvrir une demande dans TaskForce : la trace en attente part d'abord, le dossier garde l'ordre réel. */
  beforeAsk?: () => Promise<void>;
  /** Une action que la personne a déjà autorisée pour toute la mission (R46) passe sans redemander : la trace le dit. */
  onMissionAllowed?: (tool: string, rule: string, input: unknown, cwd: string, work?: WorkPlace) => void;
  /**
   * Les outils que la personne autorise d'avance sur son poste (`agent.extraAllowedTools`, forme de Claude Code :
   * `Bash(mvn test *)`). Ce que les règles demandent pour ces outils revient aux permissions de Claude Code : autorisé
   * d'avance, l'appel passe ; sinon il arrive au hook `PermissionRequest`. Un refus des règles tient toujours.
   */
  allowedInAdvance?: string[];
  /**
   * Plafond par mission des changements de l'agent dans TaskForce (R110, séance n°16) : ceux que les règles autorisent
   * passent sans demander jusqu'à ce nombre ; au-delà, chacun se demande comme une règle qui demande, et un accord pour
   * la mission lève le plafond pour le reste de la mission. Absent : pas de plafond.
   */
  maxTaskForceChanges?: number;
  /**
   * Ce que la mission a en main pour le socle (R158) : ses faits s'ajoutent à ceux de chaque action, et une action qui
   * rapporte un contenu de dehors, une fois partie, s'y ajoute. Absent : aucun de ces faits.
   */
  exposure?: Exposure;
  /**
   * Combien de temps un appel jugé pendant qu'un appel à TaskForce n'est pas lu attend que la sortie de Claude Code le
   * montre (`streamed`). Par défaut, {@link STREAM_WAIT_MS}.
   */
  streamWaitMs?: number;
  /**
   * Le serveur garde le résultat d'une commande sortie de la copie (`output`) : la mission compte ce qu'elle rapporte dès que
   * l'agent le reçoit, et le dossier dit quand. Sinon, dès que la commande part : le dossier n'aurait pas de quoi le dire.
   */
  keepsOutputs?: boolean;
  /** L'agent a reçu le résultat d'une commande sortie de la copie (`seen`), ou il compte comme reçu : au dossier. */
  onOutput?: (tool: string, input: unknown, seen: boolean, work?: WorkPlace) => void;
  /**
   * La place d'un appel dans l'arbre du travail (work-tree.ts), pour ce que la trace et la demande en disent. Absent : le
   * serveur ne garde pas l'arbre, et rien n'en part.
   */
  place?: (caller: Caller) => WorkPlace | undefined;
  /** Le temps qu'un outil a pris, tel que Claude Code le donne après l'appel ; rien quand il ne le donne pas. */
  onToolTime?: (id: string, durationMs: number) => void;
  /** Où Claude Code dit garder la conversation de la mission, à chaque hook. */
  onTranscript?: (path: string) => void;
  /**
   * La mission s'arrête (R159 de #551, troisième tour, c-c) : dès que ce signal tombe, le hook refuse toute action, avant
   * même que Claude Code ne soit arrêté ; rien ne tourne après le plafond sans être dit.
   */
  stopped?: AbortSignal;
  /**
   * Les sources fournies de la mission, quand TaskForce les donne (ADR-032) : une page lue dit si son adresse en est une,
   * et le socle ne demande pas une page qu'une personne a fournie.
   */
  sources?: readonly ProvidedSource[];
  /** L'issue de la mission : une ligne cochée de sa checklist le dit dans ses faits. */
  missionIssue?: number;
  /**
   * Les réglages de la personne changent pendant la mission (hook `ConfigChange`) : le serveur refuse toujours le
   * changement ; le runner décide, lui, s'il touche la porte et arrête la mission.
   */
  onConfigChange?: (source: string, filePath: string | null) => void;
  /** Attente maximale d'une décision ; au-delà, refus. */
  waitMs: number;
  /** Intervalle de lecture de la décision. */
  pollMs?: number;
}

const DENIED_BY_PERSON = "Denied in TaskForce: the person who delegated this task did not allow this action. Do not retry "
  + "it; find another way or explain in your summary what you needed.";

const STOPPED = "Denied: TaskForce stopped this mission (its record is full, or the mission was closed). Stop here: no "
  + "action runs any more.";

/**
 * Le plafond des changements dans TaskForce (R110) : son nom dans la trace, et la portée d'un accord pour la mission
 * qui le lève. Les deux-points le distinguent de toute règle du paquet (`^[a-z0-9][a-z0-9-]+$`) : un accord donné à
 * une règle ne lève pas le plafond.
 */
export const CHANGES_CAP = "cap:taskforce-changes";

/**
 * Une demande d'accord ne part jamais sur un fait coupé (R159 de #551, troisième tour, C1) : le serveur la rejuge sur les
 * faits qu'il reçoit, coupés à {@link MAX_FACT} pour tenir au dossier, et ce qu'une règle de l'entreprise vise peut se
 * trouver au-delà. Une action dont un fait est plus long se refuse sans rien demander, et l'agent apprend qu'il doit la
 * découper. La décision va au dossier, avec le fait coupé et l'empreinte de l'entrée entière.
 */
export const TOO_LONG_TO_ASK = "cap:fact-length";

/**
 * Une demande d'accord montre l'action en entier (approvalText), et TaskForce en garde {@link MAX_APPROVAL_TEXT}
 * caractères : la personne accorde ce qu'elle lit. Une action plus longue se refuse de même, sans rien demander ; la
 * décision va au dossier sous ce nom.
 */
export const TOO_LONG_TO_SHOW = "cap:approval-length";

/**
 * Un seul message à l'agent pour les deux refus : il découpe l'action dans les deux cas. Les bornes comptent en unités
 * UTF-16, et le message le dit ; « actions », car une adresse ou un outil MCP dépassent aussi (R159 de #567, L3 et L7).
 */
const TOO_LONG = `Denied: this action is too long for TaskForce to have it approved (one part of it longer than ${MAX_FACT}, `
  + `or all of it longer than ${MAX_APPROVAL_TEXT}, counted in UTF-16 units). Split it into shorter actions and run them `
  + "one after the other.";

/** Le refus d'une action trop longue, sous le nom de ce qui dépasse : un de ses faits, ou l'action entière. */
function tooLongRule(id: typeof TOO_LONG_TO_ASK | typeof TOO_LONG_TO_SHOW): Rule {
  return {
    id, when: {}, class: "irreversible", effect: "deny", inverse: null, owner: "runner", review: "",
    reason: id === TOO_LONG_TO_ASK
      ? `One part of this action is longer than the ${MAX_FACT} characters TaskForce keeps: the person asked could not `
        + "see all of it, and TaskForce could not judge it again."
      : `This action is longer than the ${MAX_APPROVAL_TEXT} characters TaskForce shows whole: the person asked could not `
        + "see all of it.",
  };
}

/**
 * Une lecture du web dont l'adresse ou la requête dépasse ce que le dossier garde (ADR-032) : rien ne sort sans être gardé
 * entier, même quand les règles la permettent. Une adresse de cette taille sert à emporter des données, pas à lire une page.
 */
function tooLongToKeep(): Rule {
  return {
    id: TOO_LONG_TO_ASK, when: {}, class: "irreversible", effect: "deny", inverse: null, owner: "runner", review: "",
    reason: `This web address or query is longer than the ${MAX_FACT} characters TaskForce keeps: it would leave without being `
      + "kept whole in the record, so it doesn't leave.",
  };
}

/**
 * Un agent ne change pas les réglages de git : ils disent où la branche part, et quels programmes git lance. Une commande
 * dont un morceau lance `git config` se refuse sans rien demander, même quand une règle de l'espace la permet ; le refus
 * de Claude Code (`DENIED_TOOLS`) ne lit que le début de la commande. La décision va au dossier sous ce nom.
 */
export const GIT_SETTINGS = "cap:git-settings";

const GIT_SETTINGS_RULE: Rule = {
  id: GIT_SETTINGS, when: {}, class: "irreversible", effect: "deny", inverse: null, owner: "runner", review: "",
  reason: "TaskForce does not let an agent change git's settings (git config).",
};

/**
 * Une commande de Bash ou de PowerShell dont un morceau lance `git config` ({@link runsGitConfig}). L'accent grave de
 * PowerShell échappe le caractère qui le suit : le nom se lit sans lui.
 */
export function changesGitSettings(tool: string, toolInput: unknown): boolean {
  if (tool !== "Bash" && tool !== "PowerShell") return false;
  const given = toolInput && typeof toolInput === "object" ? (toolInput as Record<string, unknown>).command : undefined;
  if (typeof given !== "string") return false;
  const line = tool === "PowerShell" ? given.replaceAll("`", "") : given;
  return readCommand(line).commands.some((piece) => runsGitConfig(piece.words.map((word) => word.text)));
}

/** Un fait plus long que ce que le dossier garde : aucune demande d'accord ne part sur lui. */
export function tooLongToAsk(facts: readonly Facts[]): boolean {
  return facts.some((part) => Object.values(part).some((value) => typeof value === "string" && value.length > MAX_FACT));
}

/** Une lecture du web : une recherche ou une page (ADR-032). */
function readsTheWeb(facts: readonly Facts[]): boolean {
  return facts.some((part) => part.action === "web.fetch" || part.action === "web.search");
}

/** La réponse au hook `PreToolUse` pour une action trop longue pour être accordée. */
export function tooLongAnswer(): Record<string, unknown> {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: TOO_LONG } };
}

/** Le plafond atteint, demandé comme par une règle, avec une raison que la personne lit. */
function changesCap(made: number, cap: number): Rule {
  return {
    id: CHANGES_CAP, when: {}, class: "reversible-exit", effect: "ask", inverse: null, owner: "runner", review: "",
    reason: `Claude Code has already made ${made} changes to TaskForce in this mission. `
      + `Past ${cap}, it asks before each one.`,
  };
}

/**
 * Réponse du hook `PreToolUse` à une décision des règles qui autorise ou refuse. Ce qu'elles demandent ne passe pas
 * par ici : la personne décide d'abord ({@link preToolUseAnswer}). Un « ask » rendu à Claude Code finirait en refus
 * sans interface ; une action laissée sans décision suivrait les permissions de Claude Code au lieu des règles.
 */
export function preToolUseDecision(decision: { effect: "allow" | "deny"; rule: Rule | null }): Record<string, unknown> {
  const reason = decision.rule
    ? `${decision.effect === "deny" ? "Denied" : "Allowed"} by the TaskForce rule ${decision.rule.id}: ${decision.rule.reason}`
    : decision.effect === "deny"
      ? "Denied: the runner could not judge this action."
      : "Internal tool of the agent, with no effect outside the session.";
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: decision.effect,
      permissionDecisionReason: decision.effect === "deny"
        ? `${reason} Do not retry it; find another way or explain in your summary what you needed.`
        : reason,
    },
  };
}

/** Réponse du hook `PreToolUse` après la décision de la personne, pour une action que les règles demandent. */
export function preToolUseAnswer(allow: boolean): Record<string, unknown> {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: allow ? "allow" : "deny",
      permissionDecisionReason: allow ? "Allowed in TaskForce by the person who delegated this task." : DENIED_BY_PERSON,
    },
  };
}

// Une décision qui lie, et un appel qui lie : définis avec le vérificateur, qui rejuge un accord pour la mission (e-c).
export { binding, bindingCall };

/** Le programme d'une commande simple, tel qu'elle le nomme : `./outil` n'est pas l'`outil` que le shell trouve seul. */
function program(command: string): string | null {
  return readCommand(command).commands[0]?.words[0]?.text || null;
}

/**
 * La portée d'une ligne que la porte ne lit pas à coup sûr : elle peut lancer autre chose que les programmes qu'elle nomme, et
 * l'accord ne couvre qu'elle, depuis ce dossier. Null pour toute autre action.
 */
function unreadScope(tool: string, toolInput: unknown, cwd: string): string | null {
  const command = tool === "Bash" ? (toolInput as { command?: unknown } | null)?.command : undefined;
  if (typeof command !== "string" || readCommand(command).sure) return null;
  return `shell:${sha256(`${cwd}\n${command}`)}`;
}

/**
 * L'outil d'un appel ; pour un sous-agent isolé, avec l'endroit où il travaille : `worktree` reste sur ce poste, `remote`
 * le quitte. Le dossier de la mission garde la portée : une autre valeur, que l'agent écrit, n'y entre pas.
 */
function callName(tool: string, toolInput: unknown): string {
  const isolation = tool === "Agent" || tool === "Task" ? (toolInput as { isolation?: unknown } | null)?.isolation : null;
  return isolation === "worktree" || isolation === "remote" ? `${tool}:${isolation}` : tool;
}

/**
 * La portée d'un morceau qui demande : la règle qui demande ; sans règle, l'action, et pour une commande son programme.
 * Un morceau qu'on ne sait pas borner (hors de la copie, ou que le shell change) a perdu son action (facts.ts) : il
 * garde une portée à lui, qui ne couvre pas le même programme dans la copie.
 */
function partScope(decision: Decision, facts: Facts, tool: string): string {
  if (decision.rule) return decision.rule.id;
  const name = program(facts.command ?? "");
  if (facts.action === "shell") return name ? `shell:${name}` : "shell";
  if (facts.action) return facts.action;
  if (facts.command !== undefined) return name ? `shell:${name}:unbounded` : "shell:unbounded";
  if (facts.path !== undefined) return `${facts.tool ?? tool}:unbounded`;
  return tool;
}

/**
 * Ce qu'un accord « pour cette mission » couvre ensuite (R46), morceau par morceau : pour chaque morceau qui demande, la
 * règle qui demande ; sans règle, la même action, et pour une commande le même programme (autoriser `npm install`
 * laisse passer `npm`, pas `curl`). Une commande composée porte la portée de chacun des morceaux qui demandent : un
 * accord pour la mission couvre chacun d'eux, et une commande ne passe ensuite sans demande que si chacun de ses
 * morceaux qui demandent l'est déjà. Sans morceau qui demande (Claude Code demande une action que les règles
 * autorisent) : l'outil.
 */
export function missionScopes(rules: RulesBundle | undefined, factsList: Facts[], tool: string): string[] {
  const scopes = new Set<string>();
  for (const facts of factsList) {
    const decision: Decision = rules ? decide(rules, facts) : { effect: "ask", rule: null };
    if (decision.effect === "ask") scopes.add(partScope(decision, facts, tool));
  }
  return scopes.size > 0 ? [...scopes] : [tool];
}

/**
 * L'action exacte d'un appel (TF-J2-7) : l'empreinte de l'entrée de l'outil, et pour une écriture de fichier ce que le
 * fichier contiendra. La décision et la demande la portent : on accorde cette action-là, pas une autre.
 */
export function exactAction(tool: string, toolInput: unknown, workDir: string): { input?: string; written?: Written } {
  const file = written(tool, toolInput, workDir);
  // Une entrée qui porte un secret, lue en entière (ce qu'elle envoie, un chemin, un motif) : le dossier ne garde ni
  // l'empreinte de l'entrée ni celle de ce qu'elle aurait écrit (R157 : aucun secret ne sort ; R159 de #565, M2). Le chemin
  // reste, retenu s'il porte lui-même le secret.
  if (carriesSecret(tool, toolInput) || inputCarriesSecret(toolInput)) {
    return file ? { written: { path: withhold(file.path) } } : {};
  }
  // L'entrée d'une écriture porte le contenu : vers un fichier qui peut tenir un secret, ni l'un ni l'autre n'a
  // d'empreinte, qui confirmerait un secret court (R159, L3). Le chemin reste.
  const input = file && sensitivePath(file.path) ? null : inputHash(toolInput);
  return { ...(input ? { input } : {}), ...(file ? { written: file } : {}) };
}

/**
 * Réponse du hook `ConfigChange` : le changement des réglages n'est pas appliqué à la session. La mission garde les
 * réglages avec lesquels elle est partie.
 */
export const CONFIG_CHANGE_BLOCKED: Readonly<Record<string, unknown>> = Object.freeze({
  decision: "block",
  reason: "TaskForce: settings stay as they were when the mission started.",
});

/** Réponse du hook `PermissionRequest`, au format de Claude Code. */
export function hookDecision(allow: boolean, message?: string): Record<string, unknown> {
  return {
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: allow ? { behavior: "allow" } : { behavior: "deny", message: message ?? "Denied in TaskForce." },
    },
  };
}

/**
 * Ouvre une demande dans TaskForce, auprès de la personne qui a délégué, puis attend sa décision : vrai seulement si
 * elle autorise. Sert aux actions de l'agent comme aux sorties que le runner fait après lui.
 */
export async function askInTaskForce(
  api: ApprovalApi, runId: number, tool: string, summary: string, waitMs: number, pollMs = 2_000, askedBy: AskedBy = "agent",
  ruling: Ruling = {},
): Promise<boolean> {
  return (await requestDecision(api, runId, tool, summary, waitMs, pollMs, askedBy, ruling))?.status === "ALLOWED";
}

/** Ce qu'un serveur d'avant la 1.19 gardait d'une demande : 2 000 caractères, les trois derniers remplacés par « ... ». */
const OLD_SERVER_KEPT = 2_000;

/**
 * TaskForce a gardé toute l'action : la personne lit ce qui tournera (R159 de #567, M3). Un serveur récent dit ce qu'il a
 * gardé (`summaryLength`) ; un plus ancien ne dit rien, et coupait au-delà de {@link OLD_SERVER_KEPT}.
 */
export function keptWhole(approval: Pick<Approval, "summaryLength">, summary: string): boolean {
  return typeof approval.summaryLength === "number" ? approval.summaryLength >= summary.length : summary.length <= OLD_SERVER_KEPT;
}

/**
 * Comme {@link askInTaskForce}, mais rend la demande telle qu'elle a fini, avec la portée d'un accord (R46) ; nulle
 * quand TaskForce n'a pas ouvert la demande. La demande porte ce que les règles ont jugé, pour se dire en mots (R78).
 */
export async function requestDecision(
  api: ApprovalApi, runId: number, tool: string, summary: string, waitMs: number, pollMs = 2_000, askedBy: AskedBy = "agent",
  ruling: Ruling = {},
): Promise<Approval | null> {
  const deadline = Date.now() + waitMs;
  // Aucune demande ne part sur un fait plus long que ce que le dossier garde (C1) : le serveur la refuserait.
  if (ruling.facts && tooLongToAsk(ruling.facts)) {
    log.warn(`Approval not requested, action denied: ${tool} is longer than TaskForce can have approved`);
    return null;
  }
  let approval: Approval;
  try {
    approval = await api.requestApproval(runId, tool, summary, askedBy, ruling);
    // La personne n'accorde que ce qu'elle lit (M3) : une demande dont TaskForce n'a gardé qu'une partie ne s'attend pas.
    if (!keptWhole(approval, summary)) {
      log.warn(`Approval not awaited, action denied: TaskForce kept only part of ${tool}, the person could not read it whole`);
      return { ...approval, status: "DENIED", cut: true };
    }
    // Le journal garde une ligne : la demande, elle, porte la commande entière, sauts de ligne compris.
    log.info(`Approval requested in TaskForce: ${tool} ${summary.slice(0, 80).replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ")}`);
  } catch (e) {
    log.warn(`Approval request refused by TaskForce, action denied: ${(e as Error).message}`);
    return null;
  }
  while (approval.status === "PENDING" && Date.now() < deadline) {
    await sleep(pollMs);
    try {
      approval = await api.approvalStatus(runId, approval.approvalId);
    } catch (e) {
      log.warn(`Approval status unavailable: ${(e as Error).message}`);
    }
  }
  log.info(`Approval ${approval.approvalId}: ${approval.status === "PENDING" ? "no answer in time" : approval.status.toLowerCase()}`
    + (approval.status === "ALLOWED" && approval.scope === "MISSION" ? ", for this mission" : ""));
  return approval;
}

const MAX_BODY = 1_000_000;

/** La route du hook qui donne le temps de chaque outil, après l'appel : elle ne lit que lui, et ne décide de rien. */
export const TOOL_TIME = "/tool-time";

/** Le nom d'un outil que l'appel ne dit pas, ou que le runner n'a pas pu lire. */
const UNKNOWN_TOOL = "unknown tool";
/** Les outils du serveur MCP de TaskForce, tels que Claude Code les nomme. */
const TASKFORCE_TOOL = "mcp__taskforce__";
/**
 * L'attente d'une décision derrière la sortie de Claude Code. Sur la CLI 2.1.312, la ligne d'un appel arrive avant son
 * hook `PreToolUse` : l'attente ne dure que lorsque la sortie a pris du retard.
 */
export const STREAM_WAIT_MS = 2_000;

export class ApprovalServer {
  private server: Server | null = null;
  private baseUrl = "";
  readonly token = randomBytes(32).toString("hex");
  private readonly pollMs: number;
  /** Ce que la personne a autorisé pour toute la mission (R46) : la portée de chaque morceau qui demandait. */
  private readonly allowedForMission = new Set<string>();
  /** Les changements dans TaskForce que les règles autorisent et que la porte a laissés passer (R110). */
  private changes = 0;
  /** Les appels d'outils passés par `PreToolUse`, par leur `tool_use_id`. */
  private readonly gated = new Set<string>();
  /** Les appels que la sortie de Claude Code a déjà montrés, et leur outil ; null tant qu'aucune ligne n'est lue. */
  private shown: Map<string, string> | null = null;
  /** Les décisions qui attendent que la sortie montre leur appel. */
  private readonly behind = new Map<string, () => void>();
  /** Les commandes sorties de la copie dont l'agent n'a pas encore reçu le résultat, pour le dossier. */
  private readonly outgoing = new Map<string, { tool: string; input: unknown; work?: WorkPlace }>();
  /**
   * Les appels rendus aux permissions de Claude Code : le hook `PermissionRequest` ne dit pas le `tool_use_id`, l'appel se
   * retrouve par son sous-agent, son outil et son entrée.
   */
  private readonly handedBack = new Map<string, string>();
  /** La ligne d'avant était la marque d'une compaction : le résumé qui la suit est celui de Claude Code. */
  private compacted = false;
  /** Les sous-agents dont la sortie a déjà montré la consigne, par l'appel qui les lance. */
  private readonly briefed = new Set<string>();

  constructor(
    private readonly api: ApprovalApi,
    private readonly runId: number,
    private readonly workDir: string,
    private readonly options: ApprovalServerOptions,
  ) {
    this.pollMs = options.pollMs ?? 2_000;
  }

  /** Démarre l'écoute et rend l'URL du hook. */
  async start(): Promise<string> {
    const server = createServer((req, res) => {
      const call: { tool: string; work?: WorkPlace } = { tool: UNKNOWN_TOOL };
      this.handle(req, res, call).catch((e: unknown) => {
        log.warn(`Hook request failed, action denied: ${(e as Error).message}`);
        // Le temps d'un outil ne décide de rien : illisible, il manque, et l'action n'en sait rien.
        if (req.url === TOOL_TIME) return this.reply(res, 200, {});
        const refused = req.url !== "/config-change" && !res.headersSent;
        this.reply(res, 200, req.url === "/pre-tool-use"
          ? preToolUseDecision({ effect: "deny", rule: null })
          : req.url === "/config-change"
            ? CONFIG_CHANGE_BLOCKED
            : hookDecision(false, "Denied: the runner could not process the approval request."));
        if (refused) this.options.onUnjudged?.(call.tool, call.work);
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    this.server = server;
    const { port } = server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${port}`;
    return `${this.baseUrl}/permission`;
  }

  /** URL du hook `PreToolUse`, une fois le serveur démarré. */
  get preToolUseUrl(): string {
    return `${this.baseUrl}/pre-tool-use`;
  }

  /** URL du hook `ConfigChange`, une fois le serveur démarré. */
  get configChangeUrl(): string {
    return `${this.baseUrl}/config-change`;
  }

  /**
   * Une ligne de la sortie de Claude Code, lue dans l'ordre : les appels qu'elle montre, et les résultats que l'agent
   * reçoit. Le résultat d'un outil de TaskForce que le hook `PostToolUse` n'a pas lu compte comme un texte du dehors, comme
   * celui d'une commande sortie de la copie, réussie ou non.
   */
  streamed(message: unknown): void {
    const shown = (this.shown ??= new Map());
    let flush = this.spoken(message, shown);
    const { calls, results } = toolParts(message);
    for (const id of results) {
      const tool = shown.get(id);
      if (tool?.startsWith(TASKFORCE_TOOL) && this.options.exposure?.rendered(id)) {
        log.warn(`${tool}: Claude Code gave the answer to the agent before the runner read it. It counts as text from outside.`);
      }
      if (this.options.exposure?.delivered(id)) this.output(id, true);
      if (tool === "Agent" || tool === "Task") flush = true;
    }
    // Le compte rendu d'un sous-agent, ou l'avis d'une tâche : ce qui attendait encore son résultat a pu y passer, il compte
    // comme reçu.
    if (flush) for (const presumed of this.options.exposure?.unseen() ?? []) this.output(presumed, false);
    for (const { id, tool } of calls) {
      shown.set(id, tool);
      this.behind.get(id)?.();
    }
  }

  /**
   * Une ligne `user` de la sortie qui n'est pas le résultat d'un outil : le runner n'en écrit aucune dans la sortie (le brief
   * et les corrections passent par l'entrée, qui ne s'y recopie pas), quelqu'un d'autre parle donc à l'agent, et ce qu'il dit
   * vient du dehors. Sauf ce que Claude Code écrit lui-même, reconnu par les champs qu'il pose, jamais par le texte : le
   * résumé d'une compaction (juste après sa marque `compact_boundary`, `isSynthetic`), l'avis d'une tâche que cette session a
   * lancée (`origin` `task-notification`, `producer` `session-task`), dont le lancement a été jugé, et la consigne d'un
   * sous-agent, que l'agent a écrite dans l'appel qui le lance. Vrai pour l'avis d'une tâche, que `streamed` lit comme un
   * compte rendu.
   */
  private spoken(message: unknown, shown: ReadonlyMap<string, string>): boolean {
    if (!message || typeof message !== "object") return false;
    const line = message as Record<string, unknown>;
    const compacted = this.compacted;
    this.compacted = line.type === "system" && line.subtype === "compact_boundary";
    if (line.type !== "user" || !this.options.exposure) return false;
    const content = isRecord(line.message) ? line.message.content : undefined;
    const said = typeof content === "string" || (Array.isArray(content) && content.some((part) => !isRecord(part) || part.type !== "tool_result"));
    if (!said) return false;
    const origin = isRecord(line.origin) ? line.origin : null;
    if (compacted && line.isSynthetic === true && origin === null) return false;
    if (origin?.kind === "task-notification" && origin.producer === "session-task") return true;
    const parent = typeof line.parent_tool_use_id === "string" ? line.parent_tool_use_id : null;
    if (parent !== null && (shown.get(parent) === "Agent" || shown.get(parent) === "Task") && !this.briefed.has(parent)) {
      this.briefed.add(parent);
      return false;
    }
    if (!this.options.exposure.untrusted) log.warn("Someone other than the runner spoke to the agent: what they said counts as text from outside.");
    this.options.exposure.heard();
    return false;
  }

  /**
   * Avant de juger un appel pendant qu'un appel à TaskForce n'est pas lu : la sortie de Claude Code, écrite dans l'ordre,
   * montre cet appel après chaque résultat que l'agent a reçu avant de l'écrire. L'attendre, c'est savoir si l'un d'eux
   * a échappé au hook. Borné : passé ce délai, un appel à TaskForce encore non lu compte comme un texte du dehors entier.
   */
  private async caughtUp(id: unknown): Promise<void> {
    if (this.shown === null || typeof id !== "string" || this.shown.has(id) || !this.options.exposure?.waiting) return;
    const shown = await new Promise<boolean>((resolve) => {
      const done = (seen: boolean): void => {
        clearTimeout(timer);
        this.behind.delete(id);
        resolve(seen);
      };
      const timer = setTimeout(() => done(false), this.options.streamWaitMs ?? STREAM_WAIT_MS);
      this.behind.set(id, () => done(true));
    });
    if (!shown && this.options.exposure.waiting) {
      for (const presumed of this.options.exposure.unseen()) this.output(presumed, false);
      log.warn("Claude Code's output did not catch up while a TaskForce answer or a command's output was unread. It counts as text from outside.");
    }
  }

  /**
   * La session de l'agent est finie : une réponse de TaskForce non lue, ou une commande sortie de la copie dont la sortie
   * n'a pas montré le résultat, compte comme un texte du dehors reçu, avant les sorties de la mission.
   */
  settle(): void {
    for (const presumed of this.options.exposure?.unseen() ?? []) this.output(presumed, false);
  }

  /** Le résultat d'une commande sortie de la copie, au dossier, une fois. */
  private output(id: string, seen: boolean): void {
    const call = this.outgoing.get(id);
    if (!call) return;
    this.outgoing.delete(id);
    this.options.onOutput?.(call.tool, call.input, seen, call.work);
  }

  /** Vrai si l'appel d'outil `id` est passé par `PreToolUse` (le fil de détente de la porte, stream.ts). */
  passedGate(id: string): boolean {
    return this.gated.has(id);
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Répond à un hook ; `call` garde l'outil dès qu'il est lu, pour la trace d'une erreur. */
  private async handle(req: IncomingMessage, res: ServerResponse, call: { tool: string; work?: WorkPlace }): Promise<void> {
    const route = req.url === "/permission" || req.url === "/pre-tool-use" || req.url === "/config-change"
      || req.url === "/post-tool-use" || req.url === TOOL_TIME ? req.url : null;
    if (req.method !== "POST" || !route) {
      this.reply(res, 404, { error: "not found" });
      return;
    }
    if (!this.authorized(req.headers.authorization)) {
      this.reply(res, 401, { error: "unauthorized" });
      return;
    }
    const input = await readJson(req, route === TOOL_TIME);
    if (route === "/config-change") {
      const source = typeof input.source === "string" ? input.source : "unknown";
      log.warn(`Claude Code's ${source.replace("_", " ")} changed during the mission: the change is not applied.`);
      try {
        this.options.onConfigChange?.(source, typeof input.file_path === "string" ? input.file_path : null);
      } finally {
        this.reply(res, 200, CONFIG_CHANGE_BLOCKED);
      }
      return;
    }
    if (route === TOOL_TIME) {
      const took = input.duration_ms;
      if (typeof input.tool_use_id === "string" && typeof took === "number" && took >= 0) this.options.onToolTime?.(input.tool_use_id, Math.round(took));
      this.reply(res, 200, {});
      return;
    }
    const tool = typeof input.tool_name === "string" ? input.tool_name : UNKNOWN_TOOL;
    call.tool = tool;
    if (route === "/post-tool-use") {
      // La réponse d'un outil du serveur MCP de TaskForce, avant que l'agent la lise : ce qu'elle dit avoir rendu du dehors.
      if (tool.startsWith(TASKFORCE_TOOL)) {
        const id = typeof input.tool_use_id === "string" ? input.tool_use_id : null;
        const level = this.options.exposure?.answered(id, input.tool_response, input.hook_event_name === "PostToolUseFailure");
        if (level) log.info(`${tool} returned ${level === "text" ? "text" : "only titles or names"} from outside`);
      }
      this.reply(res, 200, {});
      return;
    }
    const cwd = this.folderOf(input);
    if (typeof input.transcript_path === "string") this.options.onTranscript?.(input.transcript_path);
    const caller = this.callerOf(input, route === "/permission");
    const work = this.options.place?.(caller);
    if (work) call.work = work;
    // La mission s'arrête : plus rien ne passe, le temps que Claude Code s'arrête (c-c).
    if (this.options.stopped?.aborted) {
      log.info(`Denied, the mission is stopping: ${tool}`);
      this.reply(res, 200, route === "/pre-tool-use"
        ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: STOPPED } }
        : hookDecision(false, STOPPED));
      return;
    }
    if (route === "/pre-tool-use") {
      // Noté avant tout jugement : l'outil ne part qu'après la réponse de ce hook, quelle qu'elle soit.
      if (typeof input.tool_use_id === "string") this.gated.add(input.tool_use_id);
      await this.caughtUp(input.tool_use_id);
      const decision = this.judge(input, work);
      // Un appel d'un sous-agent, que le hook nomme (`agent_id`) : son résultat peut ne jamais passer dans la sortie.
      const sub = typeof input.agent_id === "string";
      if (decision.effect !== "ask") {
        if (decision.effect === "allow") this.took(tool, input.tool_input, cwd, input.tool_use_id, sub, work);
        this.reply(res, 200, preToolUseDecision({ effect: decision.effect, rule: decision.rule }));
      } else if (this.inAdvance(tool)
        && !bindingCall(this.options.rules, this.factsOf(tool, input.tool_input, cwd), decision)) {
        // Autorisé d'avance sur le poste, et aucun morceau de l'appel ne relève d'une décision qui lie.
        this.passed(decision);
        this.took(tool, input.tool_input, cwd, input.tool_use_id, sub, work);
        if (caller.id) this.handedBack.set(sameCall(input), caller.id);
        this.reply(res, 200, {}); // aux permissions de Claude Code : autorisé d'avance, ou le hook PermissionRequest
      } else {
        const answer = await this.askPerson(tool, input.tool_input, cwd, decision, work);
        if (answer === "allowed") {
          this.passed(decision);
          this.took(tool, input.tool_input, cwd, input.tool_use_id, sub, work);
        }
        this.reply(res, 200, answer === "too-long" ? tooLongAnswer() : preToolUseAnswer(answer === "allowed"));
      }
      return;
    }
    const answer = await this.askPerson(tool, input.tool_input, cwd, undefined, work);
    if (answer === "allowed") this.took(tool, input.tool_input, cwd, undefined, false, work);
    this.reply(res, 200, answer === "allowed" ? hookDecision(true)
      : hookDecision(false, answer === "too-long" ? TOO_LONG : DENIED_BY_PERSON));
  }

  /** Qui fait l'appel ; une demande des permissions de Claude Code le retrouve parmi ceux qu'on leur a rendus. */
  private callerOf(input: Record<string, unknown>, permission: boolean): Caller {
    const id = typeof input.tool_use_id === "string" ? input.tool_use_id
      : permission ? this.handedBack.get(sameCall(input)) : undefined;
    return {
      ...(id ? { id } : {}),
      ...(typeof input.agent_id === "string" ? { agent: input.agent_id } : {}),
      ...(typeof input.tool_name === "string" ? { tool: input.tool_name } : {}),
    };
  }

  /** Le dossier où Claude Code est au moment de l'appel : chaque hook le donne. La copie quand il manque. */
  private folderOf(input: Record<string, unknown>): string {
    return typeof input.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : this.workDir;
  }

  /**
   * Une action part : ce qu'elle rapporte de dehors entre dans ce que la mission a en main (R158). La réponse d'un appel au
   * serveur MCP de TaskForce se lit ensuite, au hook `PostToolUse` (`/post-tool-use`), ou manque au hook (`streamed`) ;
   * le résultat d'une action qui sort de la copie compte quand l'agent le reçoit (`streamed`). `sub` : l'appel d'un
   * sous-agent, dont la sortie ne montrera peut-être pas le résultat, compte dès son départ.
   */
  private took(tool: string, toolInput: unknown, cwd: string, id?: unknown, sub = false, work?: WorkPlace): void {
    const exposure = this.options.exposure;
    if (!exposure) return;
    // Classée sur les faits que la décision a jugés, avant que ce départ ne change ce que la mission a en main.
    const out = leavesCopy(this.options.rules, this.factsOf(tool, toolInput, cwd));
    exposure.took(toolFacts(tool, toolInput, this.workDir, cwd));
    if (typeof id === "string" && tool.startsWith(TASKFORCE_TOOL)) exposure.asked(id);
    if (!out) return;
    if (typeof id === "string" && this.options.keepsOutputs === true && !sub) {
      exposure.sent(id);
      this.outgoing.set(id, { tool, input: toolInput, ...(work ? { work } : {}) });
      return;
    }
    // Sans identifiant (le hook `PermissionRequest`), on ne saura pas quand l'agent reçoit le résultat : tout de suite. Sauf
    // pour la même commande déjà en attente de son résultat (autorisée d'avance, puis demandée) : elle compte à son résultat.
    const same = JSON.stringify(toolInput);
    if (!sub && [...this.outgoing.values()].some((call) => call.tool === tool && JSON.stringify(call.input) === same)) return;
    exposure.sent(null);
    if (this.options.keepsOutputs === true) this.options.onOutput?.(tool, toolInput, false, work);
  }

  /**
   * Les faits d'un appel, avec ceux du socle que la mission porte (l'acteur, les données sensibles, le contenu de dehors),
   * et pour une page lue, si une personne l'a fournie.
   */
  private factsOf(tool: string, toolInput: unknown, cwd: string): Facts[] {
    const facts = toolFacts(tool, toolInput, this.workDir, cwd, this.options.sources, this.options.missionIssue);
    return this.options.exposure ? this.options.exposure.with(facts) : facts;
  }

  /** Un outil que la personne autorise d'avance sur son poste, en tout ou en partie (`Bash`, `Bash(mvn test *)`). */
  private inAdvance(tool: string): boolean {
    return (this.options.allowedInAdvance ?? []).some((entry) => entry === tool || entry.startsWith(`${tool}(`)
      || (entry.startsWith("mcp__") && tool.startsWith(`${entry}__`)));
  }

  /**
   * Demande à la personne qui a délégué, sauf si elle a déjà autorisé pour toute la mission chacun des morceaux qui
   * demandent (R46) ; `allowed` seulement si elle autorise. `decision` : ce que la porte a jugé, quand la demande vient
   * du hook `PreToolUse` (le plafond y demande à la place d'une règle). `too-long` : l'action ne tient pas entière dans
   * une demande, refusée sans rien demander.
   */
  private async askPerson(
    tool: string, toolInput: unknown, cwd: string, decision?: Decision, work?: WorkPlace,
  ): Promise<"allowed" | "denied" | "too-long"> {
    // La demande porte l'action entière, telle que la personne l'accorde (approvalText) : pour une lecture du web, l'adresse
    // ou la requête entière, ce qu'elle laisserait partir (ADR-032).
    const text = approvalText(tool, toolInput, this.workDir, cwd);
    const summary = text.trim() ? text : "(no details)";
    const { scopes, binds, ...ruling } = this.ruling(tool, toolInput, decision, cwd);
    // Un accord pour la mission ne couvre jamais une décision qui lie : elle se demande à chaque fois.
    if (!binds && scopes.every((s) => this.allowedForMission.has(s))) {
      const scope = scopes.join(", ");
      log.info(`Allowed for this mission earlier: ${tool} (${scope})`);
      this.options.onMissionAllowed?.(tool, scope, toolInput, cwd, work);
      return "allowed";
    }
    // Aucune demande sur un fait coupé (C1), ni sur une action qu'elle ne montrerait pas en entier : la personne accorde ce
    // qu'elle lit. Refusée sur place ; le dossier garde ce refus, avec ses faits, sous le nom de ce qui dépasse.
    const facts = this.factsOf(tool, toolInput, cwd);
    const tooLong = tooLongToAsk(facts) ? TOO_LONG_TO_ASK : summary.length > MAX_APPROVAL_TEXT ? TOO_LONG_TO_SHOW : null;
    if (tooLong) {
      log.warn(`Denied without asking: ${tool} is longer than TaskForce can have approved`);
      this.options.onDecision?.(tool, { effect: "deny", rule: tooLongRule(tooLong) }, toolInput, facts, cwd, work);
      return "too-long";
    }
    await this.options.beforeAsk?.().catch(() => undefined);
    const approval = await requestDecision(this.api, this.runId, toolLabel(tool), summary, this.options.waitMs, this.pollMs,
      "agent", work ? { ...ruling, work } : ruling);
    // TaskForce n'a gardé qu'une partie de l'action : refusée comme une action trop longue à montrer, sous ce nom au dossier.
    if (approval?.cut) {
      this.options.onDecision?.(tool, { effect: "deny", rule: tooLongRule(TOO_LONG_TO_SHOW) }, toolInput, facts, cwd, work);
      return "too-long";
    }
    const allow = approval?.status === "ALLOWED";
    if (allow && approval?.scope === "MISSION" && !binds) for (const s of scopes) this.allowedForMission.add(s);
    return allow ? "allowed" : "denied";
  }

  /**
   * Juge une action avec les règles de la mission, puis le plafond des changements dans TaskForce ; sans règles, on
   * demande (rien n'est autorisé d'office). La trace reçoit la décision qui s'applique.
   */
  judge(input: Record<string, unknown>, work?: WorkPlace): Decision {
    const tool = typeof input.tool_name === "string" ? input.tool_name : UNKNOWN_TOOL;
    const rules = this.options.rules;
    const cwd = this.folderOf(input);
    const facts = this.factsOf(tool, input.tool_input, cwd);
    const ruled: Decision = rules ? decideAll(rules, facts) : { effect: "ask", rule: null };
    // Ce qui part sur le web ne sort pas sans être gardé entier au dossier (ADR-032), même quand les règles le permettent.
    const web: Decision = ruled.effect !== "deny" && readsTheWeb(facts) && tooLongToAsk(facts)
      ? { effect: "deny", rule: tooLongToKeep() } : ruled;
    // Un agent ne change pas les réglages de git, quelle que soit la règle qui le permettrait.
    const kept: Decision = web.effect !== "deny" && changesGitSettings(tool, input.tool_input)
      ? { effect: "deny", rule: GIT_SETTINGS_RULE } : web;
    const decision = this.capped(tool, kept);
    this.options.onDecision?.(tool, decision, input.tool_input, facts, cwd, work);
    return decision;
  }

  /**
   * Le plafond par mission des changements dans TaskForce (R110, séance n°16). Un changement que les règles autorisent
   * passe tant que la mission en compte moins que le plafond ; au-delà, il se demande comme une règle qui demande, avec
   * le nombre de changements déjà faits pour raison. Ce que les règles demandent ou refusent ne compte pas : la
   * personne en décide déjà, ou rien ne passe.
   */
  private capped(tool: string, decision: Decision): Decision {
    const cap = this.options.maxTaskForceChanges;
    if (cap === undefined || decision.effect !== "allow" || !changesTaskForce(tool)) return decision;
    if (this.changes < cap) {
      this.changes++;
      return decision;
    }
    return { effect: "ask", rule: changesCap(this.changes, cap) };
  }

  /** Au-delà du plafond, un changement que la personne laisse passer compte aussi. */
  private passed(decision: Decision): void {
    if (decision.rule?.id === CHANGES_CAP) this.changes++;
  }

  /**
   * Ce que les règles disent d'une action demandée, sans la trace (le hook `PreToolUse` l'a déjà écrite) : l'action, la
   * règle qui demande et sa raison, et les portées d'un accord pour la mission ({@link missionScopes}). Au-delà du
   * plafond, c'est lui qui demande, et un accord pour la mission le lève ({@link CHANGES_CAP}).
   */
  ruling(tool: string, toolInput: unknown, judged?: Decision, cwd: string = this.workDir): Ruling & { scopes: string[]; binds: boolean } {
    const facts = this.factsOf(tool, toolInput, cwd);
    const action = facts.find((f) => f.action)?.action;
    // L'action exacte que la personne accorde : l'empreinte de l'entrée, et pour une écriture celle du contenu (TF-J2-7).
    const exact = exactAction(tool, toolInput, this.workDir);
    if (judged?.rule?.id === CHANGES_CAP) {
      return { ...(action ? { action } : {}), rule: CHANGES_CAP, reason: judged.rule.reason, ...exact, scopes: [CHANGES_CAP],
        binds: false };
    }
    const rules = this.options.rules;
    const decision: Decision = rules ? decideAll(rules, facts) : { effect: "ask", rule: null };
    const unread = unreadScope(tool, toolInput, cwd);
    return {
      ...(action ? { action } : {}),
      ...(decision.rule ? { rule: decision.rule.id, reason: decision.rule.text ?? decision.rule.reason } : {}),
      // Les faits jugés, pour que TaskForce rejuge l'action avec les mêmes règles et sache qui peut accorder (R98).
      ...(facts.length > 0 ? { facts } : {}),
      ...exact,
      scopes: unread ? [unread] : missionScopes(rules, facts, callName(tool, toolInput)),
      // Une décision qui lie : l'accord ne vaut que pour cet appel.
      binds: bindingCall(rules, facts, judged ?? decision),
    };
  }

  /** Ouvre la demande dans TaskForce puis attend la décision ; tout ce qui n'est pas une autorisation est un refus. */
  decide(tool: string, summary: string): Promise<boolean> {
    return askInTaskForce(this.api, this.runId, tool, summary, this.options.waitMs, this.pollMs);
  }

  private authorized(header: string | undefined): boolean {
    const expected = Buffer.from(`Bearer ${this.token}`);
    const actual = Buffer.from(header ?? "");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  private reply(res: ServerResponse, status: number, body: Record<string, unknown>): void {
    if (res.headersSent) return;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }
}

/** La même action du même agent, telle que deux hooks la disent. */
function sameCall(input: Record<string, unknown>): string {
  return JSON.stringify([input.agent_id ?? null, input.tool_name ?? null, input.tool_input ?? null]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Le corps d'un hook. `whole` : le lire jusqu'au bout même trop long, sans le garder, pour que Claude Code finisse de l'envoyer. */
async function readJson(req: IncomingMessage, whole = false): Promise<Record<string, unknown>> {
  let size = 0;
  let chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY && !whole) throw new Error("hook input too large");
    if (size > MAX_BODY) chunks = [];
    else chunks.push(chunk as Buffer);
  }
  if (size > MAX_BODY) throw new Error("hook input too large");
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
}
