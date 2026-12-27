/**
 * Le chemin du navigateur vers l'app desktop, sur les pages où Stripe le renvoie (cf. `TeamBilling`, `AppReturn`) : le
 * port où la coque écoute sur 127.0.0.1, et la clé qu'elle a tirée pour cette page, que le service ajoute à l'adresse.
 * La page construit elle-même l'adresse de la boucle locale, et seulement pour un port de la coque et une clé de sa
 * forme : une page tapée à la main, ou ouverte par une app d'avant, n'a pas de bouton. Hors de tout module client : la
 * page la lit sur le serveur.
 */

/** Les ports de la coque (desktop/src/billing-return.ts), ceux que le service accepte. */
export const APP_RETURN_PORTS = [47820, 47821, 47822, 47823] as const

/** 32 octets tirés au hasard, en base64url sans remplissage. */
const KEY = /^[A-Za-z0-9_-]{43}$/

export interface AppReturn {
  port: number
  key: string
}

/** Les deux paramètres de la page, lus ; `null` s'il en manque un, ou s'ils n'ont pas la forme de ceux de la coque. */
export function readAppReturn(port: unknown, key: unknown): AppReturn | null {
  if (typeof port !== "string" || typeof key !== "string" || !/^\d{5}$/.test(port) || !KEY.test(key)) return null
  const number = Number(port)
  return (APP_RETURN_PORTS as readonly number[]).includes(number) ? { port: number, key } : null
}

/** L'adresse du retour dans la coque, sur la boucle locale. */
export function appReturnUrl(back: AppReturn): string {
  return `http://127.0.0.1:${back.port}/billing/return?key=${back.key}`
}
