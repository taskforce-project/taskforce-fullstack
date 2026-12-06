import { decide, type Decision, type Facts, type RulesBundle } from "../engine/rules-engine.js";

/**
 * Une décision qui lie : celle d'une règle de l'entreprise (R157), d'une règle qui porte des obligations (qui accorde,
 * combien de signatures, un seuil), ou du socle. Les préférences du poste ne la lèvent pas (`allowedInAdvance`) : elle va
 * toujours à TaskForce, où les bonnes personnes répondent ; et un accord n'y vaut qu'une fois, jamais pour la mission. Une
 * seule définition : la porte du runner l'applique (approvals.ts), et le vérificateur la rejuge (dossier.ts, R159 de #555,
 * e-c), dans le runner comme dans la copie de l'app.
 */
export function binding(decision: Decision): boolean {
  return Boolean(decision.require) || Boolean(decision.rule?.layer) || Boolean(decision.rule?.id.startsWith("floor-"))
    || Boolean(decision.rule?.when?.over);
}

/**
 * Un appel lie-t-il ? Sa décision, ou celle de l'un de ses morceaux qui demandent (une commande composée) : un seul qui
 * lie suffit, et l'accord ne vaut alors que pour cet appel.
 */
export function bindingCall(rules: RulesBundle | undefined, factsList: Facts[], judged?: Decision): boolean {
  if (judged && binding(judged)) return true;
  if (!rules) return false;
  return factsList.some((facts) => {
    const decision = decide(rules, facts);
    return decision.effect === "ask" && binding(decision);
  });
}
