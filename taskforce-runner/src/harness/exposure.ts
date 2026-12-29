import type { FollowUp } from "../api.js";
import type { Facts } from "./engine/rules-engine.js";

/**
 * Ce que la mission a déjà en main, pour le socle (R157, R158) : jamais à la fois un contenu non fiable, des données
 * sensibles et une écriture ou une sortie sans une personne. Le moteur en décide ; ce module produit ses faits.
 *
 * - `sensitive` : la mission travaille sur des données de l'entreprise, le code d'un dépôt privé (ou dont on ne sait pas
 *   s'il est public), les notes et issues d'un espace pour une tâche sans dépôt ;
 * - `untrusted` : la mission a pris un contenu venu de dehors, une page ou une recherche du web, dès que l'action qui le
 *   rapporte part ; ou dès le début, pour une issue importée d'un outil de l'entreprise, écrite par n'importe qui dans cet
 *   outil (R158 ; R159 de #570, B2), pour une tâche dont un agent a écrit le texte ou un commentaire par TaskForce
 *   (ADR-032), et pour une reprise qui continue la conversation de la mission d'avant, ou dont la chaîne a lu le web (B3) ;
 *   aussi quand une réponse du serveur MCP de TaskForce dit avoir rendu un texte entier du dehors, ou quand l'agent en
 *   reçoit une que le runner n'a pas lue, quand l'agent reçoit le résultat d'une action qui sort de la copie
 *   (`leavesCopy` : une commande, un fichier hors de la copie, un outil que TaskForce ne sait pas rester dans la copie),
 *   réussie ou non, ou dès son départ pour un sous-agent, et quand quelqu'un d'autre que le runner parle à l'agent. Ensuite,
 *   ça ne s'efface pas ;
 * - `titles` : l'état léger, des titres ou des noms seuls du dehors (ADR-032) : le nom du projet, le texte d'une tâche
 *   rédigé depuis des titres, ou une réponse du serveur MCP qui n'en rend pas plus. Le socle n'y demande que ce qui part
 *   vers une adresse que l'agent compose : la page qu'aucune personne n'a fournie, la commande que sa règle laisse sortir.
 *
 * Chaque action est celle d'un agent (`actor`) : Claude Code, ou TaskForce pour lui (pousser, ouvrir la pull request).
 */
export class Exposure {
  private outside: boolean;
  private titles: boolean;
  /** Les appels au serveur MCP de TaskForce partis, dont le hook n'a pas encore lu la réponse, par leur `tool_use_id`. */
  private readonly open = new Set<string>();
  /** Les réponses que le hook a lues, et que la sortie de Claude Code n'a pas encore montrées à l'agent. */
  private readonly read = new Set<string>();
  /** Les commandes parties qui sortent de la copie, dont l'agent n'a pas encore reçu le résultat, par leur `tool_use_id`. */
  private readonly out = new Set<string>();

  constructor(readonly sensitive: boolean, outside = false, titles = false) {
    this.outside = outside;
    this.titles = titles;
  }

  /**
   * Une mission sur ce dépôt : sensible sauf sur un dépôt public ; une tâche sans dépôt lit les données de l'espace. Une
   * issue importée (`importedFrom`), ou qui tient un texte qu'un agent a écrit par TaskForce, le sien ou un commentaire
   * (`byAgent`, ADR-032), part avec son contenu du dehors en main, comme une reprise qui en continue un
   * ({@link continuesOutside}). `titles` : la mission part avec l'état léger.
   */
  static forMission(repoFullName: string | null | undefined, visibility: "public" | "private" | null,
    importedFrom?: string | null, followUp?: Pick<FollowUp, "sessionId" | "outside"> | null, byAgent?: boolean, titles?: boolean): Exposure {
    const imported = typeof importedFrom === "string" && importedFrom.length > 0;
    return new Exposure(!repoFullName || visibility !== "public", imported || byAgent === true || continuesOutside(followUp),
      titles === true);
  }

  get untrusted(): boolean {
    return this.outside;
  }

  /** Un appel au serveur MCP de TaskForce part ; sa réponse se lit au hook `PostToolUse`, avant que l'agent la reçoive. */
  asked(id: string): void {
    this.open.add(id);
  }

  /**
   * Une commande qui sort de la copie part : ce qu'elle rapporte compte comme un texte du dehors entier dès que l'agent
   * reçoit son résultat ({@link delivered}). Sans identifiant, on ne saura pas quand : tout de suite.
   */
  sent(id: string | null): void {
    if (id === null) this.outside = true;
    else this.out.add(id);
  }

  /** L'agent reçoit le résultat d'une commande sortie de la copie : vrai quand il compte ainsi. */
  delivered(id: string): boolean {
    if (!this.out.delete(id)) return false;
    this.outside = true;
    return true;
  }

  /** Un appel au serveur MCP de TaskForce, ou une commande sortie de la copie, est parti, et l'agent n'en a rien lu que le runner sache. */
  get waiting(): boolean {
    return this.open.size > 0 || this.out.size > 0;
  }

