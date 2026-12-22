import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../api/license-service", () => ({ getLicenseStatus: vi.fn() }))

/** `IS_DESKTOP` est figé au chargement (comme au build) : chaque cas recharge le store avec son environnement. */
async function loadStore(flag = "true") {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", flag)
  vi.resetModules()
  const service = await import("../api/license-service")
  const { useLicenseStore } = await import("./license-store")
  return { store: useLicenseStore, getLicenseStatus: vi.mocked(service.getLicenseStatus) }
}

const ACTIVE = { state: "ACTIVE" as const, plan: "TEAM" as const, organization: "Analytical Engines", role: "MEMBER" as const,
  seats: 5, expiresAt: "2027-01-06T10:00:00", endsAt: null, graceUntil: null }

describe("useLicenseStore", () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.unstubAllEnvs())

  it("reads the license of this computer from the local backend", async () => {
    const { store, getLicenseStatus } = await loadStore()
    getLicenseStatus.mockResolvedValue(ACTIVE)

    expect(await store.getState().load()).toEqual(ACTIVE)
    expect(store.getState().status).toEqual(ACTIVE)
  })

  it("reads nothing outside the desktop app", async () => {
    const { store, getLicenseStatus } = await loadStore("false")

    expect(await store.getState().load()).toBeNull()
    expect(getLicenseStatus).not.toHaveBeenCalled()
  })

  it("does not throw when the backend cannot say", async () => {
    const { store, getLicenseStatus } = await loadStore()
    getLicenseStatus.mockRejectedValue(new Error("offline"))

    expect(await store.getState().load()).toBeNull()
    expect(store.getState().status).toBeNull()
  })

  it("reads the license again when the shell has renewed it, and when the window comes back", async () => {
    let changed: (() => void) | null = null
    const stopShell = vi.fn()
    vi.stubGlobal("taskforceDesktop", { onLicenseChanged: (callback: () => void) => ((changed = callback), stopShell) })
    const { store, getLicenseStatus } = await loadStore()
    getLicenseStatus.mockResolvedValue(ACTIVE)

    const stop = store.getState().watch()
    changed?.()
    window.dispatchEvent(new Event("focus"))
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.waitFor(() => expect(getLicenseStatus).toHaveBeenCalledTimes(3))

    stop()
    expect(stopShell).toHaveBeenCalled()
    window.dispatchEvent(new Event("focus"))
    document.dispatchEvent(new Event("visibilitychange"))
    expect(getLicenseStatus).toHaveBeenCalledTimes(3)
    vi.unstubAllGlobals()
  })

  it("watches nothing outside the desktop app, nor with a shell from before the daily renewal", async () => {
    const outside = await loadStore("false")
    outside.store.getState().watch()()
    window.dispatchEvent(new Event("focus"))
    expect(outside.getLicenseStatus).not.toHaveBeenCalled()

    vi.stubGlobal("taskforceDesktop", {})
    const older = await loadStore()
    older.getLicenseStatus.mockResolvedValue(ACTIVE)
    const stop = older.store.getState().watch()
    window.dispatchEvent(new Event("focus"))
    await vi.waitFor(() => expect(older.getLicenseStatus).toHaveBeenCalledTimes(1))
    stop()
    vi.unstubAllGlobals()
  })

  it("closes the notice for this session of the app", async () => {
    const { store } = await loadStore()

    store.getState().dismissNotice()

    expect(store.getState().noticeDismissed).toBe(true)
  })
})
