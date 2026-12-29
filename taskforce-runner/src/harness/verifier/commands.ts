import { decide, type Facts, type RulesBundle } from "../engine/rules-engine.js";

/** Les classes qui gardent une commande dans la copie de l'agent : une lecture, une écriture dans la copie. */
const IN_COPY: ReadonlySet<string> = new Set(["read", "sandbox-write"]);

/** Les outils par lesquels l'agent lance une commande. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);

/**
 * Un morceau d'une commande sort de la copie : la règle qui le juge ne le classe ni en lecture ni en écriture dans la copie,
 * ou aucune règle ne le classe. C'est la ligne du socle pour l'état léger (`RulesFloor.goesOut`) ; une règle du socle, qui ne
 * juge une commande que quand elle sort, a la classe d'une porte qui ne se referme pas. `git commit`, que TaskForce classe
 * lui-même dans la copie, n'en est pas un.
 */
export function partLeavesCopy(rules: RulesBundle | undefined, part: Facts): boolean {
  if (!COMMAND_TOOLS.has(String(part.tool ?? "")) || (part.action !== undefined && part.action !== "shell")) return false;
  if (!rules) return true;
  const rule = decide(rules, part).rule;
  return !rule || !IN_COPY.has(String(rule.class));
}

/**
 * Une commande sort de la copie quand l'un de ses morceaux en sort (une commande composée se juge morceau par morceau) : ce
 * qu'elle rapporte est un contenu du dehors, que son résultat dise la réussite ou l'échec, qu'une règle ou une personne l'ait
 * laissée partir. Une seule définition : la porte du runner l'applique (approvals.ts), et le vérificateur la rejuge
 * (dossier.ts), dans le runner comme dans les copies de l'app et du site.
 */
export function leavesCopy(rules: RulesBundle | undefined, parts: readonly Facts[]): boolean {
  return parts.some((part) => partLeavesCopy(rules, part));
}
