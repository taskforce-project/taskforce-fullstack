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
  const bea = { id: "kc-bea", name: "Bea", email: "bea@example.com", lastOpened: "" }

  /** La carte du travail ouvert. */
  function workCard() {
    return card(t.thisComputer)
  }

  /** La carte dont le titre est `title`. */
  function card(title: string) {
    const found = screen.getByRole("heading", { name: title }).closest("section")
    if (!found) throw new Error(`no card titled ${title}`)
    return found
  }

  /** Le paragraphe dont le texte est `text`, son `{email}` remplacé par `address`. */
  function paragraph(text: string, address: string) {
    const [before, after = ""] = text.split("{email}")
    return screen.getByText((_, node) => node?.tagName === "P" && node.textContent === `${before}${address}${after}`)
  }

  beforeEach(() => {
    useDesktopAccountStore.setState({ account: null, profiles: null })
  })

  it("with accounts off, names work linked to no account after this computer, and says where to write", () => {
    shell({ current: work(""), others: [] })
    render(<SettingsPanels active="account" />)

    const card = workCard()
    expect(screen.queryByRole("heading", { name: t.title })).not.toBeInTheDocument()
    expect(within(card).queryByText(/^Made with the TaskForce account/)).not.toBeInTheDocument()
    expect(within(paragraph(t.accountsOff, contact)).getByRole("link", { name: contact })).toHaveAttribute("href", `mailto:${contact}`)
    // No other work can be started from here: the hint doesn't promise it.
    expect(within(card).getByRole("textbox", { name: t.workName })).toHaveValue("Ada")
    expect(within(card).queryByText(t.workNameHint)).not.toBeInTheDocument()
  })

  it("with accounts off, says linked work was made with an account that is closed, its address as text to select", () => {
    shell({ current: work("ada@example.com"), others: [] })
    render(<SettingsPanels active="account" />)

    const card = workCard()
    expect(screen.queryByRole("heading", { name: t.title })).not.toBeInTheDocument()
    paragraph(t.linkedClosed, "ada@example.com")
    const address = within(card).getByText("ada@example.com")
    expect(address.tagName).toBe("SPAN")
    expect(address).toHaveClass("select-text")
    expect(within(card).queryByRole("textbox", { name: t.email })).not.toBeInTheDocument()
  })

  it("with accounts off, says once where to write when work of an earlier version can't be read", () => {
    shell({ current: work(""), others: [], earlierUnreadable: true })
    render(<SettingsPanels active="account" />)

    const card = workCard()
    expect(within(paragraph(t.earlierOff, contact)).getByRole("link", { name: contact })).toHaveAttribute("href", `mailto:${contact}`)
    expect(within(card).getAllByRole("link", { name: contact })).toHaveLength(1)
    expect(within(card).getByText(t.accountsOffShort)).toBeInTheDocument()
  })

  it("with accounts off, says what it can't read after the list of other work, as other work, and where to write once", () => {
    shell({ current: work(""), others: [bea], earlierUnreadable: true })
    render(<SettingsPanels active="account" />)

    const note = paragraph(t.earlierOffOther, contact)
    const others = card(t.otherWorkTitle)
    expect(others).toContainElement(note)
    // The note comes after the list it speaks of.
    const list = within(others).getByText("Bea")
    expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(workCard()).queryByRole("link", { name: contact })).not.toBeInTheDocument()
    expect(within(workCard()).getByText(t.accountsOffShort)).toBeInTheDocument()
    expect(screen.getAllByRole("link", { name: contact })).toHaveLength(1)
  })

  it("with accounts off, calls what it can't read other work when the open work is linked, since it is from an earlier version too", () => {
    shell({ current: work("ada@example.com"), others: [], earlierUnreadable: true })
    render(<SettingsPanels active="account" />)

    const card = workCard()
    paragraph(t.linkedClosed, "ada@example.com")
    expect(card).toContainElement(paragraph(t.earlierOffOther, contact))
    expect(within(card).getAllByRole("link", { name: contact })).toHaveLength(1)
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
    expect(title).toHaveClass("rounded-sm", "focus-visible:ring-2")
    expect(title).not.toHaveClass("w-full")
  })
})
