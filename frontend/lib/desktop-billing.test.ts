import { describe, expect, it } from "vitest"

import { CONSTANTS_EN } from "./constants_en"
import type { LicenseStatus } from "./api/license-service"
import type { DesktopBillingPrices } from "./desktop"
import {
  amountNote,
  billingAction,
  defaultSeats,
  formatAmount,
  firstPaymentLine,
  isPaidTeam,
  needsTeamName,
  ownerManagesLine,
  readSeats,
  seatPriceLine,
  totalLine,
  upgradeLabel,
} from "./desktop-billing"

const t = CONSTANTS_EN.desktopLicense
const FREE: LicenseStatus = { state: "FREE", plan: null, organization: null, role: null, seats: null, expiresAt: null,
  endsAt: null, graceUntil: null, renewsAt: null, paymentFailed: false }
const TRIAL: LicenseStatus = { state: "ACTIVE", plan: "TRIAL", organization: "Analytical Engines", role: "OWNER", seats: 5,
  expiresAt: "2027-01-06T10:00:00", endsAt: "2027-01-20T00:00:00", graceUntil: null, renewsAt: null, paymentFailed: false }
const PAID: LicenseStatus = { ...TRIAL, plan: "TEAM", endsAt: null, renewsAt: "2027-01-31T00:00:00" }

