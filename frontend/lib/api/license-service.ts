/**
 * La licence du poste, dans l'app desktop : `GET /api/desktop/license`. Le service en ligne la signe pour l'équipe du
 * compte, le backend local la vérifie sans réseau (cf. `DesktopLicenseService`). Sans équipe, l'état est `FREE` : l'usage
 * seul est gratuit, rien n'y manque.
 */
import { apiClient } from "./client"
import { DESKTOP_LICENSE_ROUTES } from "../config/api-routes"

/**
 * - `FREE` : aucune licence pour ce compte sur ce poste ;
 * - `ACTIVE` : elle vaut ; `ENDING` : elle vaut, et l'offre finit dans moins de 14 jours ;
 * - `GRACE` : non renouvelée faute de réseau, 14 jours de grâce, jamais au-delà de la fin de l'offre ;
 * - `LAPSED` : la grâce passée, l'offre court encore : l'app a été hors ligne trop longtemps, se connecter la fait revenir ;
 * - `EXPIRED` : l'offre est finie, sa date de fin (`endsAt`) passée ;
 * - `LEFT` : le service ne rend plus l'offre que le poste avait, qui n'est pas finie : la personne n'y est plus ;
 * - `CLOCK` : l'horloge du poste est en retard sur la dernière heure vue. Fausse, on la remet à l'heure ; juste (elle
 *   avançait quand l'heure a été vue), on rouvre l'app en ligne : la licence neuve repart de l'heure du service.
 */
export type LicenseState = "FREE" | "ACTIVE" | "ENDING" | "GRACE" | "LAPSED" | "EXPIRED" | "LEFT" | "CLOCK"

/** L'offre d'une équipe : l'essai, l'attribution à la main (le pilote), l'abonnement. */
export type LicensePlan = "TRIAL" | "GRANTED" | "TEAM"

export interface LicenseStatus {
  state: LicenseState
  plan: LicensePlan | null
  organization: string | null
  role: "OWNER" | "ADMIN" | "MEMBER" | null
  seats: number | null
  /** Dates de l'API, en UTC sans fuseau : à lire avec `parseServerDate`. */
  expiresAt: string | null
  endsAt: string | null
  graceUntil: string | null
  /** Le prochain renouvellement de l'abonnement de l'équipe, quand il se renouvelle : l'offre n'a alors pas de fin. */
  renewsAt: string | null
  /** Un paiement de l'abonnement a échoué, et Stripe le relance : l'offre finit à `endsAt` si rien ne change. */
  paymentFailed: boolean
  /**
   * La période de l'abonnement Stripe de l'équipe, tant qu'il court (résilié, jusqu'à sa fin) ; vide sans lui, et
   * absente d'une licence signée avant ce champ.
   */
  interval?: "MONTH" | "YEAR" | null
}

export async function getLicenseStatus(): Promise<LicenseStatus> {
  const res = await apiClient.get<{ data: LicenseStatus }>(DESKTOP_LICENSE_ROUTES.STATUS, { silentError: true })
  return res.data.data
}
