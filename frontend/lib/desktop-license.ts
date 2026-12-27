/**
 * Les mots de la licence de l'app desktop (cf. `license-service.ts`) : le nom de l'offre, l'équipe, l'échéance, et le
 * bandeau quand il y a quelque chose à savoir ou à faire. Pur : la carte des réglages et le bandeau les partagent.
 */
import type { CONSTANTS_EN } from "./constants_en"
import type { LicenseStatus } from "./api/license-service"
import { parseServerDate } from "./utils/server-date"

type Texts = typeof CONSTANTS_EN.desktopLicense

/** Une date de l'API, dite pour la personne en anglais britannique, comme les règles (« 31 March 2027 ») ; vide sans date. */
export function licenseDay(value: string | null): string {
  if (!value) return ""
  const date = parseServerDate(value)
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })
}

/**
 * Le nom de l'offre : gratuit sans licence, après l'offre, et quand elle s'est perdue hors ligne (ce que la personne a
 * maintenant) ; sinon l'essai, l'équipe offerte ou l'équipe.
 */
export function planName(t: Texts, status: LicenseStatus): string {
  if (status.state === "FREE" || status.state === "LEFT" || status.state === "LAPSED" || status.state === "EXPIRED") {
    return t.free
  }
  if (status.plan === "TRIAL") return t.trial
  if (status.plan === "GRANTED") return t.granted
  return t.team
}

/**
 * L'équipe, combien de personnes elle peut compter, et le rôle de la personne ; après la fin, au passé, avec la date ;
 * rien sans licence, ni quand l'offre s'est perdue hors ligne : la ligne de l'échéance nomme l'offre d'équipe.
 */
export function organizationLine(t: Texts, status: LicenseStatus): string | null {
  if (status.state === "FREE" || status.state === "LEFT" || status.state === "LAPSED") return null
  if (!status.organization || !status.role) return null
  const role = status.role === "OWNER" ? t.owner : status.role === "ADMIN" ? t.admin : t.member
  if (status.state === "EXPIRED") {
    return (status.plan === "TRIAL" ? t.organizationEndedTrial : t.organizationEnded)
      .replace("{organization}", status.organization)
      .replace("{date}", licenseDay(status.endsAt))
      .replace("{role}", role)
  }
  const people = !status.seats || status.seats === 1 ? t.person : t.people.replace("{count}", String(status.seats))
  return t.organization
    .replace("{organization}", status.organization)
    .replace("{people}", people)
    .replace("{role}", role)
}

/**
 * La grâce finit avec l'offre : la fin de l'offre tombe avant la fin de ses 14 jours, et le backend local la plafonne
 * à cette date. Se connecter ne garderait alors l'offre que jusqu'à ce même jour.
 */
function graceEndsWithPlan(status: LicenseStatus): boolean {
  if (status.state !== "GRACE" || !status.endsAt || !status.graceUntil) return false
  return parseServerDate(status.graceUntil).getTime() >= parseServerDate(status.endsAt).getTime()
}

/**
 * La fin prévue de l'offre, ou de l'essai, avec sa date. Un paiement échoué la dit avec ce qui l'évite : Stripe relance,
 * et la carte mise à jour garde l'offre. Seule la propriétaire la met à jour : elle lit où, les autres lisent qui.
 */
function endingLine(t: Texts, status: LicenseStatus): string {
  if (status.paymentFailed) {
    return (status.role === "OWNER" ? t.paymentFailedOwner : t.paymentFailedMember).replace("{date}", licenseDay(status.endsAt))
  }
  return (status.plan === "TRIAL" ? t.endingTrial : t.ending).replace("{date}", licenseDay(status.endsAt))
}

/** Le renouvellement, avec sa période quand la licence la dit : « Renews monthly on 12 January 2027. » */
function renewalLine(t: Texts, status: LicenseStatus, renewsAt: string): string {
  const line = status.interval === "MONTH" ? t.renewsMonthlyOn : status.interval === "YEAR" ? t.renewsYearlyOn : t.renewsOn
  return line.replace("{date}", licenseDay(renewsAt))
}

