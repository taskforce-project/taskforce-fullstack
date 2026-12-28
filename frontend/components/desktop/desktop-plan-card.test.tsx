import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import type { LicenseStatus } from "@/lib/api/license-service"

vi.mock("@/lib/api/license-service", () => ({ getLicenseStatus: vi.fn() }))

const FREE: LicenseStatus = { state: "FREE", plan: null, organization: null, role: null, seats: null, expiresAt: null,
  endsAt: null, graceUntil: null, renewsAt: null, paymentFailed: false }
const PAID: LicenseStatus = { state: "ACTIVE", plan: "TEAM", organization: "Analytical Engines", role: "OWNER", seats: 5,
  expiresAt: "2027-01-06T10:00:00", endsAt: null, graceUntil: null, renewsAt: "2027-01-31T00:00:00", paymentFailed: false }
const TRIAL: LicenseStatus = { ...PAID, plan: "TRIAL", endsAt: "2027-01-20T00:00:00", renewsAt: null }

function installBridge(accounts = true) {
  const billing = {
    checkout: vi.fn().mockResolvedValue({ ok: true }),
    portal: vi.fn().mockResolvedValue({ ok: true }),
    refreshLicense: vi.fn().mockResolvedValue(undefined),
  }
  ;(window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = { billing, accounts }
  return billing
}

/**
 * La carte, sa licence lue du backend local (simulé) et le compte du moment, connecté ou non ; l'équipe en vente, comme
 * dans le kit d'essai du paiement, sauf si le cas dit le contraire.
 */
async function load(status: LicenseStatus, signedIn = true, onSale = true, accounts = true) {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
  if (onSale) vi.stubEnv("NEXT_PUBLIC_TEAM_ON_SALE", "true")
  if (accounts) vi.stubEnv("NEXT_PUBLIC_ACCOUNTS", "true")
  vi.resetModules()
  const service = await import("@/lib/api/license-service")
  vi.mocked(service.getLicenseStatus).mockResolvedValue(status)
  const { DesktopPlanCard } = await import("./desktop-plan-card")
  const { useDesktopAccountStore } = await import("@/lib/store/desktop-account-store")
  useDesktopAccountStore.setState({ account: { signedIn, email: signedIn ? "ada@example.com" : "" } })
  const { useLicenseStore } = await import("@/lib/store/license-store")
  return { DesktopPlanCard, useLicenseStore, getLicenseStatus: vi.mocked(service.getLicenseStatus) }
}

describe("DesktopPlanCard: paying for the team, and managing what it pays", () => {
  beforeEach(() => vi.clearAllMocks())

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
  })

  it("offers no payment while Team is not on sale: it says what Team will bring and where to write, with or without an account", async () => {
    for (const signedIn of [true, false]) {
      installBridge()
      const { DesktopPlanCard } = await load(FREE, signedIn, false)

      const { unmount } = render(<DesktopPlanCard />)

      expect(await screen.findByText(/^Team will let several people work in the same projects/)).toBeInTheDocument()
      const address = screen.getByRole("link", { name: "contact@taskforce-project.fr" })
      expect(address).toHaveAttribute("href", "mailto:contact@taskforce-project.fr?subject=TaskForce%20Team")
      expect(address.parentElement).toHaveTextContent("Team isn't on sale yet. Interested? Write to contact@taskforce-project.fr.")
      expect(screen.queryByRole("button", { name: "Upgrade to Team" })).not.toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "Continue to payment" })).not.toBeInTheDocument()
      unmount()
    }
  })

  it("says where to write to the owner of a trial too, and still lets the owner of a paid team manage it", async () => {
    installBridge()
    const trial = await load(TRIAL, true, false)
    const { unmount } = render(<trial.DesktopPlanCard />)
    expect(await screen.findByRole("link", { name: "contact@taskforce-project.fr" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Upgrade to Team" })).not.toBeInTheDocument()
    unmount()

    installBridge()
    const paid = await load(PAID, true, false)
    render(<paid.DesktopPlanCard />)
    expect(await screen.findByRole("button", { name: "Manage subscription" })).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "contact@taskforce-project.fr" })).not.toBeInTheDocument()
  })

  it("tells the owner of a running trial only where to write: she already has what Team brings", async () => {
    for (const state of ["ACTIVE", "ENDING", "GRACE"] as const) {
      installBridge()
      const { DesktopPlanCard } = await load({ ...TRIAL, state }, true, false)
      const { unmount } = render(<DesktopPlanCard />)
      const address = await screen.findByRole("link", { name: "contact@taskforce-project.fr" })
      // Seule, la ligne nomme ce qui n'est pas en vente : l'équipe, pas l'essai.
      expect(address.parentElement).toHaveTextContent(/^Team isn't on sale yet\. Interested\? Write to contact@taskforce-project\.fr\./)
      expect(screen.queryByText(/^Team will let several people/)).not.toBeInTheDocument()
      unmount()
    }

    // Fini, l'essai ne donne plus l'équipe : la carte redit ce qu'elle apportera.
    installBridge()
    const ended = await load({ ...TRIAL, state: "EXPIRED" }, true, false)
    render(<ended.DesktopPlanCard />)
    expect(await screen.findByText(/^Team will let several people work in the same projects/)).toBeInTheDocument()
  })

  it("copies the address for whoever writes from a webmail, says so, and says when it could not", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    installBridge()
    const { DesktopPlanCard } = await load(FREE, false, false)
    const { COPIED_MS } = await import("./desktop-plan-card")
    const { unmount } = render(<DesktopPlanCard />)

    const copy = await screen.findByRole("button", { name: "Copy address" })
    expect(copy).toHaveAttribute("title", "Copy address")
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(copy)
    })
    expect(writeText).toHaveBeenCalledWith("contact@taskforce-project.fr")
    // Dit dans une zone annoncée, puis retiré.
    expect(screen.getByText("Copied")).toHaveAttribute("role", "status")
    await act(() => vi.advanceTimersByTimeAsync(COPIED_MS))
    expect(screen.queryByText("Copied")).not.toBeInTheDocument()
    vi.useRealTimers()
    unmount()

    // La copie refusée : rien ne dit « Copied » ; la carte sélectionne l'adresse entière, et la zone, sur sa propre
    // ligne, dit de la copier à la main.
    writeText.mockRejectedValue(new Error("Write permission denied."))
    installBridge()
    const again = await load(FREE, false, false)
    render(<again.DesktopPlanCard />)
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Copy address" }))
    })
    const note = screen.getByText("Couldn't copy it. The address is selected: copy it by hand.")
    expect(note).toHaveAttribute("role", "status")
    expect(note).toHaveClass("block")
    expect(screen.queryByText("Copied")).not.toBeInTheDocument()
    expect(screen.getByRole("link", { name: "contact@taskforce-project.fr" })).toBeInTheDocument()
    expect(window.getSelection()?.toString()).toBe("contact@taskforce-project.fr")
    Reflect.deleteProperty(navigator, "clipboard")
  })

  it("offers the team plan to a signed-in person without a team", async () => {
    installBridge()
    const { DesktopPlanCard } = await load(FREE)

    render(<DesktopPlanCard />)

    expect(await screen.findByRole("button", { name: "Upgrade to Team" })).toBeInTheDocument()
  })

  it("offers nothing to pay without an account: the session pays", async () => {
    installBridge()
    const { DesktopPlanCard } = await load(FREE, false)

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Free")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Upgrade to Team" })).not.toBeInTheDocument()
  })

  it("acts as without an account while online accounts are off: nothing to check online, pay or manage", async () => {
    const billing = installBridge(false)
    const { DesktopPlanCard } = await load(PAID, true, true, false)

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Renews on 31 January 2027.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Check for changes" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Manage subscription" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Upgrade to Team" })).not.toBeInTheDocument()
    expect(billing.portal).not.toHaveBeenCalled()
    expect(billing.refreshLicense).not.toHaveBeenCalled()
  })

  it("announces no team plan while online accounts are off", async () => {
    installBridge(false)
    const { DesktopPlanCard } = await load(FREE, false, false, false)

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Free")).toBeInTheDocument()
    expect(screen.queryByText(/Team/)).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "contact@taskforce-project.fr" })).not.toBeInTheDocument()
    // Free, with no other offer to compare it with.
    expect(screen.getByText("TaskForce is free.")).toBeInTheDocument()
    expect(screen.queryByText(/on your own/)).not.toBeInTheDocument()
  })

  it("lets the owner of a paid team open the customer portal, says the renewal, and says why the portal did not open", async () => {
    const billing = installBridge()
    const { DesktopPlanCard } = await load(PAID)
    const user = userEvent.setup()

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Renews on 31 January 2027.")).toBeInTheDocument()
    // Où résilier, et que Stripe s'ouvre dans le navigateur, se lit avant d'y aller, et avec le bouton.
    expect(screen.getByRole("button", { name: "Manage subscription" })).toHaveAccessibleDescription(
      "Change the card or the billing period, get invoices, or cancel. Opens Stripe in your browser.")
    await user.click(screen.getByRole("button", { name: "Manage subscription" }))
    expect(billing.portal).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()

    billing.portal.mockResolvedValue({ ok: false, error: "TaskForce couldn't reach your account. Check your connection and try again." })
    await user.click(screen.getByRole("button", { name: "Manage subscription" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("TaskForce couldn't reach your account.")
  })

  it("keeps the open dialog when the payment arrives, then hands the focus to the new plan", async () => {
    installBridge()
    const { DesktopPlanCard, useLicenseStore, getLicenseStatus } = await load(TRIAL)
    const user = userEvent.setup()
    render(<DesktopPlanCard />)
    await user.click(await screen.findByRole("button", { name: "Upgrade to Team" }))
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    expect(await screen.findByRole("heading", { name: "Finish paying in your browser" })).toBeInTheDocument()

    // La relecture de l'attente trouve l'équipe payée : la carte propose de gérer l'abonnement, le dialogue le dit.
    getLicenseStatus.mockResolvedValue(PAID)
    await useLicenseStore.getState().checkPayment()

    expect(await screen.findByRole("heading", { name: "Your team plan is active" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Close" }))
    expect(screen.queryByRole("button", { name: "Upgrade to Team" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Manage subscription" })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText("Team").parentElement).toHaveFocus())
    expect(useLicenseStore.getState().payment).toBe("idle")
  })

  it("reads the plan online on its own while on screen after the portal opened, and stops once it leaves", async () => {
    const billing = installBridge()
    const { DesktopPlanCard, useLicenseStore } = await load(PAID)
    const { PAYMENT_POLL_MS } = await import("@/lib/store/license-store")
    const { unmount } = render(<DesktopPlanCard />)
    expect(await screen.findByText("Renews on 31 January 2027.")).toBeInTheDocument()

    vi.useFakeTimers()
    await act(() => useLicenseStore.getState().openPortal())
    await act(() => vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS))
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS))
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)

    unmount()
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS * 4)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)
  })

  it("checks the plan online on demand, and says it is up to date, or why it could not be checked", async () => {
    const billing = installBridge()
    billing.refreshLicense.mockResolvedValue("renewed")
    const { DesktopPlanCard, getLicenseStatus } = await load({ ...PAID, role: "MEMBER" })
    const user = userEvent.setup()
    render(<DesktopPlanCard />)
    const button = await screen.findByRole("button", { name: "Check for changes" })
    const line = screen.getByRole("status")
    expect(line).toBeEmptyDOMElement()

    await user.click(button)
    expect(line).toHaveTextContent("Checking…")
    expect(button).toHaveAttribute("aria-disabled", "true")
    // Une seconde demande pendant la première ne relit pas deux fois.
    await user.click(button)
    expect(await screen.findByText("Your plan is up to date.")).toBe(line)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    expect(getLicenseStatus).toHaveBeenCalledTimes(2)
    expect(button).not.toHaveAttribute("aria-disabled")
    expect(button).toHaveFocus()

    billing.refreshLicense.mockResolvedValue("offline")
    await user.click(button)
    expect(await screen.findByText("TaskForce couldn't reach the service. Try again in a moment.")).toBe(line)
    // Trop de demandes (deux postes derrière la même adresse) : attendre une minute.
    billing.refreshLicense.mockResolvedValue("limited")
    await user.click(button)
    expect(await screen.findByText("TaskForce checked too often. Try again in a minute.")).toBe(line)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("says when the session has ended online, reads the account again, and offers to sign in again", async () => {
    const billing = installBridge()
    billing.refreshLicense.mockResolvedValue("ended")
    const signIn = vi.fn().mockResolvedValue({ ok: true })
    // La coque a détaché le compte : relu, il n'est plus connecté.
    const account = vi.fn().mockResolvedValue({ signedIn: false, email: "" })
    Object.assign((window as Window & { taskforceDesktop?: object }).taskforceDesktop!, { signIn, account })
    const { DesktopPlanCard, getLicenseStatus } = await load(TRIAL)
    const { useDesktopAccountStore } = await import("@/lib/store/desktop-account-store")
    const user = userEvent.setup()
    render(<DesktopPlanCard />)

    expect(await screen.findByRole("button", { name: "Upgrade to Team" })).toBeInTheDocument()
    getLicenseStatus.mockResolvedValue(FREE)
    await user.click(screen.getByRole("button", { name: "Check for changes" }))
    expect(await screen.findByText("Your session on this computer has ended.")).toBe(screen.getByRole("status"))
    // Le lien qui avait le focus est parti avec le compte : « Sign in again » le prend.
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign in again" })).toHaveFocus())
    expect(screen.queryByText("TaskForce couldn't reach the service. Try again in a moment.")).not.toBeInTheDocument()
    // La carte du compte, au-dessus, ne dit plus la personne connectée ; rien à payer ni à relire sans compte.
    expect(account).toHaveBeenCalled()
    expect(useDesktopAccountStore.getState().account?.signedIn).toBe(false)
    expect(screen.queryByRole("button", { name: "Upgrade to Team" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Check for changes" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Sign in again" }))
    expect(signIn).toHaveBeenCalledWith(false)
  })

  it("offers no check without an account: nothing to read online", async () => {
    installBridge()
    const { DesktopPlanCard } = await load(FREE, false)

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Free")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Check for changes" })).not.toBeInTheDocument()
  })

  it("tells an admin or a member that the owner manages the plan, without a button", async () => {
    installBridge()
    const { DesktopPlanCard } = await load({ ...PAID, role: "MEMBER" })

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Your team's owner manages its plan.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Manage subscription" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Upgrade to Team" })).not.toBeInTheDocument()
  })
})
