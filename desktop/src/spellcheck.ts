import type { Session } from "electron";

/**
 * Le correcteur d'orthographe ne télécharge rien. Par défaut, Electron prend les dictionnaires Hunspell qui lui manquent
 * sur le CDN de Chromium (redirector.gvt1.com), sans qu'on l'ait dit : sous Linux, qui n'a que Hunspell, dès la première
 * fenêtre ; sous Windows, pour une langue que le correcteur du système ne sert pas.
 *
 * - Windows et macOS gardent le correcteur du système, qui sert la langue de l'ordinateur sans rien télécharger.
 * - Linux n'a que Hunspell : le correcteur est coupé, sans langue à charger.
 * - Partout, l'adresse des dictionnaires est la boucle locale, sur le port 9, que Chromium refuse d'ouvrir (port
 *   interdit) : une langue que le système ne sert pas n'appelle personne. Sur macOS, Electron ne télécharge rien et
 *   ignore cette adresse.
 */
export const NO_DICTIONARIES = "http://127.0.0.1:9/";

export type SpellcheckSession = Pick<
  Session,
  "setSpellCheckerDictionaryDownloadURL" | "setSpellCheckerEnabled" | "setSpellCheckerLanguages"
>;

/** Le correcteur du système suffit-il ? Windows et macOS en ont un ; ailleurs, seul Hunspell, à télécharger. */
export const systemSpellchecker = (platform: NodeJS.Platform): boolean => platform === "win32" || platform === "darwin";

/** À poser sur la session des fenêtres avant la première d'entre elles. */
export function keepSpellcheckLocal(session: SpellcheckSession, platform: NodeJS.Platform = process.platform): void {
  session.setSpellCheckerDictionaryDownloadURL(NO_DICTIONARIES);
  if (!systemSpellchecker(platform)) {
    session.setSpellCheckerEnabled(false);
    session.setSpellCheckerLanguages([]);
  }
}