/** Ce que la carte dit de l'échéance, état par état. */
export function validityLine(t: Texts, status: LicenseStatus): string {
  switch (status.state) {
    case "FREE":
      return t.freeHint
    case "ACTIVE":
      // L'abonnement qui se renouvelle dit quand, sans fin ; l'offre qui finit dit sa fin.
      if (status.paymentFailed && status.endsAt) return endingLine(t, status)
      if (status.renewsAt) return renewalLine(t, status, status.renewsAt)
      return status.endsAt ? t.endsOn.replace("{date}", licenseDay(status.endsAt)) : t.renewed
    case "ENDING":
      return status.paymentFailed ? endingLine(t, status) : t.endsOn.replace("{date}", licenseDay(status.endsAt))
    case "GRACE":
      // Plafonnée par la fin de l'offre, la grâce ne promet pas de la garder : la carte dit la fin.
      return graceEndsWithPlan(status)
        ? t.endsOn.replace("{date}", licenseDay(status.endsAt))
        : t.grace.replace("{date}", licenseDay(status.graceUntil))
    case "LAPSED":
      return t.lapsed
    case "EXPIRED":
      return (status.plan === "TRIAL" ? t.endedTrial : t.ended).replace("{date}", licenseDay(status.endsAt))
    case "LEFT":
      // Une surprise, avant la fin prévue : à qui demander, sauf pour le propriétaire, qui n'a personne au-dessus.
      return status.role === "OWNER" ? t.left : `${t.left} ${t.leftAsk}`
    case "CLOCK":
      return t.clock
  }
}

/**
 * Les lignes de la carte, sous le nom de l'offre : l'équipe, l'échéance, puis ce qui reste. Après la fin, la ligne de
 * l'équipe porte la date : l'échéance ne la redit pas.
 */
export function cardLines(t: Texts, status: LicenseStatus): string[] {
  const organization = organizationLine(t, status)
  const validity = status.state === "EXPIRED" && organization ? null : validityLine(t, status)
  return [organization, validity, keepsLine(t, status)].filter((line): line is string => line !== null)
}

/**
 * Le ton du bandeau : une information pour la fin prévue de l'offre, l'offre finie et la grâce qui finit avec l'offre,
 * qui ne demandent rien ; un avertissement pour le paiement échoué, la grâce, l'offre perdue hors ligne et l'horloge, où
 * il y a quelque chose à faire. Le paiement échoué est le seul où l'équipe se perd si personne n'agit.
 */
export function noticeTone(status: LicenseStatus): "info" | "warning" {
  if (status.paymentFailed && (status.state === "ACTIVE" || status.state === "ENDING" || status.state === "GRACE")) {
    return "warning"
  }
  if (status.state === "GRACE") return graceEndsWithPlan(status) ? "info" : "warning"
  return status.state === "LAPSED" || status.state === "CLOCK" ? "warning" : "info"
}

/** Les derniers jours avant une échéance : un bandeau fermé plus tôt revient une fois, pas avant. */
export const LAST_DAYS = 3

/**
 * Ce que retient la fermeture du bandeau : l'état et sa date (la fin de l'offre, ou de la grâce), et, avant une
 * échéance, la phase : fermé plus tôt, il revient aux {@link LAST_DAYS} derniers jours, puis plus. `null` quand la
 * fermeture ne vaut que jusqu'au prochain lancement : l'offre perdue hors ligne et l'horloge demandent d'agir.
 */
export function noticeKey(status: LicenseStatus, now: Date): string | null {
  const phase = (deadline: string | null) => {
    const left = deadline ? parseServerDate(deadline).getTime() - now.getTime() : Number.POSITIVE_INFINITY
    return left <= LAST_DAYS * 24 * 60 * 60 * 1000 ? "last" : "early"
  }
  switch (status.state) {
    case "ENDING":
      return `ENDING:${status.endsAt}:${phase(status.endsAt)}`
    case "GRACE":
      return `GRACE:${status.graceUntil}:${phase(status.graceUntil)}`
    case "EXPIRED":
      return `EXPIRED:${status.endsAt}`
    case "LEFT":
      return `LEFT:${status.organization}:${status.endsAt}`
    default:
      return null
  }
}

/**
 * Ce qui reste quand l'offre finit, ou risque de finir (l'horloge comprise, qui la suspend) : tout ce que la personne a
 * fait, lisible et exportable, et l'usage seul, gratuit. Rien n'est dit de ce qui s'arrête : aucune fonction ne lit
 * encore la licence.
 */
export function keepsLine(t: Texts, status: LicenseStatus | null): string | null {
  switch (status?.state) {
    case "ACTIVE":
      return status.endsAt ? t.keeps : null
    case "ENDING":
    case "GRACE":
    case "LAPSED":
    case "EXPIRED":
    case "LEFT":
    case "CLOCK":
      return t.keeps
    default:
      return null
  }
}

/**
 * Le bandeau du haut de la fenêtre : seulement quand l'offre finit bientôt, attend le réseau, s'est perdue hors ligne, est
 * finie, ou l'horloge recule.
 */
export function noticeText(t: Texts, status: LicenseStatus | null): string | null {
  switch (status?.state) {
    case "ENDING":
      return endingLine(t, status)
    case "GRACE":
      return graceEndsWithPlan(status) ? endingLine(t, status) : validityLine(t, status)
    case "LAPSED":
    case "EXPIRED":
    case "LEFT":
    case "CLOCK":
      return validityLine(t, status)
    default:
      return null
  }
}
