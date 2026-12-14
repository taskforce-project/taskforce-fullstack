/**
 * Plus ancienne version de Claude Code qui tient la porte : le mode `manual` et le hook HTTP (vérifiés sur la 2.1.293),
 * `onFailure: "block"`, qui ferme la garde quand le serveur local ne répond pas (2.1.295, journal des versions), et la
 * façon dont elle lit les réglages qui portent la porte, vérifiée sur la 2.1.312 (le 25/11/2026) : ceux du runner
 * l'emportent sur ceux de la personne, et ne changent plus une fois la session partie (agent.ts).
 */
export const MIN_CLAUDE_CODE = "2.1.312";

/** `2.1.312 (Claude Code)` -> vrai si au moins {@link MIN_CLAUDE_CODE}. */
export function supportsApprovals(versionLine: string): boolean {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(versionLine);
  if (!match) return false;
  const found = match.slice(1, 4).map(Number);
  const min = MIN_CLAUDE_CODE.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((found[i] ?? 0) !== (min[i] ?? 0)) return (found[i] ?? 0) > (min[i] ?? 0);
  }
  return true;
}
