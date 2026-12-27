import { readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import PrivacyPolicyPage from "@/app/privacy-policy/page"
import { AccountPrivacy } from "./account-privacy"

const said = () => document.body.textContent ?? ""

/** La politique du service en ligne dit ce que fait le service, et rien d'un service qui ne tourne plus. */
describe("AccountPrivacy", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("is the policy of the service TaskForce runs: the account, not the work", () => {
    render(<PrivacyPolicyPage />)

    expect(screen.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeInTheDocument()
    expect(said()).toContain("they stay on your computer, in TaskForce Desktop")
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent?.slice(0, 2)))
      .toEqual(["1.", "2.", "3.", "4.", "5.", "6.", "7.", "8.", "9.", "10"])
  })

  it("names the companies the service runs on, and none of the former web app's", () => {
    render(<AccountPrivacy />)

    for (const company of ["Oracle", "Cloudflare", "Brevo", "Stripe", "GitHub", "Google"]) expect(said()).toContain(company)
    expect(said()).not.toMatch(/Metz|OVH|Groq|MinIO|PostHog/)
  })

  it("says where Stripe processes the data, then where it may transfer it, in a sentence each", () => {
    render(<AccountPrivacy />)
    const stripe = screen.getByText("Stripe").closest("dd, li, p, div")
    expect(stripe).toHaveTextContent(/Stripe processes the data through its companies for Europe, which are in Ireland\./)
    expect(stripe).toHaveTextContent(/It may transfer the data to other countries, the United States and India among them,/)
    // Pas de liste qui se lise « hors de l'UE, des États-Unis et de l'Inde ».
    expect(stripe).not.toHaveTextContent(/outside the European Union, the United States/)
    expect(stripe).toHaveTextContent(/EU-US Data Privacy Framework and the European Commission's standard contractual clauses/)
  })

  it("says what Cloudflare sees: the tunnel ends the encrypted connection there", () => {
    render(<AccountPrivacy />)

    expect(screen.getByText(/including what you type to sign in/)).toHaveTextContent(/your IP address.*decrypts the request/)
  })

  it("gives every duration of the service's guide", () => {
    const guide = readFileSync(path.resolve(__dirname, "../../../ops/cloud/README.md"), "utf8")
    const table = guide.split("## What it keeps about people, and for how long")[1].split("\n## ")[0]
    const durations = [...new Set(table.match(/\b\d+ (?:days|minutes|MB|latest)\b/g))]
    expect(durations.length).toBeGreaterThan(5)
    render(<AccountPrivacy />)

    for (const duration of durations) expect(said()).toContain(duration)
  })

  it("says what it keeps of a team, until when, and that the license stays on the computer", () => {
    render(<AccountPrivacy />)

    expect(screen.getAllByText("Your team")).toHaveLength(2)
    expect(said()).toContain("kept until 90 days after its plan ends")
    // Comme le guide du service : l'héritier, un admin d'abord, et l'équipe sans personne d'autre qui part avec le compte.
    expect(said()).toContain("a team you own goes to its oldest member, an admin first")
    expect(said()).toContain("a team with nobody else in it is erased with your account")
    expect(said()).toContain("signed again each time it asks, and not kept on our server")
  })

  it("says what a team that pays keeps here, what stays with Stripe, and what erasing its owner does", () => {
    render(<AccountPrivacy />)

    expect(said()).toContain("its Stripe customer and subscription identifiers, the subscription's status and its next renewal")
    expect(said()).toContain("your card stays with Stripe, and so do your billing address and your VAT number when Stripe asks for them, and we never see them")
    expect(screen.getByText("Stripe").closest("dd, li, p, div")).toHaveTextContent(/the owner's email address.*the team's name and its number of seats/)
    expect(said()).toContain("its Stripe identifiers are erased with your account, and your customer record is deleted at Stripe")
    expect(said()).toContain("Stripe removes your card details and stops the subscription at once")
    // La dernière page se ferme pour toute personne effacée, pas seulement pour la propriétaire d'une équipe qui paie.
    expect(said()).toContain("Whether or not you own a team, the last payment page you opened is closed at Stripe so that it can no longer be paid")
    expect(said()).toContain("if it was paid, the customer record it created is deleted too")
    expect(said()).toContain("Until Stripe has done all this, we keep only the Stripe identifiers it needs, and try again every hour")
    expect(said()).toContain("kept for 30 days: their identifier, their type and the date, not their content")
  })

  it("leads to the account page, to the project and to the authority", () => {
    render(<AccountPrivacy />)

    expect(screen.getByRole("link", { name: "your account page" })).toHaveAttribute("href", "/account")
    for (const contact of screen.getAllByRole("link", { name: "contact@taskforce-project.fr" })) {
      expect(contact).toHaveAttribute("href", "mailto:contact@taskforce-project.fr")
    }
    expect(screen.getByRole("link", { name: "cnil.fr" })).toHaveAttribute("href", "https://www.cnil.fr")
    expect(said()).not.toMatch(/[{}]/)
  })

  it("promises no analytics, unless the build has some: then with consent only", () => {
    const { unmount } = render(<AccountPrivacy />)
    expect(said()).toContain("These pages carry no analytics")
    unmount()

    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test")
    render(<AccountPrivacy />)
    expect(said()).not.toContain("These pages carry no analytics")
    expect(said()).toContain("off by default, set only after you opt in")
    expect(screen.getByText("PostHog (EU Cloud)")).toBeInTheDocument()
  })
})
