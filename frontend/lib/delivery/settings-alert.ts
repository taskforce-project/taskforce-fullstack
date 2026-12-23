// ---------------------------------------------------------------------------
// L'alerte de la porte du runner, là où une mission s'arrête (N1, revue de #571) : quand les réglages de Claude Code ont
// changé sur l'ordinateur pendant une mission, le runner l'arrête, puis refuse les suivantes tant que ce changement n'est
// pas revenu, ou que la personne ne l'accepte pas. Son message finit par la phrase qui dit comment l'accepter : l'app la
// reconnaît, montre à la place le bouton de l'app de bureau ou, pour un runner lancé à la main, la commande.
// ---------------------------------------------------------------------------

/** La commande qui accepte, dans le dossier du runner (taskforce-runner/package.json). */
export const ACCEPT_COMMAND = "npm run accept-settings"

/** La phrase par laquelle le runner finit un arrêt ou un refus sur ses réglages (taskforce-runner/src/guard.ts, ACCEPT). */
export const ACCEPT_SENTENCE = `If you made this change yourself, run \`${ACCEPT_COMMAND}\` in the runner's folder.`

/** L'arrêt ou le refus d'une mission sur les réglages de Claude Code : son erreur porte la phrase du runner. */
export function isSettingsAlert(error: string | null | undefined): boolean {
  return Boolean(error?.includes(ACCEPT_SENTENCE))
}

/** L'erreur sans la phrase de la commande : l'app dit comment accepter à sa façon, à côté. */
export function withoutAcceptSentence(error: string): string {
  return error.replace(ACCEPT_SENTENCE, "").trim()
}
