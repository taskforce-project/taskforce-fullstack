/**
 * Payer l'équipe depuis l'app desktop (Stripe, dans le navigateur) : qui le peut, ce qu'il en coûte, et quand le paiement
 * est arrivé. Pur : la carte de l'offre, son dialogue et le store de la licence le partagent. Les prix sont ceux que Stripe
 * facture, lus par le service (`TeamPrices`) : sans eux, l'app dit que la page de Stripe montrera le montant.
 */
import type { CONSTANTS_EN } from "./constants_en"
import type { LicenseStatus } from "./api/license-service"
import type { DesktopBillingInterval, DesktopBillingPrices } from "./desktop"
import { licenseDay } from "./desktop-license"
import { parseServerDate } from "./utils/server-date"

type Texts = typeof CONSTANTS_EN.desktopLicense

/** Les sièges d'une équipe, comme le service les accepte (`DesktopCheckoutRequest`) : deux personnes au moins. */
export const MIN_SEATS = 2
export const MAX_SEATS = 9999

/** Le nom d'une équipe, au plus (la base, V138). */
export const MAX_TEAM_NAME = 120

/**
 * L'offre Équipe est en vente : la carte propose de la payer. Éteinte par défaut (Pierre, 27/12/2026 : pas de vente avant
 * les validations à plusieurs) ; une construction l'allume par `NEXT_PUBLIC_TEAM_ON_SALE=true`, figée au build comme
 * toute `NEXT_PUBLIC_*` : le kit d'essai du paiement le fait. Éteinte, la carte dit ce que l'équipe apportera et où écrire,
 * et un abonnement qui court se gère toujours.
 */
export const TEAM_ON_SALE = process.env.NEXT_PUBLIC_TEAM_ON_SALE === "true"

/** L'adresse où dire son intérêt pour l'équipe, lisible sur la carte, et l'objet déjà rempli de l'e-mail. */
export const TEAM_CONTACT = "contact@taskforce-project.fr"
export const TEAM_CONTACT_SUBJECT = "TaskForce Team"
export const teamContactHref = (): string => `mailto:${TEAM_CONTACT}?subject=${encodeURIComponent(TEAM_CONTACT_SUBJECT)}`

/**
 * Ce que la carte propose : prendre l'abonnement d'équipe, gérer celui que l'équipe paie, ou, l'offre hors vente, écrire
 * pour dire son intérêt.
 */
export type BillingAction = "subscribe" | "manage" | "contact"

/**
 * Seule la propriétaire paie l'équipe et gère son abonnement (cf. `TeamBilling`) : sans équipe (ou après l'avoir quittée),
 * la personne en prend une, qui se crée au paiement ; propriétaire d'un essai, d'une offre donnée ou d'une offre finie,
 * elle la passe à l'abonnement ; propriétaire d'une équipe qui paie par Stripe, elle le gère. Une équipe payée sans
 * abonnement qui court (héritée d'une propriétaire effacée, ou dont l'abonnement est fini) n'a rien à gérer : sa
 * propriétaire la paie. Un admin ou un membre n'a rien à payer. Hors ligne trop longtemps, ou l'horloge en retard, la
 * licence demande d'abord de se reconnecter.
 *
 * Hors vente (`onSale` faux), qui pourrait s'abonner lit où écrire (« contact »), sauf qui a déjà une équipe offerte ou
 * payée qui court : rien ne lui est proposé. Un abonnement qui court se gère encore.
 */
export function billingAction(status: LicenseStatus, onSale: boolean = TEAM_ON_SALE): BillingAction | null {
  const action = saleAction(status)
  if (onSale || action !== "subscribe") return action
  const teamRunning = (status.plan === "GRANTED" || status.plan === "TEAM")
    && (status.state === "ACTIVE" || status.state === "ENDING" || status.state === "GRACE")
  return teamRunning ? null : "contact"
}

function saleAction(status: LicenseStatus): "subscribe" | "manage" | null {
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

/**
 * Un montant de Stripe, dans la plus petite unité de sa devise, écrit dans la devise : « €12 », « €12.50 », « ¥1,200 ».
 * Un montant rond s'écrit sans décimales.
 */
export function formatAmount(currency: string, minor: number): string {
  const code = currency.toUpperCase()
  const digits = new Intl.NumberFormat("en-GB", { style: "currency", currency: code }).resolvedOptions()
    .maximumFractionDigits ?? 2
  const value = minor / 10 ** digits
  const whole = Number.isInteger(value)
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: code,
    minimumFractionDigits: whole ? 0 : digits,
    maximumFractionDigits: whole ? 0 : digits,
  }).format(value)
}

const seatPrice = (prices: DesktopBillingPrices, interval: DesktopBillingInterval): number =>
  interval === "MONTH" ? prices.monthly : prices.yearly

/**
 * Le prix d'un siège pour la période : « €12 per person per month » ; l'année dit ce qu'elle fait gagner sur douze mois,
 * en mois offerts quand ils tombent juste (« 2 months free »), sinon en montant.
 */
export function seatPriceLine(t: Texts, prices: DesktopBillingPrices, interval: DesktopBillingInterval): string {
  const price = formatAmount(prices.currency, seatPrice(prices, interval))
  if (interval === "MONTH") return t.monthlyPrice.replace("{price}", price)
  const saving = prices.monthly * 12 - prices.yearly
  if (saving <= 0) return t.yearlyPrice.replace("{price}", price)
  if (saving % prices.monthly === 0) {
    const months = saving / prices.monthly
    return months === 1
      ? t.yearlyMonthFree.replace("{price}", price)
      : t.yearlyMonthsFree.replace("{price}", price).replace("{months}", String(months))
  }
  return t.yearlySaving.replace("{price}", price).replace("{saving}", formatAmount(prices.currency, saving))
}

/**
 * Le total de la période pour ces sièges, avec la TVA comme Stripe l'appliquera : « €24 per month, excl. VAT », « €24 per
 * month, VAT included », ou « €24 per month » quand l'app ne le sait pas (cf. {@link amountNote}).
 */
export function totalLine(t: Texts, prices: DesktopBillingPrices, interval: DesktopBillingInterval, seats: number): string {
  const total = (interval === "MONTH" ? t.totalMonthly : t.totalYearly)
    .replace("{total}", formatAmount(prices.currency, seatPrice(prices, interval) * seats))
  if (prices.vat === "ADDED") return `${total}, ${t.vatAdded}`
  if (prices.vat === "INCLUDED") return `${total}, ${t.vatIncluded}`
  return total
}

/**
 * Sans prix, ou sans savoir comment la TVA s'y applique : la page de Stripe montre le montant exact avant le paiement, une
 * phrase vraie dans tous les cas. Rien tant que les prix ne sont pas lus : elle ne s'affiche pas pour disparaître.
 */
export function amountNote(t: Texts, prices: DesktopBillingPrices | null, read: boolean): string | null {
  if (!read) return null
  return prices === null || prices.vat === null ? t.amountAtStripe : null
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
