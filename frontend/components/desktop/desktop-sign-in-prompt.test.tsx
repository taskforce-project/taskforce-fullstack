import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

/** Pont de la coque réduit au compte : `signIn` attend le navigateur, comme `desktop/src/preload.ts`. */
function installBridge() {
  const bridge = { email: "", signedIn: false, account: vi.fn(), signIn: vi.fn() }
  ;(window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = bridge
  return bridge
}

/** Build desktop : le drapeau est figé au chargement, le composant et son store sont rechargés avec lui. */
async function load() {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
  vi.resetModules()
  const { DesktopSignInPrompt } = await import("./desktop-sign-in-prompt")
  const { useDesktopAccountStore } = await import("@/lib/store/desktop-account-store")
  return { DesktopSignInPrompt, useDesktopAccountStore }
}

describe("DesktopSignInPrompt: signing in from the app, without an account so far", () => {
  beforeEach(() => vi.clearAllMocks())

  afterEach(() => {
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
  })

  it("says that signing in links the account to the work here, without moving it", async () => {
    installBridge()
    const { DesktopSignInPrompt } = await load()

    render(<DesktopSignInPrompt />)

    expect(screen.getByText(/links your TaskForce account to the work on this computer/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Create an account" })).toBeEnabled()
  })

  it("sends the person to the browser and waits there, both buttons off", async () => {
    const bridge = installBridge()
    bridge.signIn.mockReturnValue(new Promise(() => undefined))
    const { DesktopSignInPrompt } = await load()
    const user = userEvent.setup()

    render(<DesktopSignInPrompt />)
    await user.click(screen.getByRole("button", { name: "Create an account" }))

    expect(bridge.signIn).toHaveBeenCalledWith(true)
    expect(await screen.findByRole("status")).toHaveTextContent("Continue in your browser")
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Create an account" })).toBeDisabled()
  })

  it("says why a sign-in didn't finish, and lets the person try again", async () => {
    const bridge = installBridge()
    bridge.signIn.mockResolvedValue({ ok: false, error: "TaskForce couldn't reach your account. Check your connection and try again." })
    const { DesktopSignInPrompt } = await load()
    const user = userEvent.setup()

    render(<DesktopSignInPrompt />)
    await user.click(screen.getByRole("button", { name: "Sign in" }))

    expect(bridge.signIn).toHaveBeenCalledWith(false)
    expect(await screen.findByRole("alert")).toHaveTextContent("TaskForce couldn't reach your account")
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled()
  })
})
