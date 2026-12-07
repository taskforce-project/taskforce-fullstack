import { afterEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"

import type { DesktopGateHold } from "@/lib/desktop"
import { ACCEPT_SENTENCE } from "@/lib/delivery/settings-alert"

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("sonner", () => ({ toast: toasts }))

/** Un arrêt de mission sur les réglages de Claude Code, tel que le runner l'écrit. */
const STOPPED = {
  status: "FAILED" as const,
  error: `Claude Code's settings on this computer changed during the mission (enabledPlugins, permissions in `
    + `~/.claude/settings.json), so the runner stopped the mission. Check this file before delegating again. ${ACCEPT_SENTENCE}`,
}
const HOLD: DesktopGateHold = { run: 42, keys: ["enabledPlugins", "permissions"], policy: false }

/** Le composant, chargé avec l'environnement du build (`IS_DESKTOP` est figé au chargement) et, s'il y en a un, le pont. */
async function load(desktop: boolean, runner?: { gateHold: ReturnType<typeof vi.fn>; acceptSettings: ReturnType<typeof vi.fn> }) {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", desktop ? "true" : "false")
  if (runner) (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = { runner }
  vi.resetModules()
  return (await import("./settings-alert")).SettingsAlert
}

describe("SettingsAlert : accepter ses propres réglages, là où la mission s'arrête (N1, revue de #571)", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
    toasts.success.mockReset()
    toasts.error.mockReset()
  })

  it("rien pour un autre échec, ni pour une mission qui a abouti", async () => {
    const SettingsAlert = await load(false)
    const { container, rerender } = render(<SettingsAlert run={{ status: "FAILED", error: "Tests failed." }} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<SettingsAlert run={{ status: "DONE", error: STOPPED.error }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it("pour un runner lancé à la main, la commande à lancer dans son dossier", async () => {
    const SettingsAlert = await load(false)
    render(<SettingsAlert run={STOPPED} />)
    const note = screen.getByRole("note", { name: "Claude Code's settings" })
    expect(note).toHaveTextContent(
      "If you made this change yourself, accept it: run npm run accept-settings in the runner's folder. Missions then start again with your current settings.")
    expect(screen.getByText("npm run accept-settings").tagName).toBe("CODE")
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("dans l'app de bureau, le bouton dit ce qui a changé avant d'agir, accepte, et l'alerte disparaît", async () => {
    const runner = {
      gateHold: vi.fn().mockResolvedValue(HOLD),
      acceptSettings: vi.fn().mockResolvedValue({ ok: true, value: true }),
    }
    const SettingsAlert = await load(true, runner)
    const { container } = render(<SettingsAlert run={STOPPED} />)
    expect(await screen.findByText("Claude Code's settings changed on this computer: enabledPlugins, permissions.")).toBeInTheDocument()
    expect(screen.getByText("If you made this change yourself, accept your current settings: missions start again with them.")).toBeInTheDocument()
    expect(screen.queryByText("npm run accept-settings")).toBeNull()

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Accept my current settings" })))
    expect(runner.acceptSettings).toHaveBeenCalledOnce()
    expect(toasts.success).toHaveBeenCalledWith("Your current settings are accepted: missions start again with them.")
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it("la politique du registre se dit comme telle", async () => {
    const SettingsAlert = await load(true, { gateHold: vi.fn().mockResolvedValue({ run: 42, keys: [], policy: true }), acceptSettings: vi.fn() })
    render(<SettingsAlert run={STOPPED} compact />)
    expect(await screen.findByText("Claude Code's policy in the Windows registry changed on this computer.")).toBeInTheDocument()
  })

  it("une acceptation qui échoue le dit, et le bouton reste", async () => {
    const runner = {
      gateHold: vi.fn().mockResolvedValue(HOLD),
      acceptSettings: vi.fn().mockResolvedValue({ ok: false, error: "The runner could not accept these settings. Try again." }),
    }
    const SettingsAlert = await load(true, runner)
    render(<SettingsAlert run={STOPPED} />)
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Accept my current settings" })))
    expect(toasts.error).toHaveBeenCalledWith("The runner could not accept these settings. Try again.")
    expect(screen.getByRole("button", { name: "Accept my current settings" })).toBeEnabled()
  })

  it("l'alerte déjà levée (acceptée, ou ses réglages revenus) : rien à accepter", async () => {
    const SettingsAlert = await load(true, { gateHold: vi.fn().mockResolvedValue(null), acceptSettings: vi.fn() })
    const { container } = render(<SettingsAlert run={STOPPED} />)
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })
})
