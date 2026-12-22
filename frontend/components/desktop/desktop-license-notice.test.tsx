import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

vi.mock("@/lib/api/license-service", () => ({ getLicenseStatus: vi.fn() }))

/** Build desktop : le drapeau est figé au chargement, le composant et son store sont rechargés avec lui. */
async function load() {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
  vi.resetModules()
  const service = await import("@/lib/api/license-service")
  const { DesktopLicenseNotice } = await import("./desktop-license-notice")
  const { DesktopPlanCard } = await import("./desktop-plan-card")
  return { DesktopLicenseNotice, DesktopPlanCard, getLicenseStatus: vi.mocked(service.getLicenseStatus) }
}

const BASE = { plan: "TEAM" as const, organization: "Analytical Engines", role: "OWNER" as const, seats: 5,
  expiresAt: "2027-01-06T10:00:00", endsAt: null, graceUntil: null }

describe("the license of the desktop app on screen", () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.unstubAllEnvs())

  it("warns at the top of the window while the team plan waits for the network, until dismissed", async () => {
    const { DesktopLicenseNotice, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ ...BASE, state: "GRACE", graceUntil: "2027-04-14T10:00:00" })
    const user = userEvent.setup()

    render(<DesktopLicenseNotice />)

    expect(await screen.findByRole("status")).toHaveTextContent("TaskForce couldn't check your team plan while offline.")
    await user.click(screen.getByRole("button", { name: "Dismiss" }))
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("says at the top of the window what stays when the plan ends, and leads to the plan", async () => {
    const { DesktopLicenseNotice, getLicenseStatus } = await load()
    const { useSettingsStore } = await import("@/lib/store/settings-store")
    getLicenseStatus.mockResolvedValue({ ...BASE, state: "ENDING", endsAt: "2027-03-31T00:00:00" })
    const user = userEvent.setup()

    render(<DesktopLicenseNotice />)

    expect(await screen.findByText("Your team plan ends on 31 March 2027.")).toBeInTheDocument()
    expect(screen.getByText(/Everything you made stays here, readable and exportable/)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "See your plan" }))
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: "account" })
  })

  it("says nothing at the top of the window while the plan is fine, or free", async () => {
    const { DesktopLicenseNotice, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ ...BASE, state: "ACTIVE" })

    render(<DesktopLicenseNotice />)

    await vi.waitFor(() => expect(getLicenseStatus).toHaveBeenCalled())
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("shows the plan in the settings: the team, its seats and the role", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ ...BASE, state: "ACTIVE" })

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Team")).toBeInTheDocument()
    expect(screen.getByText("Analytical Engines, up to 5 people. You are the owner.")).toBeInTheDocument()
    // Le nom de l'offre en poids normal : le titre de la carte est au-dessus.
    expect(screen.getByText("Team")).not.toHaveClass("font-medium")
    expect(screen.getByText("Renewed online every day TaskForce is open.")).toBeInTheDocument()
  })

  it("says under the end of the plan what stays", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ ...BASE, plan: "GRANTED", state: "ACTIVE", endsAt: "2027-03-31T00:00:00" })

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Ends on 31 March 2027.")).toBeInTheDocument()
    expect(screen.getByText(/Everything you made stays here, readable and exportable/)).toBeInTheDocument()
  })

  it("shows a free plan for a person on her own", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ state: "FREE", plan: null, organization: null, role: null, seats: null,
      expiresAt: null, endsAt: null, graceUntil: null })

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Free")).toBeInTheDocument()
    expect(screen.getByText("Everything you do on your own is free.")).toBeInTheDocument()
  })
})
