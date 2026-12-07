import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import type { DesktopProfileSummary } from "@/lib/desktop"

/** Pont de la coque réduit à l'ouverture d'un profil, comme `desktop/src/preload.ts`. */
function installBridge() {
  const bridge = { email: "", signedIn: true, openProfile: vi.fn() }
  ;(window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = bridge
  return bridge
}

/** Build desktop : le drapeau est figé au chargement, le composant et son store sont rechargés avec lui. */
async function load() {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
  vi.resetModules()
  const { DesktopOtherWork } = await import("./desktop-other-work")
  return { DesktopOtherWork }
}

const OTHERS: DesktopProfileSummary[] = [
  { id: "local-1", name: "Alice", email: "", lastOpened: "2026-12-06T09:00:00.000Z" },
  { id: "kc-old", name: "", email: "ada@example.com", lastOpened: "" },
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
    expect(screen.getByRole("button", { name: "Open Alice" })).toBeEnabled()
  })

  it("opens a work, then waits for the app to open again", async () => {
    const bridge = installBridge()
    bridge.openProfile.mockReturnValue(new Promise(() => undefined))
    const { DesktopOtherWork } = await load()
    const user = userEvent.setup()

    render(<DesktopOtherWork others={OTHERS} />)
    await user.click(screen.getByRole("button", { name: "Open Alice" }))

    expect(bridge.openProfile).toHaveBeenCalledWith("local-1")
    expect(await screen.findByRole("status")).toHaveTextContent("Opening that work")
    expect(screen.getByRole("button", { name: "Open Alice" })).toBeDisabled()
  })

  it("says why a work didn't open", async () => {
    const bridge = installBridge()
    bridge.openProfile.mockResolvedValue({ ok: false, error: "This work is no longer on this computer." })
    const { DesktopOtherWork } = await load()
    const user = userEvent.setup()

    render(<DesktopOtherWork others={OTHERS} />)
    await user.click(screen.getByRole("button", { name: "Open Unnamed work" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("This work is no longer on this computer.")
  })
})
