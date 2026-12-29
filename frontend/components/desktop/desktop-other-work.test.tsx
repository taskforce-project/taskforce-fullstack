import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import type { DesktopProfileSummary } from "@/lib/desktop"

/** Pont de la coque réduit à l'ouverture d'un profil, comme `desktop/src/preload.ts` ; comptes allumés sauf mention. */
function installBridge(accounts = true) {
  const bridge = { email: "", signedIn: true, accounts, openProfile: vi.fn() }
  ;(window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = bridge
  return bridge
}

/** Build desktop : le drapeau est figé au chargement, le composant et son store sont rechargés avec lui. */
async function load(accounts = true) {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
  if (accounts) vi.stubEnv("NEXT_PUBLIC_ACCOUNTS", "true")
  vi.resetModules()
  const { DesktopOtherWork } = await import("./desktop-other-work")
  return { DesktopOtherWork }
}

const OTHERS: DesktopProfileSummary[] = [
  { id: "local-1", name: "Alice", email: "", lastOpened: "2026-12-06T09:00:00.000Z", needsSignIn: false },
  { id: "kc-ada", name: "", email: "ada@example.com", lastOpened: "", needsSignIn: true },
]

describe("the other work kept on this computer (R159, B1)", () => {
  beforeEach(() => vi.clearAllMocks())

  afterEach(() => {
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
  })

  it("names each work, its account and when it was last opened", async () => {
    installBridge()
    const { DesktopOtherWork } = await load()

    render(<DesktopOtherWork others={OTHERS} />)

    expect(screen.getByText("Alice")).toBeInTheDocument()
    expect(screen.getByText(/^Last opened .*2026$/)).toBeInTheDocument()
    expect(screen.getByText("Unnamed work")).toBeInTheDocument()
    expect(screen.getByText("ada@example.com")).toBeInTheDocument()
  })

  it("opens work without an account under its own name, and says so (R159, second round)", async () => {
    installBridge()
    const { DesktopOtherWork } = await load()

    render(<DesktopOtherWork others={OTHERS} />)

    expect(screen.getByRole("button", { name: "Open as Alice" })).toHaveTextContent("Open as Alice")
  })

  it("opens work linked to an account only by signing in with that account: Carol cannot work as Ada", async () => {
    const bridge = installBridge()
    bridge.openProfile.mockReturnValue(new Promise(() => undefined))
    const { DesktopOtherWork } = await load()
    const user = userEvent.setup()

    render(<DesktopOtherWork others={OTHERS} />)
    const button = screen.getByRole("button", { name: "Sign in to open Unnamed work (ada@example.com)" })
    expect(button).toHaveTextContent("Sign in to open")
    // WCAG 2.5.3 (R159, third look at #568): the accessible name starts with the text on the button, so saying
    // "Sign in to open" finds it; the work and its address follow.
    expect(button.getAttribute("aria-label")?.startsWith(button.textContent ?? "-")).toBe(true)
    await user.click(button)

    expect(bridge.openProfile).toHaveBeenCalledWith("kc-ada")
    expect(await screen.findByRole("status")).toHaveTextContent("Continue in your browser")
  })

  it("opens a work, then waits for the app to open again", async () => {
    const bridge = installBridge()
    bridge.openProfile.mockReturnValue(new Promise(() => undefined))
    const { DesktopOtherWork } = await load()
    const user = userEvent.setup()

    render(<DesktopOtherWork others={OTHERS} />)
    await user.click(screen.getByRole("button", { name: "Open as Alice" }))

    expect(bridge.openProfile).toHaveBeenCalledWith("local-1")
    expect(await screen.findByRole("status")).toHaveTextContent("Opening that work")
    expect(screen.getByRole("button", { name: "Open as Alice" })).toBeDisabled()
  })

  it("says why a work didn't open", async () => {
    const bridge = installBridge()
    bridge.openProfile.mockResolvedValue({ ok: false, error: "This work is linked to ada@example.com. Sign in with that account to open it." })
    const { DesktopOtherWork } = await load()
    const user = userEvent.setup()

    render(<DesktopOtherWork others={OTHERS} />)
    await user.click(screen.getByRole("button", { name: "Sign in to open Unnamed work (ada@example.com)" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("This work is linked to ada@example.com.")
  })
})

describe("the other work kept on this computer, while online accounts are off", () => {
  beforeEach(() => vi.clearAllMocks())

  afterEach(() => {
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
  })

  it("opens work linked to an account without signing in, once the person confirms, naming the account", async () => {
    const bridge = installBridge(false)
    bridge.openProfile.mockReturnValue(new Promise(() => undefined))
    const { DesktopOtherWork } = await load(false)
    const user = userEvent.setup()

    render(<DesktopOtherWork others={OTHERS} />)
    expect(screen.queryByRole("button", { name: /^Sign in/ })).not.toBeInTheDocument()
    const button = screen.getByRole("button", { name: "Open as Unnamed work (ada@example.com)" })
    expect(button).toHaveTextContent("Open as Unnamed work")
    await user.click(button)

    const dialog = await screen.findByRole("alertdialog")
    expect(dialog).toHaveTextContent("Open the work linked to ada@example.com?")
    expect(dialog).toHaveTextContent("The work stays on this computer with its link to the account, and none of your work is deleted.")
    expect(bridge.openProfile).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Open it" }))

    expect(bridge.openProfile).toHaveBeenCalledWith("kc-ada")
    expect(await screen.findByRole("status")).toHaveTextContent("Opening that work")
  })

  it("opens nothing when the person cancels, and gives the focus back to the button", async () => {
    const bridge = installBridge(false)
    const { DesktopOtherWork } = await load(false)
    const user = userEvent.setup()

    render(<DesktopOtherWork others={OTHERS} />)
    const button = screen.getByRole("button", { name: "Open as Unnamed work (ada@example.com)" })
    await user.click(button)
    await user.click(await screen.findByRole("button", { name: "Cancel" }))

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    expect(bridge.openProfile).not.toHaveBeenCalled()
    expect(button).toHaveFocus()

    // Escape closes it the same way.
    await user.click(button)
    await screen.findByRole("alertdialog")
    await user.keyboard("{Escape}")
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    expect(button).toHaveFocus()
    expect(bridge.openProfile).not.toHaveBeenCalled()
  })

  it("opens work without an account at once, as before", async () => {
    const bridge = installBridge(false)
    bridge.openProfile.mockReturnValue(new Promise(() => undefined))
    const { DesktopOtherWork } = await load(false)
    const user = userEvent.setup()

    render(<DesktopOtherWork others={OTHERS} />)
    await user.click(screen.getByRole("button", { name: "Open as Alice" }))

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    expect(bridge.openProfile).toHaveBeenCalledWith("local-1")
  })

  it("stays off when only the shell turns accounts on", async () => {
    installBridge(true)
    const { DesktopOtherWork } = await load(false)

    render(<DesktopOtherWork others={OTHERS} />)

    expect(screen.getByRole("button", { name: "Open as Unnamed work (ada@example.com)" })).toBeInTheDocument()
  })
})
