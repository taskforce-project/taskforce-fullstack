import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import type { LicenseStatus } from "@/lib/api/license-service"

vi.mock("@/lib/api/license-service", () => ({ getLicenseStatus: vi.fn() }))

const FREE: LicenseStatus = { state: "FREE", plan: null, organization: null, role: null, seats: null, expiresAt: null,
  endsAt: null, graceUntil: null, renewsAt: null, paymentFailed: false }
const TRIAL: LicenseStatus = { state: "ACTIVE", plan: "TRIAL", organization: "Analytical Engines", role: "OWNER", seats: 5,
  expiresAt: "2027-01-06T10:00:00", endsAt: "2027-01-20T00:00:00", graceUntil: null, renewsAt: null, paymentFailed: false }

/** La coque réduite au paiement, comme `desktop/src/preload.ts` : Stripe n'est pas appelé. */
function installBridge(prices: unknown = { currency: "eur", monthly: 1200, yearly: 12000, vat: "ADDED" }) {
  const billing = {
    checkout: vi.fn().mockResolvedValue({ ok: true }),
    portal: vi.fn().mockResolvedValue({ ok: true }),
    refreshLicense: vi.fn().mockResolvedValue(undefined),
    prices: vi.fn().mockResolvedValue(prices),
  }
  ;(window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = { billing }
  return billing
}

/** Build desktop : le drapeau est figé au chargement, le dialogue et son store sont rechargés avec lui. */
async function load() {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
  vi.resetModules()
  const { DesktopUpgradeDialog } = await import("./desktop-upgrade-dialog")
  const { useLicenseStore } = await import("@/lib/store/license-store")
  const service = await import("@/lib/api/license-service")
  return { DesktopUpgradeDialog, useLicenseStore, getLicenseStatus: vi.mocked(service.getLicenseStatus) }
}

describe("DesktopUpgradeDialog: paying for the team with Stripe, in the browser", () => {
  beforeEach(() => vi.clearAllMocks())

  afterEach(() => {
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
  })

  it("asks a new team's name, its period and seats, with Stripe's prices and the total before tax", async () => {
    const billing = installBridge()
    const { DesktopUpgradeDialog } = await load()
    const user = userEvent.setup()
    render(<DesktopUpgradeDialog status={FREE} offered returnFocus={vi.fn()} />)

    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))

    expect(screen.getByRole("dialog", { name: "Upgrade to Team" })).toBeInTheDocument()
    expect(screen.getByRole("radiogroup", { name: "Billing period" })).toBeInTheDocument()
    expect(screen.getByRole("radio", { name: /Monthly/ })).toBeChecked()
    expect(await screen.findByText("€12 per person per month")).toBeInTheDocument()
    expect(screen.getByText("€120 per person per year, 2 months free")).toBeInTheDocument()
    expect(screen.getByRole("spinbutton", { name: "Seats (people)" })).toHaveValue(2)
    expect(screen.getByText("€24 per month, excl. VAT")).toBeInTheDocument()
    // La TVA est connue : la phrase de secours n'a pas à le dire.
    expect(screen.queryByText(/Stripe shows the exact amount/)).not.toBeInTheDocument()
    expect(billing.prices).toHaveBeenCalledTimes(1)

    // Sans nom, rien ne part : le champ le dit.
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    expect(billing.checkout).not.toHaveBeenCalled()
    const name = screen.getByRole("textbox", { name: "Team name" })
    expect(name).toHaveAttribute("aria-invalid", "true")
    expect(name).toHaveAccessibleDescription("Give your team a name.")
    expect(name).toHaveFocus()

    await user.type(name, "  Engines ")
    await user.click(screen.getByRole("radio", { name: /Yearly/ }))
    const seats = screen.getByRole("spinbutton", { name: "Seats (people)" })
    await user.clear(seats)
    await user.type(seats, "3")
    expect(screen.getByText("€360 per year, excl. VAT")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))

    expect(billing.checkout).toHaveBeenCalledWith({ interval: "YEAR", seats: 3, team: "Engines" })
    expect(await screen.findByRole("heading", { name: "Finish paying in your browser" })).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for the payment…")
    // Dans l'app desktop, la fenêtre est l'app : c'est le dialogue qui se ferme, pas elle.
    const waiting = screen.getByRole("dialog", { name: "Finish paying in your browser" })
    expect(waiting).toHaveAccessibleDescription(/You can close this and keep working, or start again if you changed your mind\.$/)
    expect(waiting).not.toHaveAccessibleDescription(/window/)
  })

  it("says Stripe shows the amount when the service has no prices, or does not know how VAT applies", async () => {
    installBridge(null)
    const { DesktopUpgradeDialog, useLicenseStore } = await load()
    const user = userEvent.setup()
    const { unmount } = render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))

    expect(await screen.findByText("Stripe shows the exact amount, with VAT if it applies, before you pay."))
      .toBeInTheDocument()
    expect(screen.queryByText(/per person per/)).not.toBeInTheDocument()
    expect(screen.queryByText(/per month/)).not.toBeInTheDocument()
    // Ni ligne vide à la place du total : les sièges ne renvoient qu'à leur aide.
    const seats = screen.getByRole("spinbutton", { name: "Seats (people)" })
    expect(seats.getAttribute("aria-describedby")?.split(" ")).toHaveLength(1)
    expect(document.querySelector('[aria-live="polite"]:not([role])')).toBeNull()
    // Le paiement reste possible : la page de Stripe montre le montant avant que rien ne parte.
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeEnabled()
    unmount()

    installBridge({ currency: "eur", monthly: 1200, yearly: 12000, vat: null })
    useLicenseStore.setState({ prices: null, pricesRead: false })
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    expect(await screen.findByText("€60 per month")).toBeInTheDocument()
    expect(screen.getByText("Stripe shows the exact amount, with VAT if it applies, before you pay.")).toBeInTheDocument()
  })

  it("starts from the seats of the owner's team, without a name, and refuses seats the service would refuse", async () => {
    const billing = installBridge()
    const { DesktopUpgradeDialog } = await load()
    const user = userEvent.setup()
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))

    expect(screen.queryByRole("textbox", { name: "Team name" })).not.toBeInTheDocument()
    const seats = screen.getByRole("spinbutton", { name: "Seats (people)" })
    expect(seats).toHaveValue(5)
    await user.clear(seats)
    await user.type(seats, "1")
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))

    expect(billing.checkout).not.toHaveBeenCalled()
    expect(seats).toHaveAttribute("aria-invalid", "true")
    expect(seats).toHaveFocus()
    expect(screen.getByText("Choose from 2 to 9999 seats.")).toBeInTheDocument()

    await user.clear(seats)
    await user.type(seats, "6")
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    expect(billing.checkout).toHaveBeenCalledWith({ interval: "MONTH", seats: 6 })
  })

  it("tells the owner of a trial that nothing is taken before it ends, and a new team that it pays now", async () => {
    installBridge()
    const { DesktopUpgradeDialog } = await load()
    const user = userEvent.setup()
    const { unmount } = render(<DesktopUpgradeDialog status={{ ...TRIAL, endsAt: "2099-01-20T00:00:00" }} offered
      returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))

    expect(screen.getByText("Your first payment is on 20 January 2099, when your current plan ends.")).toBeInTheDocument()
    unmount()

    render(<DesktopUpgradeDialog status={FREE} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    expect(screen.queryByText(/Your first payment is on/)).not.toBeInTheDocument()
  })

  it("offers to pay in an outlined button, named for a granted team", async () => {
    installBridge()
    const { DesktopUpgradeDialog } = await load()
    const user = userEvent.setup()
    const { unmount } = render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    // Ni plein ni bleu : rien d'autre n'est plein dans les réglages, et la plupart n'ont rien à payer.
    expect(screen.getByRole("button", { name: "Upgrade to Team" })).toHaveAttribute("data-variant", "outline")
    unmount()

    render(<DesktopUpgradeDialog status={{ ...TRIAL, plan: "GRANTED" }} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Pay for Team" }))
    expect(screen.getByRole("dialog", { name: "Pay for Team" })).toBeInTheDocument()
  })

  it("scrolls rather than leave the screen when the window is low", async () => {
    installBridge()
    const { DesktopUpgradeDialog } = await load()
    const user = userEvent.setup()
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)

    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))

    // La hauteur ne se mesure pas ici : les captures à 960 × 600 la vérifient. Le dialogue tient dans la fenêtre.
    expect(screen.getByRole("dialog", { name: "Upgrade to Team" })).toHaveClass("max-h-[calc(100svh-2rem)]", "overflow-y-auto")
  })

  it("says why the payment page did not open, and stays on the choice", async () => {
    const billing = installBridge()
    billing.checkout.mockResolvedValue({ ok: false, error: "Payments are not available on this service." })
    const { DesktopUpgradeDialog } = await load()
    const user = userEvent.setup()
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))

    await user.click(screen.getByRole("button", { name: "Continue to payment" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("Payments are not available on this service.")
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeInTheDocument()
    expect(screen.getByRole("spinbutton", { name: "Seats (people)" })).not.toHaveAttribute("aria-invalid")
  })

  it("marks the seats the service refused, says why on the field, and puts the focus there", async () => {
    const billing = installBridge()
    billing.checkout.mockResolvedValueOnce({ ok: false, error: "The team has 7 people: choose 7 seats or more.",
      refusal: "TOO_FEW_SEATS" })
    const { DesktopUpgradeDialog } = await load()
    const user = userEvent.setup()
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))

    await user.click(screen.getByRole("button", { name: "Continue to payment" }))

    const seats = screen.getByRole("spinbutton", { name: "Seats (people)" })
    await waitFor(() => expect(seats).toHaveFocus())
    expect(seats).toHaveAttribute("aria-invalid", "true")
    expect(seats).toHaveAccessibleDescription(/^The team has 7 people: choose 7 seats or more\./)
    // La phrase est au champ, qui a le focus : pas une seconde fois en alerte.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()

    // Une nouvelle demande efface le refus.
    await user.clear(seats)
    await user.type(seats, "7")
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    expect(billing.checkout).toHaveBeenLastCalledWith({ interval: "MONTH", seats: 7 })
    expect(await screen.findByRole("heading", { name: "Finish paying in your browser" })).toBeInTheDocument()
  })

  it("says when the paid plan has arrived, without an empty line, and starts again from the choice once closed", async () => {
    installBridge()
    const { DesktopUpgradeDialog, useLicenseStore } = await load()
    const user = userEvent.setup()
    const returnFocus = vi.fn()
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={returnFocus} />)
    const trigger = screen.getByRole("button", { name: "Upgrade to Team" })
    await user.click(trigger)
    act(() => useLicenseStore.setState({ payment: "received" }))

    expect(screen.getByRole("heading", { name: "Your team plan is active" })).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Your team plan is active" }).closest("[aria-live]")).toHaveAttribute("aria-live", "polite")
    // Rien ne reste à attendre : la ligne d'attente, vide, laisserait un blanc sous le texte.
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Close" }))

    expect(useLicenseStore.getState().payment).toBe("idle")
    // Le dialogue s'ouvre par son bouton : le focus y revient.
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(returnFocus).not.toHaveBeenCalled()
  })

  it("says who gets the plan once paid, and promises no one added to the team", async () => {
    const billing = installBridge()
    const { DesktopUpgradeDialog, useLicenseStore } = await load()
    const user = userEvent.setup()
    // Une équipe en essai, avec d'autres personnes : elles l'ont à leur prochain renouvellement.
    const { unmount } = render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    expect(billing.checkout).toHaveBeenCalled()
    act(() => useLicenseStore.setState({ payment: "received" }))
    const paid = screen.getByRole("dialog", { name: "Your team plan is active" })
    expect(paid).toHaveAccessibleDescription(
      "The people already in your team get it the next time their TaskForce renews its plan online, once a day.")
    unmount()

    // Une équipe que le paiement crée : personne d'autre, et pas d'ajout promis.
    act(() => useLicenseStore.setState({ payment: "idle" }))
    render(<DesktopUpgradeDialog status={FREE} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    await user.type(screen.getByRole("textbox", { name: "Team name" }), "Engines")
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    act(() => useLicenseStore.setState({ payment: "received" }))
    const created = screen.getByRole("dialog", { name: "Your team plan is active" })
    expect(created).toHaveAccessibleDescription("It works on this computer now.")
    expect(created).not.toHaveTextContent(/add|invite/i)
  })

  it("does not say again a payment received while it was closed, and shows nothing once no longer offered", async () => {
    installBridge()
    const { DesktopUpgradeDialog, useLicenseStore } = await load()
    const user = userEvent.setup()
    useLicenseStore.setState({ payment: "received" })
    const { rerender } = render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)

    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeInTheDocument()
    expect(useLicenseStore.getState().payment).toBe("idle")
    await user.click(screen.getByRole("button", { name: "Cancel" }))

    rerender(<DesktopUpgradeDialog status={TRIAL} offered={false} returnFocus={vi.fn()} />)
    expect(screen.queryByRole("button", { name: "Upgrade to Team" })).not.toBeInTheDocument()
  })

  it("keeps waiting when closed during the wait, and checks again on demand once late", async () => {
    const billing = installBridge()
    const { DesktopUpgradeDialog, useLicenseStore, getLicenseStatus } = await load()
    const user = userEvent.setup()
    useLicenseStore.setState({ payment: "waiting" })
    getLicenseStatus.mockResolvedValue(TRIAL)
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    // Rouvert pendant l'attente, il relit la licence tout de suite : le paiement a pu arriver pendant qu'il était fermé.
    await waitFor(() => expect(billing.refreshLicense).toHaveBeenCalledTimes(1))
    await user.click(screen.getByRole("button", { name: "Close" }))
    expect(useLicenseStore.getState().payment).toBe("waiting")

    useLicenseStore.setState({ payment: "late" })
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    expect(screen.getByRole("heading", { name: "The payment hasn't arrived yet" })).toBeInTheDocument()
    // Une page de paiement ne sert qu'une heure : l'onglet de Stripe laissé ouvert ne paie plus, « Start again » si.
    expect(screen.getByText(/A payment page works for one hour: to pay now, choose “Start again”\./)).toBeInTheDocument()
    getLicenseStatus.mockResolvedValue(TRIAL)
    await user.click(screen.getByRole("button", { name: "Check again" }))
    expect(await screen.findByText("Still nothing. Try again in a minute.")).toBeInTheDocument()

    getLicenseStatus.mockResolvedValue({ ...TRIAL, plan: "TEAM", endsAt: null, renewsAt: "2027-01-31T00:00:00" })
    await user.click(screen.getByRole("button", { name: "Check again" }))

    expect(billing.refreshLicense).toHaveBeenCalledTimes(3)
    expect(await screen.findByRole("heading", { name: "Your team plan is active" })).toBeInTheDocument()
    expect(screen.queryByText("Still nothing. Try again in a minute.")).not.toBeInTheDocument()
  })

  it("starts again from the choice kept during the wait and once late, the focus on its first field", async () => {
    const billing = installBridge()
    const { DesktopUpgradeDialog, useLicenseStore, getLicenseStatus } = await load()
    const user = userEvent.setup()
    getLicenseStatus.mockResolvedValue(TRIAL)
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    await user.click(screen.getByRole("radio", { name: /Yearly/ }))
    const seats = screen.getByRole("spinbutton", { name: "Seats (people)" })
    await user.clear(seats)
    await user.type(seats, "4")
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    expect(await screen.findByRole("heading", { name: "Finish paying in your browser" })).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Start again" }))

    expect(useLicenseStore.getState().payment).toBe("idle")
    expect(screen.getByRole("radio", { name: /Yearly/ })).toBeChecked()
    expect(screen.getByRole("radio", { name: /Yearly/ })).toHaveFocus()
    expect(screen.getByRole("spinbutton", { name: "Seats (people)" })).toHaveValue(4)
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    expect(billing.checkout).toHaveBeenLastCalledWith({ interval: "YEAR", seats: 4 })

    // Après l'attente aussi ; pas pendant la confirmation d'un paiement fait, qui serait le second.
    act(() => useLicenseStore.setState({ payment: "late" }))
    expect(screen.getByRole("button", { name: "Start again" })).toBeInTheDocument()
    act(() => useLicenseStore.setState({ payment: "confirming" }))
    expect(screen.queryByRole("button", { name: "Start again" })).not.toBeInTheDocument()
  })

  it("says a payment already made is being confirmed, and offers to check it, not to pay again", async () => {
    const billing = installBridge()
    billing.checkout.mockResolvedValue({ ok: false, error: "Your payment went through", refusal: "PAYMENT_PENDING" })
    const { DesktopUpgradeDialog, useLicenseStore, getLicenseStatus } = await load()
    const user = userEvent.setup()
    getLicenseStatus.mockResolvedValue(TRIAL)
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)

    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))

    expect(await screen.findByRole("heading", { name: "Your payment went through" })).toBeInTheDocument()
    expect(screen.getByText(/You don't need to pay again/)).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Continue to payment" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Check again" }))
    expect(await screen.findByText("Still nothing. Try again in a minute.")).toBeInTheDocument()
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)

    // Passé le quart d'heure : plus de « within a few minutes », mais à qui écrire ; toujours rien à payer de nouveau.
    act(() => useLicenseStore.setState({ payment: "unconfirmed" }))
    expect(screen.getByRole("heading", { name: "Your payment went through" })).toBeInTheDocument()
    expect(screen.getByText(/taking longer than usual/)).toHaveTextContent(
      "Stripe is taking longer than usual to confirm it to TaskForce. You don't need to pay again: write to contact@taskforce-project.fr and we'll add your plan.")
    expect(screen.queryByText(/within a few minutes/)).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Start again" })).not.toBeInTheDocument()
  })

  it("still says a payment already made is on its way when opened again, and offers no second payment", async () => {
    const billing = installBridge()
    billing.checkout.mockResolvedValue({ ok: false, error: "Your payment went through", refusal: "PAYMENT_PENDING" })
    const { DesktopUpgradeDialog, getLicenseStatus } = await load()
    const user = userEvent.setup()
    getLicenseStatus.mockResolvedValue(TRIAL)
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    await screen.findByRole("heading", { name: "Your payment went through" })

    await user.click(screen.getByRole("button", { name: "Close" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))

    expect(await screen.findByRole("heading", { name: "Your payment went through" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Continue to payment" })).not.toBeInTheDocument()
    expect(billing.checkout).toHaveBeenCalledTimes(1)
  })

  it("reads the plan on its own while a payment is being confirmed, without saying so each time", async () => {
    const billing = installBridge()
    billing.checkout.mockResolvedValue({ ok: false, error: "Your payment went through", refusal: "PAYMENT_PENDING" })
    const { DesktopUpgradeDialog, useLicenseStore, getLicenseStatus } = await load()
    const user = userEvent.setup()
    getLicenseStatus.mockResolvedValue(TRIAL)
    render(<DesktopUpgradeDialog status={TRIAL} offered returnFocus={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Upgrade to Team" }))
    await user.click(screen.getByRole("button", { name: "Continue to payment" }))
    await screen.findByRole("heading", { name: "Your payment went through" })

    // Une relecture d'elle-même, en cours : la ligne ne dit rien, le bouton attend sa fin.
    let answer: (() => void) | undefined
    billing.refreshLicense.mockImplementation(() => new Promise<void>((resolve) => (answer = resolve)))
    let reading: Promise<boolean> | undefined
    act(() => {
      reading = useLicenseStore.getState().checkPayment()
    })
    await waitFor(() => expect(useLicenseStore.getState().checking).toBe(true))
    expect(screen.queryByText("Checking…")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Check again" })).toHaveAttribute("aria-disabled", "true")
    await act(async () => {
      answer?.()
      await reading
    })
    expect(screen.queryByText("Still nothing. Try again in a minute.")).not.toBeInTheDocument()
  })
})
