/**
 * Les comptes en ligne de l'app desktop, éteints tant que notre service de comptes n'est pas en ligne : l'app ne doit
 * jamais mener à une connexion qui ne peut pas aboutir. Éteints, la coque n'appelle jamais le service (ni connexion, ni
 * relecture du compte ou de la licence, ni photo du compte, ni paiement, ni fermeture de session), et l'accueil ne
 * propose que de commencer avec un nom. Le travail déjà relié à un compte s'ouvre quand même : son lien est gardé et
 * son travail reste (cf. main.ts, `desktop:open-profile`, et settings.ts, `switchProfile`).
 *
 * L'interface ne montre les comptes que si sa construction les allume aussi (`NEXT_PUBLIC_ACCOUNTS=true`) et que la
 * coque le lui dit au démarrage (frontend/lib/desktop-accounts.ts). Ce que la coque demande au service ne dépend que
 * de cet interrupteur-ci : une coque allumée sous une interface éteinte appellerait le service sans rien en montrer.
 * L'app publiée les garde donc égaux : un essai compare celui-ci au `NEXT_PUBLIC_ACCOUNTS` du workflow de publication.
 */

/** Allumés dans l'app publiée. Égal au `NEXT_PUBLIC_ACCOUNTS` de .github/workflows/desktop-release.yml. */
export const PRODUCTION_ACCOUNTS = false;

/**
 * Les comptes sont-ils allumés ? `TF_DESKTOP_ACCOUNTS=1` les allume dans un build de développement seulement
 * (`!app.isPackaged`), pour le kit d'essai et les essais de bout en bout : l'app installée suit ce qu'elle porte.
 */
export function accountsOn(env: NodeJS.ProcessEnv, packaged: boolean): boolean {
  return PRODUCTION_ACCOUNTS || (!packaged && env.TF_DESKTOP_ACCOUNTS === "1");
}

/** Ce que la coque répond à une demande qui passerait par le service, comptes éteints. */
export const ACCOUNTS_OFF = "Accounts aren't available in this version of TaskForce. Your work stays on this computer.";
