import { maskSecrets } from "./harness/engine/rules-engine.js";
import { cut } from "./text.js";

/** Ce que TaskForce garde du message d'échec d'un run. */
const MAX_FAILURE = 3900;

/**
 * Le message d'échec d'un run tel qu'il part à TaskForce (au résultat, à l'issue, à la notification) : il porte souvent
 * les dernières lignes de `git`, de `gh` ou des tests. Chaque secret y est masqué, puis le message coupé : un secret à
 * cheval sur la coupe n'en laisse pas partir le début (R157 ; R159 de #565, L2).
 */
export function failureMessage(message: string): string {
  return cut(maskSecrets(message), MAX_FAILURE);
}
