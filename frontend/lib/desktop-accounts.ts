import { desktopBridge, type DesktopBridge } from "./desktop"

/**
 * Les comptes en ligne de l'app desktop, éteints tant que notre service de comptes n'est pas en ligne : l'app ne mène
 * jamais à une connexion qui ne peut pas aboutir. Une construction de l'interface les allume par
 * `NEXT_PUBLIC_ACCOUNTS=true`, figée au build comme toute `NEXT_PUBLIC_*` (le kit d'essai du paiement le fait) ; la coque a
 * son propre interrupteur, qu'elle dit au démarrage (desktop/src/online-accounts.ts). L'interface ne les montre qu'avec
 * les deux, et aucun bouton ne mène à un refus ; ce que la coque demande au service ne suit que le sien, d'où un essai qui
 * les garde égaux dans l'app publiée. Sans effet sur la webapp, qui garde sa connexion.
 */
export const ACCOUNTS_BUILD = process.env.NEXT_PUBLIC_ACCOUNTS === "true"

/**
 * Les comptes sont-ils allumés dans cette app desktop ? Éteints, l'interface ne propose ni connexion, ni création de
 * compte, ni déconnexion, ni paiement ; un travail relié à un compte s'ouvre après une confirmation qui le nomme.
 */
export function desktopAccountsOn(bridge: DesktopBridge | null = desktopBridge(), build: boolean = ACCOUNTS_BUILD): boolean {
  return build && bridge?.accounts === true
}
