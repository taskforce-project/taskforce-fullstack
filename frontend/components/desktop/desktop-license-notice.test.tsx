import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import type { LicenseStatus } from "@/lib/api/license-service"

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

/** Le stockage du navigateur, en mémoire : ce qu'un lancement y écrit, le suivant le relit (vitest.setup.ts n'en garde rien). */
const saved = new Map<string, string>()
function keepStorage() {
  saved.clear()
  vi.mocked(localStorage.getItem).mockImplementation((key: string) => saved.get(key) ?? null)
  vi.mocked(localStorage.setItem).mockImplementation((key: string, value: string) => void saved.set(key, value))
}

const BASE = { plan: "TEAM" as const, organization: "Analytical Engines", role: "OWNER" as const, seats: 5,
  expiresAt: "2027-01-06T10:00:00", endsAt: null, graceUntil: null, renewsAt: null, paymentFailed: false }

describe("the license of the desktop app on screen", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    keepStorage()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it("warns at the top of the window while the team plan waits for the network, until dismissed", async () => {
    const { DesktopLicenseNotice, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ ...BASE, state: "GRACE", graceUntil: "2027-04-14T10:00:00" })
    const user = userEvent.setup()

    render(<main><DesktopLicenseNotice /></main>)

    // La zone annoncée est là avant la licence, vide, puis la licence lue l'emplit : la croix n'en fait pas partie.
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("TaskForce couldn't check your team plan while offline."))
    const close = screen.getByRole("button", { name: "Dismiss" })
    expect(close).toHaveAttribute("title", "Dismiss")
    expect(screen.getByRole("status")).not.toContainElement(close)
    expect(screen.getByRole("status")).not.toContainElement(screen.getByRole("button", { name: "See your plan" }))
    await user.click(close)
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
    // Le focus revient au contenu principal, pas à la page entière.
    expect(document.activeElement).toBe(screen.getByRole("main"))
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
    // Sur la carte de l'offre, pas en haut des réglages.
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: "account", focus: "plan" })
  })

  it("tells the planned end as information, and the grace as a warning", async () => {
    const { DesktopLicenseNotice, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValueOnce({ ...BASE, state: "ENDING", endsAt: "2027-03-31T00:00:00" })
    const { container, unmount } = render(<DesktopLicenseNotice />)
    await screen.findByText(/Your team plan ends on/)
    expect(container.querySelector("[data-tone]")).toHaveAttribute("data-tone", "info")
    unmount()

    const again = await load()
    again.getLicenseStatus.mockResolvedValueOnce({ ...BASE, state: "GRACE", graceUntil: "2027-04-14T10:00:00" })
    const grace = render(<again.DesktopLicenseNotice />)
    await screen.findByText(/couldn't check your team plan/)
    expect(grace.container.querySelector("[data-tone]")).toHaveAttribute("data-tone", "warning")
  })

  it("writes the link to the plan in the blue made for text, readable on both backgrounds of the notice", async () => {
    const { DesktopLicenseNotice, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ ...BASE, state: "ENDING", endsAt: "2027-03-31T00:00:00" })

    render(<DesktopLicenseNotice />)

    // Le bleu primaire manque de contraste sur le fond du bandeau ; l'encre bleue en a assez, en clair et en sombre.
    const link = await screen.findByRole("button", { name: "See your plan" })
    expect(link).toHaveClass("text-ink-blue")
    expect(link).not.toHaveClass("text-primary")
  })

  it("does not come back once closed, from one launch to the next, until the last three days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2027-03-20T10:00:00Z"))
    const ending = { ...BASE, state: "ENDING" as const, endsAt: "2027-03-31T00:00:00" }
    const first = await load()
    first.getLicenseStatus.mockResolvedValue(ending)
    const user = userEvent.setup()
    const { unmount } = render(<first.DesktopLicenseNotice />)
    await user.click(await screen.findByRole("button", { name: "Dismiss" }))
    expect(screen.queryByText(/Your team plan ends on/)).not.toBeInTheDocument()
    unmount()

    // Le lancement suivant, une semaine avant la fin : toujours fermé.
    vi.setSystemTime(new Date("2027-03-24T10:00:00Z"))
    const second = await load()
    second.getLicenseStatus.mockResolvedValue(ending)
    const { useLicenseStore } = await import("@/lib/store/license-store")
    const quiet = render(<second.DesktopLicenseNotice />)
    // La licence lue et rendue : le bandeau se serait montré à ce moment-là.
    await waitFor(() => expect(useLicenseStore.getState().status).toEqual(ending))
    expect(screen.queryByText(/Your team plan ends on/)).not.toBeInTheDocument()
    quiet.unmount()

    // Trois jours avant : il revient, une fois.
    vi.setSystemTime(new Date("2027-03-28T10:00:00Z"))
    const third = await load()
    third.getLicenseStatus.mockResolvedValue(ending)
    render(<third.DesktopLicenseNotice />)
    expect(await screen.findByText(/Your team plan ends on/)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Dismiss" }))
    expect(screen.queryByText(/Your team plan ends on/)).not.toBeInTheDocument()
  })

  it("says nothing at the top of the window while the plan is fine, or free", async () => {
    const { DesktopLicenseNotice, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ ...BASE, state: "ACTIVE" })

    render(<DesktopLicenseNotice />)

    await vi.waitFor(() => expect(getLicenseStatus).toHaveBeenCalled())
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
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

  it("shows an ended plan as Free, the team in the past tense with its date", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ ...BASE, state: "EXPIRED", endsAt: "2027-03-31T00:00:00" })

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Free")).toBeInTheDocument()
    expect(screen.getByText("Your team plan with Analytical Engines ended on 31 March 2027. You were the owner.")).toBeInTheDocument()
    expect(screen.queryByText("Team")).not.toBeInTheDocument()
    expect(screen.queryByText(/You are/)).not.toBeInTheDocument()
  })

  it("shows ghost lines while it reads the plan, and one quiet line if it cannot", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    let fail: (error: Error) => void = () => {}
    getLicenseStatus.mockReturnValue(new Promise((_, reject) => { fail = reject }))

    const { container } = render(<DesktopPlanCard />)

    expect(container.querySelectorAll("[data-slot='skeleton']")).toHaveLength(2)
    fail(new Error("offline"))
    expect(await screen.findByText(/TaskForce couldn't read your plan just now/)).toBeInTheDocument()
    expect(container.querySelector("[data-slot='skeleton']")).toBeNull()
  })

  it("reads the plan again at once when the person asks, after a read that failed", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    getLicenseStatus.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ...BASE, state: "ACTIVE" })
    const user = userEvent.setup()
    // jsdom ne fait pas défiler : on retient ce qui l'aurait été.
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = vi.fn(function (this: Element, options?: boolean | ScrollIntoViewOptions) {
      expect(options).toEqual({ block: "nearest" })
      scrolled.push(this)
    })

    try {
      render(<DesktopPlanCard />)

      // Le remède est là, sans quitter la fenêtre : elle ne relit pas la licence tant que la personne y reste.
      const again = await screen.findByRole("button", { name: "Try again" })
      expect(screen.getByText(/^TaskForce couldn't read your plan just now\./)).toBeInTheDocument()
      expect(screen.queryByText(/come back to the window/)).not.toBeInTheDocument()
      expect(again).toHaveClass("text-ink-blue")
      expect(scrolled).toEqual([])
      await user.click(again)
      expect(await screen.findByText("Team")).toBeInTheDocument()
      expect(getLicenseStatus).toHaveBeenCalledTimes(2)
      // Le bouton parti, le focus va à l'offre, pas à la page entière ; plus haute que la ligne, elle vient dans la vue,
      // avec l'anneau de focus de l'app, entier : la marge de défilement le garde dans la vue.
      const plan = screen.getByText("Team").parentElement
      expect(document.activeElement).toBe(plan)
      expect(scrolled).toEqual([plan])
      expect(plan).toHaveClass("outline-none", "focus-visible:ring-[3px]", "scroll-m-1")
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it("gives the focus to the plan when a read elsewhere replaces Try again while it has the focus", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    const { useLicenseStore } = await import("@/lib/store/license-store")
    getLicenseStatus.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ...BASE, state: "ACTIVE" })
    Element.prototype.scrollIntoView = vi.fn()

    try {
      render(<DesktopPlanCard />)

      const again = await screen.findByRole("button", { name: "Try again" })
      again.focus()
      // La coque signale une licence relue, ou la fenêtre revient au premier plan : la licence se relit sans le bouton.
      await act(async () => {
        await useLicenseStore.getState().load()
      })
      expect(await screen.findByText("Team")).toBeInTheDocument()
      expect(document.activeElement).toBe(screen.getByText("Team").parentElement)
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it("leaves the focus where the person put it while Try again was reading", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    let succeed: (status: LicenseStatus) => void = () => {}
    getLicenseStatus
      .mockRejectedValueOnce(new Error("offline"))
      .mockReturnValueOnce(new Promise<LicenseStatus>((resolve) => { succeed = resolve }))
    const user = userEvent.setup()
    Element.prototype.scrollIntoView = vi.fn()

    try {
      render(<><DesktopPlanCard /><button type="button">Elsewhere</button></>)

      await user.click(await screen.findByRole("button", { name: "Try again" }))
      const elsewhere = screen.getByRole("button", { name: "Elsewhere" })
      await user.click(elsewhere)
      await act(async () => succeed({ ...BASE, state: "ACTIVE" }))
      expect(await screen.findByText("Team")).toBeInTheDocument()
      // L'offre ne reprend pas le focus, ni ne fait défiler la vue.
      expect(document.activeElement).toBe(elsewhere)
      expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it("says while it reads the plan again, the button inactive meanwhile, and says it when it still cannot", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    // La première lecture échoue, la deuxième attend que l'essai la fasse échouer, les suivantes échouent.
    let reads = 0
    let fail: (error: Error) => void = () => {}
    getLicenseStatus.mockImplementation(() => {
      reads++
      return reads === 2 ? new Promise<never>((_, reject) => { fail = reject }) : Promise.reject(new Error("offline"))
    })
    const user = userEvent.setup()

    render(<DesktopPlanCard />)

    // La ligne est une zone annoncée, là dès l'échec : ce qui s'y écrit ensuite est lu. Le bouton est à côté.
    const again = await screen.findByRole("button", { name: "Try again" })
    const line = screen.getByRole("status")
    expect(line).toHaveTextContent("TaskForce couldn't read your plan just now.")
    expect(line).not.toContainElement(again)
    await user.click(again)
    expect(line).toHaveTextContent("Trying again…")
    // Inactif le temps de la lecture, sans perdre le focus : cliqué encore, il ne relance rien.
    expect(again).toHaveAttribute("aria-disabled", "true")
    expect(again).not.toBeDisabled()
    expect(again).toHaveClass("aria-disabled:opacity-50")
    await user.click(again)
    expect(getLicenseStatus).toHaveBeenCalledTimes(2)
    expect(document.activeElement).toBe(again)

    fail(new Error("offline"))
    await waitFor(() => expect(line).toHaveTextContent("TaskForce still couldn't read your plan."))
    expect(again).not.toHaveAttribute("aria-disabled")
    expect(document.activeElement).toBe(again)
    // Chaque nouvel essai le redit : la lecture, puis l'échec.
    await user.click(again)
    await waitFor(() => expect(line).toHaveTextContent("TaskForce still couldn't read your plan."))
    expect(getLicenseStatus).toHaveBeenCalledTimes(3)
  })

  it("keeps « Trying again… » on screen a moment when the read fails at once, then says it still cannot", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    getLicenseStatus.mockRejectedValue(new Error("offline"))

    render(<DesktopPlanCard />)

    const again = await screen.findByRole("button", { name: "Try again" })
    const line = screen.getByRole("status")
    vi.useFakeTimers()
    // À chaque essai, la lecture échoue aussitôt : la ligne dit la nouvelle lecture 600 ms, le bouton inactif, puis l'échec.
    for (const reads of [2, 3]) {
      fireEvent.click(again)
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(getLicenseStatus).toHaveBeenCalledTimes(reads)
      expect(line).toHaveTextContent("Trying again…")
      await act(() => vi.advanceTimersByTimeAsync(599))
      expect(line).toHaveTextContent("Trying again…")
      expect(again).toHaveAttribute("aria-disabled", "true")
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(line).toHaveTextContent("TaskForce still couldn't read your plan.")
      expect(again).not.toHaveAttribute("aria-disabled")
    }
  })

  it("shows a free plan, with no other offer while online accounts are off", async () => {
    const { DesktopPlanCard, getLicenseStatus } = await load()
    getLicenseStatus.mockResolvedValue({ state: "FREE", plan: null, organization: null, role: null, seats: null,
      expiresAt: null, endsAt: null, graceUntil: null, renewsAt: null, paymentFailed: false })

    render(<DesktopPlanCard />)

    expect(await screen.findByText("Free")).toBeInTheDocument()
    expect(screen.getByText("TaskForce is free.")).toBeInTheDocument()
  })
})
