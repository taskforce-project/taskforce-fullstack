import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { CONSTANTS_EN } from "@/lib/constants_en"
import type { DesktopSignInQuestion } from "@/lib/desktop"

/** Pont de la coque réduit à la réponse d'une connexion, comme `desktop/src/preload.ts`. */
function installBridge() {
  const bridge = { email: "", signedIn: false, answerSignIn: vi.fn().mockResolvedValue({ ok: true }) }
  ;(window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = bridge
  return bridge
}

/** Build desktop : le drapeau est figé au chargement, le composant et son store sont rechargés avec lui. */
async function load(question: DesktopSignInQuestion | null) {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
  vi.resetModules()
  const dialog = await import("./desktop-sign-in-question")
  const { useDesktopAccountStore } = await import("@/lib/store/desktop-account-store")
  useDesktopAccountStore.setState({ question })
  return { ...dialog, useDesktopAccountStore }
}

const t = CONSTANTS_EN.desktopAccount
const SAME_EMAIL: DesktopSignInQuestion = {
  kind: "same-email",
  email: "ada@example.com",
  workName: "Ada Lovelace",
  workEmail: "ADA@example.com",
  lastOpened: "2026-12-01T09:00:00.000Z",
}

describe("the question a sign-in asks before opening the work it found (R159, B1, M1 and M3)", () => {
  beforeEach(() => vi.clearAllMocks())

  afterEach(() => {
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
  })

  it("names the work found, the account it is linked to and when it was last opened", async () => {
    const { questionWords, dayOf } = await load(null)
    const day = dayOf(SAME_EMAIL.lastOpened)

    expect(day).toMatch(/2026/)
    expect(questionWords(t, SAME_EMAIL)).toEqual({
      title: "Is this your work?",
      body: `Ada Lovelace's work on this computer is linked to ADA@example.com and was last opened ${day}. Link it to `
        + "ada@example.com, or keep it apart and open a separate space for this account.",
    })
    expect(questionWords(t, { ...SAME_EMAIL, lastOpened: "" }).body).toBe(
      "Ada Lovelace's work on this computer is linked to ADA@example.com. Link it to ada@example.com, or keep it apart "
        + "and open a separate space for this account.",
    )
    expect(questionWords(t, { ...SAME_EMAIL, kind: "other-account", workEmail: "bob@example.com" })).toEqual({
      title: "Open a separate space for ada@example.com?",
      body: "The work on this computer is linked to bob@example.com. It stays here, and ada@example.com gets a separate space.",
    })
    expect(questionWords(t, { ...SAME_EMAIL, kind: "unlinked", workName: "" }).body).toMatch(/^The work on this computer was started by Unnamed work\./)
    expect(questionWords(t, { ...SAME_EMAIL, kind: "unlinked", workName: "{email} $&" }).body).toMatch(/^The work on this computer was started by \{email\} \$&\./)
    expect(dayOf("")).toBe("")
    expect(dayOf("not a date")).toBe("")
  })

  it("shows nothing without a question", async () => {
    installBridge()
    const { DesktopSignInQuestionDialog } = await load(null)

    render(<DesktopSignInQuestionDialog />)

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
  })

  it("links the work when the person says it is theirs", async () => {
    const bridge = installBridge()
    const { DesktopSignInQuestionDialog } = await load(SAME_EMAIL)
    const user = userEvent.setup()

    render(<DesktopSignInQuestionDialog />)
    await user.click(screen.getByRole("button", { name: "Link it" }))

    expect(bridge.answerSignIn).toHaveBeenCalledTimes(1)
    expect(bridge.answerSignIn).toHaveBeenCalledWith("link")
  })

  it("never offers to link the work of another account: only a separate space, or nothing", async () => {
    const bridge = installBridge()
    const { DesktopSignInQuestionDialog } = await load({ ...SAME_EMAIL, kind: "other-account", workEmail: "bob@example.com" })
    const user = userEvent.setup()

    render(<DesktopSignInQuestionDialog />)

    expect(screen.queryByRole("button", { name: "Link it" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Keep it apart" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Open a separate space" }))
    expect(bridge.answerSignIn).toHaveBeenCalledWith("separate")
  })

  it("gives up on the sign-in with Cancel or Escape, changing nothing", async () => {
    const bridge = installBridge()
    const { DesktopSignInQuestionDialog, useDesktopAccountStore } = await load(SAME_EMAIL)
    const user = userEvent.setup()

    const { unmount } = render(<DesktopSignInQuestionDialog />)
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    expect(bridge.answerSignIn).toHaveBeenLastCalledWith("cancel")
    unmount()

    useDesktopAccountStore.setState({ question: SAME_EMAIL })
    render(<DesktopSignInQuestionDialog />)
    await user.keyboard("{Escape}")
    expect(bridge.answerSignIn).toHaveBeenCalledTimes(2)
    expect(bridge.answerSignIn).toHaveBeenLastCalledWith("cancel")
  })
})
