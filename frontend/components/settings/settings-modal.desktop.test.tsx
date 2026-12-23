import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"

/**
 * Le vrai dialogue des réglages, avec la vraie page, dans l'app desktop : « See your plan », dans le bandeau de la
 * licence, l'ouvre sur la carte de l'offre (R161, N1 du second tour de #592), visible à la taille minimale de la
 * fenêtre, son titre au focus, et non la recherche des réglages.
 */
type Profile = { id: string; name: string; email: string; lastOpened: string }
const state = vi.hoisted(() => ({ profiles: null as null | { current: Profile; others: Profile[] } }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/acme/settings",
  useParams: () => ({ workspace: "acme" }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("next-themes", () => ({ useTheme: () => ({ theme: "system", setTheme: vi.fn() }) }))
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({
    user: { id: "1", email: "ada@example.com", firstName: "Ada", lastName: "Lovelace", displayName: "Ada Lovelace" },
    logout: vi.fn(),
    refreshUser: vi.fn(),
  }),
}))
vi.mock("@/lib/api/license-service", () => ({ getLicenseStatus: vi.fn() }))
// Build desktop ; la coque donne le compte et les profils du poste un instant plus tard, comme l'IPC.
vi.mock("@/lib/desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/desktop")>()),
  IS_DESKTOP: true,
  desktopBridge: () => ({
    signedIn: true,
    email: "ada@example.com",
    version: "1.4.0",
    account: async () => ({ signedIn: true, email: "ada@example.com" }),
    profiles: async () => state.profiles,
  }),
}))

import { SettingsModal } from "./settings-modal"
import { getLicenseStatus } from "@/lib/api/license-service"
import { useDesktopAccountStore } from "@/lib/store/desktop-account-store"
import { useLicenseStore } from "@/lib/store/license-store"
import { useSettingsStore } from "@/lib/store/settings-store"

const ENDING = { state: "ENDING" as const, plan: "GRANTED" as const, organization: "Analytical Engines", role: "MEMBER" as const,
  seats: 5, expiresAt: "2027-01-06T10:00:00", endsAt: "2027-03-31T10:00:00", graceUntil: null,
  renewsAt: null, paymentFailed: false }

describe("See your plan, in the desktop app", () => {
  const scrolled: Element[] = []

  beforeEach(() => {
    scrolled.length = 0
    // jsdom ne fait pas défiler : on retient ce qui l'aurait été.
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this)
    })
    state.profiles = {
      current: { id: "p1", name: "Ada's work", email: "ada@example.com", lastOpened: "" },
      others: [{ id: "p2", name: "Charles's work", email: "", lastOpened: "" }],
    }
    vi.mocked(getLicenseStatus).mockResolvedValue(ENDING)
    act(() => {
      // Le bandeau a lu la licence ; le compte et les profils ne sont pas encore lus par les réglages.
      useLicenseStore.setState({ status: ENDING, failed: false })
      useDesktopAccountStore.setState({ account: null, profiles: null })
      useSettingsStore.setState({ open: false, section: "profile", focus: null })
    })
  })
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView
  })

  it("opens Settings > Account on the plan card: its title takes the focus, the card scrolls into view", async () => {
    act(() => useSettingsStore.getState().openSettings("account", "plan"))

    render(<SettingsModal />)

    const title = await screen.findByRole("heading", { name: "Plan" })
    await waitFor(() => expect(document.activeElement).toBe(title))
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Search settings" }))
    // Le compte et les profils lus au-dessus d'elle, la carte défile de nouveau : la dernière fois, sur elle.
    expect(await screen.findByText("Charles's work")).toBeInTheDocument()
    await waitFor(() => expect(scrolled.length).toBeGreaterThanOrEqual(2))
    expect(new Set(scrolled)).toEqual(new Set([title.closest("section")]))
    expect(screen.getByText("Ends on 31 March 2027.")).toBeInTheDocument()
    expect(useSettingsStore.getState().focus).toBeNull()
  })

  it("opens at the top of Settings, on the search, from anywhere else", async () => {
    act(() => useSettingsStore.getState().openSettings("account"))

    render(<SettingsModal />)

    const search = await screen.findByRole("textbox", { name: "Search settings" })
    await waitFor(() => expect(document.activeElement).toBe(search))
    expect(await screen.findByText("Charles's work")).toBeInTheDocument()
    expect(scrolled).toEqual([])
    expect(screen.getByRole("heading", { name: "Plan" })).toHaveAttribute("tabindex", "-1")
  })
})
