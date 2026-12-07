/**
 * Build du service en ligne (`NEXT_PUBLIC_ACCOUNT_ONLY=true`, docker-compose.cloud.yml, le CEO le 06/12/2026) : le travail
 * vit dans l'app desktop, la webapp ne sert plus que le compte. Ses pages : la connexion, l'inscription, la double
 * authentification, les passkeys, l'accord à l'app desktop, la page du compte et les textes légaux. Le backend en ligne
 * ne sert que leurs routes (CloudRoutes) ; toute autre page ramène à la page du compte.
 */

/** Vrai dans le build du service en ligne, figé au build comme toute `NEXT_PUBLIC_*`. */
export const ACCOUNT_ONLY = process.env.NEXT_PUBLIC_ACCOUNT_ONLY === "true";

/** La page du compte : là où arrive toute connexion au service en ligne qui ne vient pas de l'app desktop. */
export const ACCOUNT_HOME = "/account";

/** Page protégée que sert le build du compte : la page du compte seule. */
export function isAccountPage(pathname: string | null | undefined): boolean {
  return pathname === ACCOUNT_HOME || (pathname ?? "").startsWith(`${ACCOUNT_HOME}/`);
}
