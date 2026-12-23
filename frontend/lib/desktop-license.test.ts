import { describe, expect, it } from "vitest"

import { CONSTANTS_EN } from "./constants_en"
import type { LicenseStatus } from "./api/license-service"
import {
  cardLines,
  keepsLine,
  licenseDay,
  noticeKey,
  noticeText,
  noticeTone,
  organizationLine,
  planName,
  validityLine,
} from "./desktop-license"

const t = CONSTANTS_EN.desktopLicense
const FREE: LicenseStatus = { state: "FREE", plan: null, organization: null, role: null, seats: null, expiresAt: null,
  endsAt: null, graceUntil: null, renewsAt: null, paymentFailed: false }
const TEAM: LicenseStatus = { state: "ACTIVE", plan: "TEAM", organization: "Analytical Engines", role: "MEMBER", seats: 5,
  expiresAt: "2027-01-06T10:00:00", endsAt: null, graceUntil: null, renewsAt: null, paymentFailed: false }

describe("the words of the desktop license", () => {
  it("says the plan is free without a license, and why that is enough", () => {
    expect(planName(t, FREE)).toBe("Free")
    expect(organizationLine(t, FREE)).toBeNull()
    expect(validityLine(t, FREE)).toBe("Everything you do on your own is free.")
    expect(noticeText(t, FREE)).toBeNull()
    expect(noticeText(t, null)).toBeNull()
  })

  it("names the plan, the team, how many people it can have and the person's role", () => {
    expect(planName(t, TEAM)).toBe("Team")
    expect(planName(t, { ...TEAM, plan: "TRIAL" })).toBe("Team trial")
    expect(planName(t, { ...TEAM, plan: "GRANTED" })).toBe("Team (complimentary)")
    expect(organizationLine(t, TEAM)).toBe("Analytical Engines, up to 5 people. You are a member.")
    expect(organizationLine(t, { ...TEAM, role: "OWNER" })).toBe("Analytical Engines, up to 5 people. You are the owner.")
    expect(organizationLine(t, { ...TEAM, role: "ADMIN", seats: 1 })).toBe("Analytical Engines, 1 person. You are an admin.")
    expect(organizationLine(t, { ...TEAM, seats: null })).toBe("Analytical Engines, 1 person. You are a member.")
  })

  it("says when an active plan ends, or that it renews online", () => {
    expect(validityLine(t, TEAM)).toBe("Renewed online every day TaskForce is open.")
    const offered = { ...TEAM, plan: "GRANTED" as const, endsAt: "2027-03-31T00:00:00" }
    expect(validityLine(t, offered)).toBe(`Ends on ${licenseDay("2027-03-31T00:00:00")}.`)
    expect(noticeText(t, offered)).toBeNull()
  })

  it("says when a subscription renews, with no end and no notice", () => {
    const renewing = { ...TEAM, renewsAt: "2027-01-31T00:00:00" }

    expect(validityLine(t, renewing)).toBe(`Renews on ${licenseDay("2027-01-31T00:00:00")}.`)
    // La licence dit la période de l'abonnement : la carte dit à quel rythme il se renouvelle.
    expect(validityLine(t, { ...renewing, interval: "MONTH" })).toBe("Renews monthly on 31 January 2027.")
    expect(validityLine(t, { ...renewing, interval: "YEAR" })).toBe("Renews yearly on 31 January 2027.")
    expect(validityLine(t, { ...renewing, interval: null })).toBe("Renews on 31 January 2027.")
    expect(cardLines(t, renewing)).toEqual(["Analytical Engines, up to 5 people. You are a member.", "Renews on 31 January 2027."])
    expect(noticeText(t, renewing)).toBeNull()
    expect(keepsLine(t, renewing)).toBeNull()
  })

  it("says a failed payment, the end it brings and what avoids it, on the card and in the notice", () => {
    const failed = { ...TEAM, state: "ENDING" as const, endsAt: "2027-01-14T00:00:00", paymentFailed: true }
    const line = "The last payment for your team plan didn't go through. The plan ends on 14 January 2027 unless your team's owner updates the card."

    expect(validityLine(t, failed)).toBe(line)
    expect(noticeText(t, failed)).toBe(line)
    expect(validityLine(t, { ...failed, state: "ACTIVE" })).toBe(line)
    expect(noticeText(t, { ...failed, state: "GRACE", graceUntil: "2027-01-20T00:00:00" })).toBe(line)
    // L'avis de fin ne vient que d'un abonnement résilié ou d'un paiement échoué : rien sans fin.
    expect(validityLine(t, { ...failed, state: "ACTIVE", endsAt: null, renewsAt: "2027-01-31T00:00:00" }))
      .toBe("Renews on 31 January 2027.")
  })

  it("tells the owner where to update the card, and the others who does it", () => {
    const failed = { ...TEAM, state: "ENDING" as const, endsAt: "2027-01-14T00:00:00", paymentFailed: true }
    const owner = "The last payment for your team plan didn't go through. Update the card in Manage subscription before 14 January 2027 to keep the plan."
    const others = "The last payment for your team plan didn't go through. The plan ends on 14 January 2027 unless your team's owner updates the card."

    expect(noticeText(t, { ...failed, role: "OWNER" })).toBe(owner)
    expect(validityLine(t, { ...failed, role: "OWNER", state: "ACTIVE" })).toBe(owner)
    expect(noticeText(t, { ...failed, role: "ADMIN" })).toBe(others)
    expect(noticeText(t, { ...failed, role: "MEMBER" })).toBe(others)
  })

  it("warns about a failed payment: the team is lost if nobody acts", () => {
    const failed = { ...TEAM, state: "ENDING" as const, endsAt: "2027-01-14T00:00:00", paymentFailed: true }

    expect(noticeTone(failed)).toBe("warning")
    expect(noticeTone({ ...failed, role: "OWNER" })).toBe("warning")
    // La grâce qui finit avec l'offre est une information, sauf quand c'est un paiement échoué qui fait cette fin.
    expect(noticeTone({ ...failed, state: "GRACE", graceUntil: "2027-01-20T00:00:00" })).toBe("warning")
    expect(noticeTone({ ...failed, paymentFailed: false })).toBe("info")
    // L'offre finie ne demande plus rien.
    expect(noticeTone({ ...failed, state: "EXPIRED" })).toBe("info")
  })

  it("warns before the end of the plan, two weeks ahead", () => {
    const ending = { ...TEAM, state: "ENDING" as const, endsAt: "2027-03-31T00:00:00" }
    const day = licenseDay("2027-03-31T00:00:00")
    // En anglais britannique quel que soit le système, comme les règles.
    expect(day).toBe("31 March 2027")
    expect(validityLine(t, ending)).toBe(`Ends on ${day}.`)
    expect(noticeText(t, ending)).toBe(`Your team plan ends on ${day}.`)
    expect(noticeText(t, { ...ending, plan: "TRIAL" })).toBe(`Your team trial ends on ${day}.`)
  })

  it("asks to go online during the grace, and says when the clock is behind", () => {
    const grace = { ...TEAM, state: "GRACE" as const, graceUntil: "2027-04-14T10:00:00" }
    expect(noticeText(t, grace)).toBe(
      "TaskForce couldn't check your team plan while offline. "
      + `Connect to the internet before ${licenseDay("2027-04-14T10:00:00")} to keep it.`)
    // Rien qui fasse croire à un impayé : c'est le réseau qui a manqué.
    expect(noticeText(t, grace)).not.toMatch(/pay|renew/i)
    // Deux phrases, et le remède vrai dans les deux cas : l'horloge en retard se remet à l'heure ; juste (elle avait
    // avancé), une licence neuve du service la remet d'accord, et la coque en demande une à chaque lancement en ligne.
    expect(noticeText(t, { ...TEAM, state: "CLOCK" })).toBe("Your computer's clock is earlier than the last time TaskForce "
      + "ran. Set it to the right time, or, if it is right, restart TaskForce while online.")
  })

  it("says the end of the plan when the grace ends with it, instead of promising to keep it", () => {
    const keeps = "Everything you made stays here, readable and exportable, and what you do on your own stays free."
    // Hors ligne depuis plus de 30 jours juste avant la fin : le backend local plafonne la grâce à la fin de l'offre.
    const capped = { ...TEAM, plan: "GRANTED" as const, state: "GRACE" as const, endsAt: "2026-12-25T10:00:00",
      graceUntil: "2026-12-25T10:00:00" }
    expect(noticeText(t, capped)).toBe("Your team plan ends on 25 December 2026.")
    expect(noticeText(t, { ...capped, plan: "TRIAL" })).toBe("Your team trial ends on 25 December 2026.")
    expect(cardLines(t, capped)).toEqual(["Analytical Engines, up to 5 people. You are a member.",
      "Ends on 25 December 2026.", keeps])
    // Une information, comme la fin prévue : le bandeau ne demande rien, se connecter ne garderait l'offre que jusqu'à
    // ce même jour.
    expect(noticeTone(capped)).toBe("info")
    // Une grâce qui finit avant l'offre demande toujours de se connecter, en avertissement.
    const before = { ...capped, endsAt: "2027-03-31T10:00:00" }
    expect(noticeText(t, before)).toMatch(/Connect to the internet before 25 December 2026 to keep it\.$/)
    expect(validityLine(t, before)).toBe(noticeText(t, before))
    expect(noticeTone(before)).toBe("warning")
  })

  it("says the plan ended only on its end date, and the date; offline too long before that", () => {
    const ended = { ...TEAM, state: "EXPIRED" as const, endsAt: "2027-03-31T00:00:00" }
    const day = licenseDay("2027-03-31T00:00:00")
    expect(noticeText(t, ended)).toBe(`Your team plan ended on ${day}.`)
    expect(noticeText(t, { ...ended, plan: "TRIAL" })).toBe(`Your team trial ended on ${day}.`)
    const lapsed = { ...TEAM, state: "LAPSED" as const, endsAt: "2027-06-30T00:00:00" }
    expect(noticeText(t, lapsed)).toBe(
      "TaskForce has been offline too long to keep your team plan. Connect to the internet to get it back.")
    expect(validityLine(t, lapsed)).not.toMatch(/ended/)
  })

  it("shows an ended plan as Free, with the team in the past tense and its end date", () => {
    const ended = { ...TEAM, state: "EXPIRED" as const, endsAt: "2027-03-31T00:00:00" }
    const keeps = "Everything you made stays here, readable and exportable, and what you do on your own stays free."
    expect(planName(t, ended)).toBe("Free")
    expect(organizationLine(t, ended)).toBe("Your team plan with Analytical Engines ended on 31 March 2027. You were a member.")
    expect(organizationLine(t, { ...ended, plan: "TRIAL", role: "OWNER" }))
      .toBe("Your team trial with Analytical Engines ended on 31 March 2027. You were the owner.")
    // La date une fois : la ligne de l'équipe la porte, l'échéance ne la redit pas.
    expect(cardLines(t, ended)).toEqual(["Your team plan with Analytical Engines ended on 31 March 2027. You were a member.", keeps])
    expect(cardLines(t, { ...ended, organization: null })).toEqual(["Your team plan ended on 31 March 2027.", keeps])
    // Avant la fin, la carte dit l'équipe au présent, puis l'échéance.
    expect(cardLines(t, { ...TEAM, endsAt: "2027-03-31T00:00:00" }))
      .toEqual(["Analytical Engines, up to 5 people. You are a member.", "Ends on 31 March 2027.", keeps])
    expect(cardLines(t, FREE)).toEqual(["Everything you do on your own is free."])
  })

  it("shows a plan lost offline as Free, without the team in the present tense", () => {
    const lapsed = { ...TEAM, state: "LAPSED" as const, endsAt: "2027-06-30T00:00:00" }
    const keeps = "Everything you made stays here, readable and exportable, and what you do on your own stays free."
    // Le titre dit ce que la personne a maintenant ; la ligne suivante nomme l'offre d'équipe et le remède.
    expect(planName(t, lapsed)).toBe("Free")
    expect(organizationLine(t, lapsed)).toBeNull()
    expect(cardLines(t, lapsed)).toEqual([
      "TaskForce has been offline too long to keep your team plan. Connect to the internet to get it back.", keeps])
  })

  it("says the person is no longer in a team plan when the service stopped giving one, without a reason", () => {
    const left = { ...TEAM, state: "LEFT" as const, endsAt: "2027-06-30T00:00:00" }
    expect(planName(t, left)).toBe("Free")
    expect(organizationLine(t, left)).toBeNull()
    // Avant la fin prévue, c'est une surprise : la personne sait à qui demander.
    expect(noticeText(t, left))
      .toBe("You're no longer in a team plan on this computer. If you didn't expect this, ask your team's owner.")
    expect(validityLine(t, { ...left, role: "ADMIN" })).toMatch(/ask your team's owner\.$/)
    // Le propriétaire n'a personne à qui demander.
    expect(noticeText(t, { ...left, role: "OWNER" })).toBe("You're no longer in a team plan on this computer.")
  })

  it("says what stays when the plan ends or may end, and only then", () => {
    const keeps = "Everything you made stays here, readable and exportable, and what you do on your own stays free."
    for (const state of ["ENDING", "GRACE", "LAPSED", "EXPIRED", "LEFT", "CLOCK"] as const) {
      expect(keepsLine(t, { ...TEAM, state, endsAt: "2027-03-31T00:00:00" })).toBe(keeps)
    }
    // L'horloge aussi, comme tout avertissement : le travail est là.
    expect(keepsLine(t, { ...TEAM, state: "CLOCK" })).toBe(keeps)
    expect(keepsLine(t, { ...TEAM, endsAt: "2027-03-31T00:00:00" })).toBe(keeps)
    expect(keepsLine(t, TEAM)).toBeNull()
    expect(keepsLine(t, FREE)).toBeNull()
    expect(keepsLine(t, null)).toBeNull()
    // Pas de « never blocked » : une règle d'équipe qui exige une autre personne bloquera l'action après la fin.
    expect(keeps).not.toMatch(/never|block/i)
  })

  it("tells the planned end and the end as information, and what needs doing as a warning", () => {
    for (const state of ["ENDING", "EXPIRED", "LEFT"] as const) expect(noticeTone({ ...TEAM, state })).toBe("info")
    for (const state of ["GRACE", "LAPSED", "CLOCK"] as const) expect(noticeTone({ ...TEAM, state })).toBe("warning")
  })

  it("remembers a closed notice by its state and date, apart for the last three days before a deadline", () => {
    const ending = { ...TEAM, state: "ENDING" as const, endsAt: "2027-03-31T00:00:00" }
    const early = noticeKey(ending, new Date("2027-03-20T10:00:00Z"))
    expect(early).toBe("ENDING:2027-03-31T00:00:00:early")
    expect(noticeKey(ending, new Date("2027-03-27T23:00:00Z"))).toBe(early)
    expect(noticeKey(ending, new Date("2027-03-28T00:00:00Z"))).toBe("ENDING:2027-03-31T00:00:00:last")
    // Une autre date de fin, une autre fermeture.
    expect(noticeKey({ ...ending, endsAt: "2027-06-30T00:00:00" }, new Date("2027-03-20T10:00:00Z"))).not.toBe(early)
    const grace = { ...TEAM, state: "GRACE" as const, graceUntil: "2027-04-14T10:00:00" }
    expect(noticeKey(grace, new Date("2027-04-12T10:00:00Z"))).toBe("GRACE:2027-04-14T10:00:00:last")
    expect(noticeKey({ ...TEAM, state: "EXPIRED", endsAt: "2027-03-31T00:00:00" }, new Date())).toBe("EXPIRED:2027-03-31T00:00:00")
    expect(noticeKey({ ...TEAM, state: "LEFT" }, new Date())).toBe("LEFT:Analytical Engines:null")
    // L'offre perdue hors ligne et l'horloge : fermées jusqu'au prochain lancement seulement.
    expect(noticeKey({ ...TEAM, state: "LAPSED" }, new Date())).toBeNull()
    expect(noticeKey({ ...TEAM, state: "CLOCK" }, new Date())).toBeNull()
    expect(noticeKey(TEAM, new Date())).toBeNull()
  })

  it("says nothing of a date it doesn't have", () => {
    expect(licenseDay(null)).toBe("")
    expect(licenseDay("not a date")).toBe("")
  })
})