  /**
   * La réponse d'un appel au serveur MCP de TaskForce, telle que Claude Code la rend après l'outil : ce qu'elle dit avoir
   * rendu du dehors entre dans ce que la mission a en main ({@link outsideOf}). `failed` : l'appel a échoué, sans réponse.
   */
  answered(id: string | null, response: unknown, failed = false): OutsideLevel | null {
    if (id !== null && this.open.delete(id)) this.read.add(id);
    if (failed) return null;
    const level = outsideOf(response);
    if (level === "text") this.outside = true;
    else if (level === "titles") this.titles = true;
    return level;
  }

  /**
   * La sortie de Claude Code montre le résultat d'un appel au serveur MCP de TaskForce : l'agent le reçoit. Un résultat
   * que le hook n'a pas lu (un hook qui a échoué ou expiré : Claude Code rend alors le résultat tel quel) compte comme
   * un texte du dehors entier. Vrai quand il compte ainsi ; un appel que la porte n'a pas laissé partir ne compte pas.
   */
  rendered(id: string): boolean {
    if (this.read.delete(id) || !this.open.delete(id)) return false;
    this.outside = true;
    return true;
  }

  /**
   * Un appel au serveur MCP de TaskForce n'est pas lu, ou une commande sortie de la copie attend son résultat, et la sortie
   * de Claude Code ne montre pas à temps ce que l'agent a reçu, ou la session finit : dans le doute, la mission a un texte
   * du dehors entier en main. Rend les commandes qui comptent ainsi sans que l'on ait vu leur résultat.
   */
  unseen(): string[] {
    const presumed = [...this.out];
    if (this.open.size > 0 || this.out.size > 0) this.outside = true;
    this.out.clear();
    return presumed;
  }

  /** Quelqu'un d'autre que le runner parle à l'agent, dans la sortie de Claude Code : ce qu'il dit vient du dehors. */
  heard(): void {
    this.outside = true;
  }

  /** Une action vient de partir : si elle rapporte un contenu de dehors (le web), la mission l'a désormais en main. */
  took(facts: Facts[]): void {
    if (facts.some((f) => f.action === "web.fetch" || f.action === "web.search")) this.outside = true;
  }

  /** Les faits du socle, à ajouter à ceux de chaque action. */
  facts(): Facts {
    return {
      actor: "agent",
      ...(this.sensitive ? { sensitive: "true" } : {}),
      ...(this.untrusted ? { untrusted: "true" } : {}),
      ...(this.titles ? { titles: "true" } : {}),
    };
  }

  /** Les faits d'une action, avec ceux du socle. */
  with(facts: Facts[]): Facts[] {
    const session = this.facts();
    return facts.map((f) => ({ ...f, ...session }));
  }
}

/** Ce qu'une réponse du serveur MCP de TaskForce rend du dehors : un texte entier, ou des titres et des noms seuls. */
export type OutsideLevel = "text" | "titles";

/**
 * Ce qu'une réponse du serveur MCP de TaskForce dit avoir rendu du dehors (V142) : le serveur le porte au premier niveau
 * de son JSON (`outside.level`), et rien quand elle n'en rend pas. Dans le doute, un texte entier : une réponse qui n'est
 * pas du JSON (coupée, rangée dans un fichier par Claude Code), ou un `outside` qui ne se lit pas.
 */
export function outsideOf(response: unknown): OutsideLevel | null {
  const text = textOf(response);
  if (text === null) return "text";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "text";
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) || !("outside" in parsed)) return null;
  const level: unknown = (parsed as { outside: unknown }).outside;
  const said = level !== null && typeof level === "object" ? (level as { level?: unknown }).level : undefined;
  return said === "titles" ? "titles" : "text";
}

/** Le texte d'une réponse d'outil : une chaîne, ou les blocs de texte de son contenu ; null quand il n'y en a pas. */
function textOf(response: unknown): string | null {
  if (typeof response === "string") return response;
  const blocks = Array.isArray(response) ? response
    : response !== null && typeof response === "object" && Array.isArray((response as { content?: unknown }).content)
      ? (response as { content: unknown[] }).content : null;
  if (!blocks || blocks.length === 0) return null;
  const texts = blocks.map((block) => block !== null && typeof block === "object" && (block as { type?: unknown }).type === "text"
    && typeof (block as { text?: unknown }).text === "string" ? (block as { text: string }).text : null);
  return texts.every((part): part is string => part !== null) ? texts.join("") : null;
}

/**
 * Une reprise part avec le contenu du dehors de ce qu'elle continue (R159 de #570, B3) : la conversation de la mission
 * d'avant, qu'elle reprend par sa session, ou ce qu'une mission de sa chaîne a lu du web, comme le serveur le dit
 * (`outside`). Un serveur d'avant ne dit rien de la chaîne : la session suffit alors.
 */
export function continuesOutside(followUp: Pick<FollowUp, "sessionId" | "outside"> | null | undefined): boolean {
  if (!followUp) return false;
  const resumes = typeof followUp.sessionId === "string" && followUp.sessionId.trim().length > 0;
  return resumes || (Array.isArray(followUp.outside) && followUp.outside.length > 0);
}
