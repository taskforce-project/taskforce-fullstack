import { afterEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"

import type { DesktopGateHold } from "@/lib/desktop"
import { ACCEPT_SENTENCE } from "@/lib/delivery/settings-alert"

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("sonner", () => ({ toast: toasts }))

/** Un arrêt de mission sur les réglages de Claude Code, tel que le runner l'écrit. */
const STOPPED = {
  id: 42,
  status: "FAILED" as const,
  error: `Claude Code's settings on this computer changed during the mission (enabledPlugins, permissions in `
    + `~/.claude/settings.json), so the runner stopped the mission. Check this file before delegating again. ${ACCEPT_SENTENCE}`,
}
const HOLD: DesktopGateHold = { run: 42, issue: "WEB-12", keys: ["enabledPlugins", "permissions"], policy: false }
/** La mission suivante, refusée tant que l'alerte de la 42 tient. */
const REFUSED = {
  id: 43,
  status: "FAILED" as const,
  error: `Claude Code's settings on this computer still differ from before the mission that stopped (enabledPlugins, permissions `
    + `in ~/.claude/settings.json), so the runner does not start this mission. Check this file before delegating again. ${ACCEPT_SENTENCE}`,
}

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
    const { container, rerender } = render(<SettingsAlert run={{ id: 42, status: "FAILED", error: "Tests failed." }} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<SettingsAlert run={{ id: 42, status: "DONE", error: STOPPED.error }} />)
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
    expect(await screen.findByText("Claude Code's settings changed on this computer during this mission: enabledPlugins, permissions.")).toBeInTheDocument()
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
    expect(await screen.findByText("Claude Code's policy in the Windows registry changed on this computer during this mission.")).toBeInTheDocument()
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

describe("SettingsAlert : l'alerte d'une autre mission (R159, second tour de #571)", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
  })

  it("une carte plus ancienne que l'alerte ne propose rien : l'alerte d'une mission plus récente s'accepte de la sienne", async () => {
    const gateHold = vi.fn().mockResolvedValue(HOLD)
    const SettingsAlert = await load(true, { gateHold, acceptSettings: vi.fn() })
    const { container } = render(<SettingsAlert run={{ ...STOPPED, id: 41 }} />)
    await waitFor(() => expect(gateHold).toHaveBeenCalled())
    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("une mission refusée parce que l'alerte d'une mission d'avant tient nomme celle-ci, et l'accepte", async () => {
    const runner = { gateHold: vi.fn().mockResolvedValue(HOLD), acceptSettings: vi.fn().mockResolvedValue({ ok: true, value: true }) }
    const SettingsAlert = await load(true, runner)
    const { container } = render(<SettingsAlert run={REFUSED} />)
    expect(await screen.findByText(
      "Claude Code's settings changed on this computer during an earlier mission on WEB-12: enabledPlugins, permissions.")).toBeInTheDocument()
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Accept my current settings" })))
    expect(runner.acceptSettings).toHaveBeenCalledOnce()
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it("une coque qui ne donne pas l'issue : « an earlier mission »", async () => {
    const SettingsAlert = await load(true, { gateHold: vi.fn().mockResolvedValue({ run: 42, keys: [], policy: true }), acceptSettings: vi.fn() })
    render(<SettingsAlert run={REFUSED} />)
    expect(await screen.findByText("Claude Code's policy in the Windows registry changed on this computer during an earlier mission."))
      .toBeInTheDocument()
  })
})

describe("SettingsAlert : l'alerte du compte, posée dans un autre travail (F1, troisième tour de #571)", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
  })

  /** L'alerte telle que la coque la donne, posée par le runner d'un autre profil : ni le numéro de sa mission, ni son issue. */
  const ELSEWHERE: DesktopGateHold = { run: null, issue: null, at: "2026-12-08T17:00:00.000Z", keys: ["enabledPlugins"], policy: false }

  it("la mission de ce travail qu'elle refuse la dit d'un autre travail, et l'accepte d'ici", async () => {
    const runner = { gateHold: vi.fn().mockResolvedValue(ELSEWHERE), acceptSettings: vi.fn().mockResolvedValue({ ok: true, value: true }) }
    const SettingsAlert = await load(true, runner)
    // Le numéro vient de la base de ce travail : il ne se compare pas à celui d'un autre, et ne cache rien.
    const { container } = render(<SettingsAlert run={{ ...REFUSED, id: 7, endedAt: "2026-12-08T17:05:00" }} />)
    expect(await screen.findByText("Claude Code's settings changed on this computer during a mission of other work: enabledPlugins."))
      .toBeInTheDocument()
    expect(screen.queryByText(/WEB-12|earlier mission/)).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Accept my current settings" })))
    expect(runner.acceptSettings).toHaveBeenCalledOnce()
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it("la carte d'une mission de ce travail finie avant qu'elle ne soit posée ne la propose pas", async () => {
    const gateHold = vi.fn().mockResolvedValue(ELSEWHERE)
    const SettingsAlert = await load(true, { gateHold, acceptSettings: vi.fn() })
    // Un numéro plus grand que celui de n'importe quelle mission d'ailleurs : c'est le moment qui compte, en UTC.
    const { container } = render(<SettingsAlert run={{ ...STOPPED, id: 99, endedAt: "2026-12-08T16:30:00" }} />)
    await waitFor(() => expect(gateHold).toHaveBeenCalled())
    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(screen.queryByRole("button")).toBeNull()
  })
})
