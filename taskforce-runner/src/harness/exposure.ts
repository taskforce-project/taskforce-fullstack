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
 *   ensuite, ça ne s'efface pas.
 *
 * Chaque action est celle d'un agent (`actor`) : Claude Code, ou TaskForce pour lui (pousser, ouvrir la pull request).
 */
export class Exposure {
  private outside: boolean;

  constructor(readonly sensitive: boolean, outside = false) {
    this.outside = outside;
  }

  /**
   * Une mission sur ce dépôt : sensible sauf sur un dépôt public ; une tâche sans dépôt lit les données de l'espace. Une
   * issue importée (`importedFrom`), ou qui tient un texte qu'un agent a écrit par TaskForce, le sien ou un commentaire
   * (`byAgent`, ADR-032), part avec son contenu du dehors en main, comme une reprise qui en continue un
   * ({@link continuesOutside}).
   */
  static forMission(repoFullName: string | null | undefined, visibility: "public" | "private" | null,
    importedFrom?: string | null, followUp?: Pick<FollowUp, "sessionId" | "outside"> | null, byAgent?: boolean): Exposure {
    const imported = typeof importedFrom === "string" && importedFrom.length > 0;
    return new Exposure(!repoFullName || visibility !== "public", imported || byAgent === true || continuesOutside(followUp));
  }

  get untrusted(): boolean {
    return this.outside;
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
      ...(this.outside ? { untrusted: "true" } : {}),
    };
  }

  /** Les faits d'une action, avec ceux du socle. */
  with(facts: Facts[]): Facts[] {
    const session = this.facts();
    return facts.map((f) => ({ ...f, ...session }));
  }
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
