/**
 * Payer l'équipe depuis l'app desktop (Stripe, dans le navigateur) : qui le peut, ce qu'il en coûte, et quand le paiement
 * est arrivé. Pur : la carte de l'offre, son dialogue et le store de la licence le partagent. Les prix sont ceux des prix
 * Stripe que pose le CEO (12 € HT par personne et par mois, 120 € HT par an) : la page de Stripe montre le montant facturé.
 */
import type { CONSTANTS_EN } from "./constants_en"
import type { LicenseStatus } from "./api/license-service"
import type { DesktopBillingInterval } from "./desktop"
import { licenseDay } from "./desktop-license"
import { parseServerDate } from "./utils/server-date"

type Texts = typeof CONSTANTS_EN.desktopLicense

/** Les sièges d'une équipe, comme le service les accepte (`DesktopCheckoutRequest`) : deux personnes au moins. */
export const MIN_SEATS = 2
export const MAX_SEATS = 9999

/** Le nom d'une équipe, au plus (la base, V138). */
export const MAX_TEAM_NAME = 120

/** Le prix d'un siège hors taxes, en euros, pour la période. */
export const SEAT_PRICE: Record<DesktopBillingInterval, number> = { MONTH: 12, YEAR: 120 }

/** Ce que la carte propose : prendre l'abonnement d'équipe, ou gérer celui que l'équipe paie. */
export type BillingAction = "subscribe" | "manage"

/**
 * Seule la propriétaire paie l'équipe et gère son abonnement (cf. `TeamBilling`) : sans équipe (ou après l'avoir quittée),
 * la personne en prend une, qui se crée au paiement ; propriétaire d'un essai, d'une offre donnée ou d'une offre finie,
 * elle la passe à l'abonnement ; propriétaire d'une équipe qui paie par Stripe, elle le gère. Une équipe payée sans
 * abonnement qui court (héritée d'une propriétaire effacée, ou dont l'abonnement est fini) n'a rien à gérer : sa
 * propriétaire la paie. Un admin ou un membre n'a rien à payer. Hors ligne trop longtemps, ou l'horloge en retard, la
 * licence demande d'abord de se reconnecter.
 */
export function billingAction(status: LicenseStatus): BillingAction | null {
  switch (status.state) {
    case "FREE":
    case "LEFT":
      return "subscribe"
    case "EXPIRED":
      return status.role === null || status.role === "OWNER" ? "subscribe" : null
    case "ACTIVE":
    case "ENDING":
    case "GRACE":
      if (status.role !== "OWNER") return null
      return status.plan === "TEAM" && paysByStripe(status) ? "manage" : "subscribe"
    default:
      return null
  }
}

/**
 * L'équipe paie par un abonnement Stripe qui court : la licence dit sa période, ou, signée avant ce champ, son
 * renouvellement.
 */
function paysByStripe(status: LicenseStatus): boolean {
  return Boolean(status.interval) || status.renewsAt !== null
}

/**
 * Le nom du bouton et du dialogue : passer à l'équipe, ou, pour une équipe offerte ou déjà en offre d'équipe qui court
 * encore, la payer. Depuis « Team (complimentary) » ou « Team », « Upgrade » ne monterait vers rien.
 */
export function upgradeLabel(t: Texts, status: LicenseStatus): string {
  const running = status.state === "ACTIVE" || status.state === "ENDING" || status.state === "GRACE"
  return (status.plan === "GRANTED" || status.plan === "TEAM") && running ? t.payForTeam : t.upgrade
}

/** À un admin ou à un membre d'une équipe : c'est la propriétaire qui la paie. */
export function ownerManagesLine(t: Texts, status: LicenseStatus): string | null {
  if (status.role === null || status.role === "OWNER") return null
  return status.state === "ACTIVE" || status.state === "ENDING" || status.state === "GRACE" || status.state === "EXPIRED"
    ? t.ownerManages
    : null
}

/** La personne n'a pas d'équipe où l'abonnement irait : le paiement en crée une, qu'elle nomme. */
export function needsTeamName(status: LicenseStatus): boolean {
  return status.state === "FREE" || status.state === "LEFT" || status.organization === null
}

/** Les sièges proposés d'abord : ceux de l'équipe, deux au moins. */
export function defaultSeats(status: LicenseStatus): number {
  if (needsTeamName(status) || !status.seats) return MIN_SEATS
  return Math.min(MAX_SEATS, Math.max(MIN_SEATS, status.seats))
}

/** Un nombre de sièges que le service accepte, ou `null`. */
export function readSeats(value: string): number | null {
  if (!/^\d{1,4}$/.test(value.trim())) return null
  const seats = Number(value.trim())
  return seats >= MIN_SEATS && seats <= MAX_SEATS ? seats : null
}

const EUROS = new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR", maximumFractionDigits: 0 })

/** Le total de la période pour ces sièges, hors taxes : « €24 per month, excl. VAT ». */
export function totalLine(t: Texts, interval: DesktopBillingInterval, seats: number): string {
  const total = EUROS.format(SEAT_PRICE[interval] * seats)
  return (interval === "MONTH" ? t.totalMonthly : t.totalYearly).replace("{total}", total)
}

/**
 * Le premier paiement attend la fin de l'offre qui court si elle est au moins à 49 heures : la règle du service
 * (`TeamBilling.FIRST_PAYMENT_MIN_DELAY`, d'après Stripe), pour que les jours déjà donnés ou payés ne se paient pas.
 */
export const FIRST_PAYMENT_MIN_DELAY_MS = 49 * 60 * 60 * 1000

/** « Your first payment is on 6 January 2027, when your current plan ends. », ou rien si l'équipe paie tout de suite. */
export function firstPaymentLine(t: Texts, status: LicenseStatus, now: number = Date.now()): string | null {
  const running = status.state === "ACTIVE" || status.state === "ENDING" || status.state === "GRACE"
  if (!running || needsTeamName(status) || !status.endsAt) return null
  if (parseServerDate(status.endsAt).getTime() - now <= FIRST_PAYMENT_MIN_DELAY_MS) return null
  return t.firstPayment.replace("{date}", licenseDay(status.endsAt))
}

/** La licence de l'équipe payée est là : l'attente du paiement s'arrête. */
export function isPaidTeam(status: LicenseStatus | null): boolean {
  return status?.plan === "TEAM" && (status.state === "ACTIVE" || status.state === "ENDING")
}