describe("who pays for the team, and how much", () => {
  it("offers the subscription to someone without a team, and to the owner of a trial, a granted or an ended plan", () => {
    expect(billingAction(FREE)).toBe("subscribe")
    expect(billingAction({ ...FREE, state: "LEFT", organization: "Analytical Engines", role: "MEMBER" })).toBe("subscribe")
    expect(billingAction(TRIAL)).toBe("subscribe")
    expect(billingAction({ ...TRIAL, plan: "GRANTED", state: "ENDING" })).toBe("subscribe")
    expect(billingAction({ ...TRIAL, state: "GRACE" })).toBe("subscribe")
    expect(billingAction({ ...PAID, state: "EXPIRED" })).toBe("subscribe")
    expect(billingAction({ ...PAID, state: "EXPIRED", role: null })).toBe("subscribe")
  })

  it("lets the owner of a paid team manage it, and nobody else pay or manage", () => {
    expect(billingAction(PAID)).toBe("manage")
    expect(billingAction({ ...PAID, interval: "MONTH" })).toBe("manage")
    expect(billingAction({ ...PAID, state: "ENDING", paymentFailed: true })).toBe("manage")
    // Un paiement échoué, ou résilié jusqu'à sa fin : plus de renouvellement, l'abonnement court, la propriétaire le gère.
    expect(billingAction({ ...PAID, state: "ENDING", renewsAt: null, endsAt: "2027-01-15T00:00:00", paymentFailed: true,
      interval: "MONTH" })).toBe("manage")
    expect(billingAction({ ...PAID, renewsAt: null, endsAt: "2027-01-31T00:00:00", interval: "YEAR" })).toBe("manage")
    expect(billingAction({ ...PAID, role: "ADMIN" })).toBeNull()
    expect(billingAction({ ...TRIAL, role: "MEMBER" })).toBeNull()
    expect(billingAction({ ...PAID, state: "EXPIRED", role: "MEMBER" })).toBeNull()
    // Hors ligne trop longtemps, ou l'horloge en retard : se reconnecter d'abord.
    expect(billingAction({ ...PAID, state: "LAPSED" })).toBeNull()
    expect(billingAction({ ...TRIAL, state: "CLOCK" })).toBeNull()
  })

  it("lets the heir of a paid team pay for it before its end, since it has no subscription left to manage", () => {
    // La propriétaire qui payait a été effacée : l'équipe garde la période payée, sans abonnement.
    const inherited = { ...PAID, renewsAt: null, endsAt: "2027-01-31T00:00:00", interval: null }
    expect(billingAction(inherited)).toBe("subscribe")
    expect(billingAction({ ...inherited, state: "ENDING" })).toBe("subscribe")
    expect(billingAction({ ...inherited, interval: undefined })).toBe("subscribe")
    expect(upgradeLabel(t, inherited)).toBe("Pay for Team")
    expect(upgradeLabel(t, { ...inherited, state: "EXPIRED" })).toBe("Upgrade to Team")
    expect(billingAction({ ...inherited, role: "ADMIN" })).toBeNull()
  })

  it("says the first payment waits for the end of the plan the team has, if Stripe can wait that long", () => {
    const now = Date.parse("2027-01-01T10:00:00Z")
    // L'essai finit le 20/01 : Stripe ne prend rien avant.
    expect(firstPaymentLine(t, TRIAL, now)).toBe("Your first payment is on 20 January 2027, when your current plan ends.")
    expect(firstPaymentLine(t, { ...TRIAL, plan: "GRANTED", state: "ENDING" }, now)).toBe(
      "Your first payment is on 20 January 2027, when your current plan ends.")
    // La période payée d'une équipe héritée, sans abonnement : de même.
    expect(firstPaymentLine(t, { ...PAID, renewsAt: null, endsAt: "2027-01-31T00:00:00", interval: null }, now))
      .toBe("Your first payment is on 31 January 2027, when your current plan ends.")
    // Moins de 49 heures, ou 49 tout juste : l'équipe paie tout de suite, comme le service le demande à Stripe.
    expect(firstPaymentLine(t, TRIAL, Date.parse("2027-01-17T23:00:00Z"))).toBeNull()
    expect(firstPaymentLine(t, TRIAL, Date.parse("2027-01-17T22:59:59Z"))).not.toBeNull()
    // Sans offre qui court, ou sans équipe : rien n'attend.
    expect(firstPaymentLine(t, { ...TRIAL, state: "EXPIRED" }, now)).toBeNull()
    expect(firstPaymentLine(t, FREE, now)).toBeNull()
    expect(firstPaymentLine(t, { ...TRIAL, state: "LEFT" }, now)).toBeNull()
    expect(firstPaymentLine(t, PAID, now)).toBeNull()
  })

  it("offers to pay for a granted team, which upgrading would not say, and to upgrade otherwise", () => {
    const granted = { ...TRIAL, plan: "GRANTED" as const }
    expect(upgradeLabel(t, granted)).toBe("Pay for Team")
    expect(upgradeLabel(t, { ...granted, state: "ENDING" })).toBe("Pay for Team")
    expect(upgradeLabel(t, { ...granted, state: "GRACE" })).toBe("Pay for Team")
    // Finie, l'offre donnée laisse la personne au gratuit : elle passe à l'équipe.
    expect(upgradeLabel(t, { ...granted, state: "EXPIRED" })).toBe("Upgrade to Team")
    expect(upgradeLabel(t, TRIAL)).toBe("Upgrade to Team")
    expect(upgradeLabel(t, FREE)).toBe("Upgrade to Team")
  })

  it("tells an admin or a member that the owner manages the plan", () => {
    expect(ownerManagesLine(t, { ...PAID, role: "MEMBER" })).toBe("Your team's owner manages its plan and its payment.")
    expect(ownerManagesLine(t, { ...TRIAL, role: "ADMIN", state: "EXPIRED" })).toBe(t.ownerManages)
    expect(ownerManagesLine(t, PAID)).toBeNull()
    expect(ownerManagesLine(t, FREE)).toBeNull()
    expect(ownerManagesLine(t, { ...PAID, role: "MEMBER", state: "LEFT" })).toBeNull()
  })

  it("asks a name only for a new team, and starts from the team's seats", () => {
    expect(needsTeamName(FREE)).toBe(true)
    expect(needsTeamName({ ...TRIAL, state: "LEFT" })).toBe(true)
    expect(needsTeamName(TRIAL)).toBe(false)
    expect(defaultSeats(FREE)).toBe(2)
    expect(defaultSeats(TRIAL)).toBe(5)
    expect(defaultSeats({ ...TRIAL, seats: 1 })).toBe(2)
    expect(defaultSeats({ ...TRIAL, seats: null })).toBe(2)
  })

  it("reads the seats as the service takes them", () => {
    expect(readSeats("2")).toBe(2)
    expect(readSeats(" 9999 ")).toBe(9999)
    for (const value of ["", "1", "10000", "2.5", "-3", "two", "1e3"]) expect(readSeats(value), value).toBeNull()
  })

  const PRICES: DesktopBillingPrices = { currency: "eur", monthly: 1200, yearly: 12000, vat: "ADDED" }

  it("writes Stripe's amounts in their currency, without decimals when they are round", () => {
    expect(formatAmount("eur", 1200)).toBe("€12")
    expect(formatAmount("eur", 1250)).toBe("€12.50")
    expect(formatAmount("eur", 12000000)).toBe("€120,000")
    expect(formatAmount("usd", 999)).toBe("US$9.99")
    expect(formatAmount("jpy", 1200)).toBe("JP¥1,200")
  })

  it("says the seat price for the period, and what the year saves over twelve months", () => {
    expect(seatPriceLine(t, PRICES, "MONTH")).toBe("€12 per person per month")
    expect(seatPriceLine(t, PRICES, "YEAR")).toBe("€120 per person per year, 2 months free")
    expect(seatPriceLine(t, { ...PRICES, yearly: 13200 }, "YEAR")).toBe("€132 per person per year, 1 month free")
    expect(seatPriceLine(t, { ...PRICES, yearly: 12500 }, "YEAR")).toBe("€125 per person per year, save €19")
    expect(seatPriceLine(t, { ...PRICES, yearly: 12450 }, "YEAR")).toBe("€124.50 per person per year, save €19.50")
    expect(seatPriceLine(t, { ...PRICES, yearly: 14400 }, "YEAR")).toBe("€144 per person per year")
    expect(seatPriceLine(t, { ...PRICES, yearly: 15000 }, "YEAR")).toBe("€150 per person per year")
  })

  it("says the total for the period, with VAT only as Stripe will charge it", () => {
    expect(totalLine(t, PRICES, "MONTH", 2)).toBe("€24 per month, excl. VAT")
    expect(totalLine(t, PRICES, "YEAR", 3)).toBe("€360 per year, excl. VAT")
    expect(totalLine(t, PRICES, "YEAR", 1000)).toBe("€120,000 per year, excl. VAT")
    expect(totalLine(t, { ...PRICES, vat: "INCLUDED" }, "MONTH", 2)).toBe("€24 per month, VAT included")
    expect(totalLine(t, { ...PRICES, vat: null }, "MONTH", 2)).toBe("€24 per month")
  })

  it("says Stripe shows the exact amount when the app does not know it, once the prices are read", () => {
    const note = "Stripe shows the exact amount, with VAT if it applies, before you pay."
    expect(amountNote(t, null, false)).toBeNull()
    expect(amountNote(t, null, true)).toBe(note)
    expect(amountNote(t, { ...PRICES, vat: null }, true)).toBe(note)
    expect(amountNote(t, PRICES, true)).toBeNull()
    expect(amountNote(t, { ...PRICES, vat: "INCLUDED" }, true)).toBeNull()
  })

  it("knows when the paid team's license is there", () => {
    expect(isPaidTeam(PAID)).toBe(true)
    expect(isPaidTeam({ ...PAID, state: "ENDING" })).toBe(true)
    expect(isPaidTeam(TRIAL)).toBe(false)
    expect(isPaidTeam({ ...PAID, state: "EXPIRED" })).toBe(false)
    expect(isPaidTeam(null)).toBe(false)
  })
})
