/**
 * Plus ancienne version de Claude Code qui tient la porte : le mode `manual` et le hook HTTP (vérifiés sur la 2.1.293),
 * `onFailure: "block"`, qui ferme la garde quand le serveur local ne répond pas (2.1.295, journal des versions), et la
 * façon dont elle lit les réglages qui portent la porte, vérifiée sur la 2.1.312 (le 25/11/2026) : ceux du runner
 * l'emportent sur ceux de la personne, et ne changent plus une fois la session partie (agent.ts).
 */
export const MIN_CLAUDE_CODE = "2.1.312";

/**
 * Plus ancien git qui lit les réglages que le runner pose dans l'environnement (`GIT_CONFIG_COUNT`, child-env.ts) : avant
 * lui, git les ignore sans le dire.
 */
export const MIN_GIT = "2.31";

/** `2.1.312 (Claude Code)`, `git version 2.54.0.windows.1` : vrai si au moins `min`. Illisible : faux. */
function atLeast(min: string, versionLine: string): boolean {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(versionLine);
  if (!match) return false;
  const found = match.slice(1, 4).map((part) => Number(part ?? 0));
  const floor = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((found[i] ?? 0) !== (floor[i] ?? 0)) return (found[i] ?? 0) > (floor[i] ?? 0);
  }
  return true;
}

/** Claude Code tient la porte : au moins {@link MIN_CLAUDE_CODE}. */
export function supportsApprovals(versionLine: string): boolean {
  return atLeast(MIN_CLAUDE_CODE, versionLine);
}

/** Git suit les réglages du runner : au moins {@link MIN_GIT}. */
export function followsSettings(versionLine: string): boolean {
  return atLeast(MIN_GIT, versionLine);
}
