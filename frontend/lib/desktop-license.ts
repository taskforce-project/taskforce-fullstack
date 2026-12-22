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

/** Le nom de l'offre : gratuit sans licence, sinon l'essai, l'équipe offerte ou l'équipe. */
export function planName(t: Texts, status: LicenseStatus): string {
  if (status.state === "FREE" || status.state === "LEFT") return t.free
  if (status.plan === "TRIAL") return t.trial
  if (status.plan === "GRANTED") return t.granted
  return t.team
}

/** L'équipe, combien de personnes elle peut compter, et le rôle de la personne ; rien sans licence. */
export function organizationLine(t: Texts, status: LicenseStatus): string | null {
  if (status.state === "FREE" || status.state === "LEFT" || !status.organization || !status.role) return null
  const role = status.role === "OWNER" ? t.owner : status.role === "ADMIN" ? t.admin : t.member
  const people = !status.seats || status.seats === 1 ? t.person : t.people.replace("{count}", String(status.seats))
  return t.organization
    .replace("{organization}", status.organization)
    .replace("{people}", people)
    .replace("{role}", role)
}

/** Ce que la carte dit de l'échéance, état par état. */
export function validityLine(t: Texts, status: LicenseStatus): string {
  switch (status.state) {
    case "FREE":
      return t.freeHint
    case "ACTIVE":
      return status.endsAt ? t.endsOn.replace("{date}", licenseDay(status.endsAt)) : t.renewed
    case "ENDING":
      return t.endsOn.replace("{date}", licenseDay(status.endsAt))
    case "GRACE":
      return t.grace.replace("{date}", licenseDay(status.graceUntil))
    case "LAPSED":
      return t.lapsed
    case "EXPIRED":
      return (status.plan === "TRIAL" ? t.endedTrial : t.ended).replace("{date}", licenseDay(status.endsAt))
    case "LEFT":
      return t.left
    case "CLOCK":
      return t.clock
  }
}

/**
 * Ce qui reste quand l'offre finit, ou risque de finir : tout ce que la personne a fait, lisible et exportable, et
 * l'usage seul, gratuit. Rien n'est dit de ce qui s'arrête : aucune fonction ne lit encore la licence.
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
      return (status.plan === "TRIAL" ? t.endingTrial : t.ending).replace("{date}", licenseDay(status.endsAt))
    case "GRACE":
    case "LAPSED":
    case "EXPIRED":
    case "LEFT":
    case "CLOCK":
      return validityLine(t, status)
    default:
      return null
  }
}
