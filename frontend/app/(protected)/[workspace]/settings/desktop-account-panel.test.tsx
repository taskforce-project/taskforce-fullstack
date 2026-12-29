import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, within } from "@testing-library/react"

import { CONSTANTS_EN } from "@/lib/constants_en"
import type { DesktopProfiles } from "@/lib/desktop"

/**
 * Settings, Account dans l'app desktop : le titre de la carte de l'offre, que « See your plan » vise depuis le bandeau
 * de la licence, prend le focus. Son anneau n'entoure que le titre : sur toute la ligne, il ressemblait à un champ vide.
 * Comptes en ligne éteints (le build de ces essais n'a pas `NEXT_PUBLIC_ACCOUNTS`) : la carte du travail ouvert, le
 * travail d'une version d'avant que la coque n'a pas pu lire, et la carte Accounts de Privacy & Data.
 */
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ user: null, logout: vi.fn() }) }))
// L'offre se lit sans fin : la carte reste sur ses lignes fantômes, seul son titre compte ici.
vi.mock("@/lib/api/license-service", () => ({ getLicenseStatus: vi.fn(() => new Promise(() => {})) }))

// Build desktop : le drapeau est figé au chargement, la page se charge après lui. Une fois, à la lecture du fichier,
// comme `client.desktop.test.ts` : la page est grosse, et son chargement ne compte pas dans le temps de l'essai.
vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
const { SettingsPanels } = await import("./page")
const { useDesktopAccountStore } = await import("@/lib/store/desktop-account-store")

describe("Settings, Account in the desktop app", () => {
  afterAll(() => {
    vi.unstubAllEnvs()
  })

  const t = CONSTANTS_EN.desktopAccount
  const contact = "contact@taskforce-project.fr"

  /** Le compte et les profils tels que la coque les donnerait : lus d'avance, sans pont. */
  function shell(profiles: DesktopProfiles) {
    useDesktopAccountStore.setState({
      account: { signedIn: false, email: "" },
      profiles,
      load: vi.fn(async () => useDesktopAccountStore.getState().account),
      loadProfiles: vi.fn(async () => useDesktopAccountStore.getState().profiles),
    })
  }

  const work = (email: string) => ({ id: email ? "kc-ada" : "local-1", name: "Ada", email, lastOpened: "" })

  beforeEach(() => {
    useDesktopAccountStore.setState({ account: null, profiles: null })
  })

  it("with accounts off, names work linked to no account after this computer, with no address", () => {
    shell({ current: work(""), others: [] })
    render(<SettingsPanels active="account" />)

    expect(screen.getByRole("heading", { name: t.thisComputer })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { name: t.title })).not.toBeInTheDocument()
    expect(screen.queryByText(t.linkedOffline)).not.toBeInTheDocument()
    expect(screen.queryByText(t.earlierOff.split("{email}")[0].trim())).not.toBeInTheDocument()
  })

  it("with accounts off, shows the address of linked work as text to select, not as a field", () => {
    shell({ current: work("ada@example.com"), others: [] })
    render(<SettingsPanels active="account" />)

    expect(screen.getByRole("heading", { name: t.title })).toBeInTheDocument()
    expect(screen.getByText(t.linkedOffline)).toBeInTheDocument()
    const address = screen.getByText("ada@example.com")
    expect(address.tagName).toBe("P")
    expect(address).toHaveClass("select-text")
    expect(screen.queryByRole("textbox", { name: t.email })).not.toBeInTheDocument()
  })

  it("with accounts off, says where to write when work of an earlier version can't be read", () => {
    shell({ current: work(""), others: [], earlierUnreadable: true })
    render(<SettingsPanels active="account" />)

    const [before, after] = t.earlierOff.split("{email}")
    const note = screen.getByText((_, node) => node?.tagName === "P" && node.textContent === `${before}${contact}${after}`)
    expect(within(note).getByRole("link", { name: contact })).toHaveAttribute("href", `mailto:${contact}`)
  })

  it("with accounts off, Privacy & Data says TaskForce needs no account and where to write about one's data", () => {
    render(<SettingsPanels active="privacy" />)

    expect(screen.getByRole("heading", { name: "Accounts" })).toBeInTheDocument()
    const note = screen.getByText(/^TaskForce needs no account\. The online accounts of earlier versions are closed, and we have no copy of them\./)
    expect(within(note).getByRole("link", { name: contact })).toHaveAttribute("href", `mailto:${contact}`)
    expect(screen.queryByRole("heading", { name: "Delete your data" })).not.toBeInTheDocument()
    expect(screen.getByText("Profile")).toBeInTheDocument()
    expect(screen.queryByText(/the session of your account/)).not.toBeInTheDocument()
  })

  it("lets the title of the plan take the focus, its ring around the title only", () => {
    render(<SettingsPanels active="account" />)

    const title = screen.getByRole("heading", { name: "Plan" })
    expect(title).toHaveAttribute("tabindex", "-1")
    expect(title).toHaveClass("w-fit", "rounded-sm", "focus-visible:ring-[3px]")
  })
})
