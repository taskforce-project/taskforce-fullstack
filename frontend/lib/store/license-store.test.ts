import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../api/license-service", () => ({ getLicenseStatus: vi.fn() }))

/** `IS_DESKTOP` est figé au chargement (comme au build) : chaque cas recharge le store avec son environnement. */
async function loadStore(flag = "true") {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", flag)
  vi.resetModules()
  const service = await import("../api/license-service")
  const { useLicenseStore, REREAD_AFTER_MS } = await import("./license-store")
  return { store: useLicenseStore, getLicenseStatus: vi.mocked(service.getLicenseStatus), REREAD_AFTER_MS }
}

/** Le temps monotone de la page, à la main. */
function monotonicTime() {
  const time = { now: 1_000 }
  vi.spyOn(performance, "now").mockImplementation(() => time.now)
  return time
}

/** Le stockage du navigateur, en mémoire : ce qu'un lancement y écrit, le suivant le relit (vitest.setup.ts n'en garde rien). */
const saved = new Map<string, string>()
function keepStorage() {
  saved.clear()
  vi.mocked(localStorage.getItem).mockImplementation((key: string) => saved.get(key) ?? null)
  vi.mocked(localStorage.setItem).mockImplementation((key: string, value: string) => void saved.set(key, value))
}

const ACTIVE = { state: "ACTIVE" as const, plan: "TEAM" as const, organization: "Analytical Engines", role: "MEMBER" as const,
  seats: 5, expiresAt: "2027-01-06T10:00:00", endsAt: null, graceUntil: null, renewsAt: null, paymentFailed: false }

describe("useLicenseStore", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    keepStorage()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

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
    // La carte le dit, d'une ligne, et le dit plus dès qu'une lecture réussit.
    expect(store.getState().failed).toBe(true)
    getLicenseStatus.mockResolvedValue(ACTIVE)
    await store.getState().load()
    expect(store.getState().failed).toBe(false)
  })

  it("reads the license again at once when the shell has renewed it, and when the window comes back after a minute", async () => {
    let changed: (() => void) | null = null
    const stopShell = vi.fn()
    vi.stubGlobal("taskforceDesktop", { onLicenseChanged: (callback: () => void) => ((changed = callback), stopShell) })
    const time = monotonicTime()
    const { store, getLicenseStatus, REREAD_AFTER_MS } = await loadStore()
    getLicenseStatus.mockResolvedValue(ACTIVE)

    const stop = store.getState().watch()
    await store.getState().load()
    // Alt+Tab, ou la fenêtre réduite puis rouverte, juste après la lecture : rien n'a pu changer, rien n'est relu.
    window.dispatchEvent(new Event("focus"))
    document.dispatchEvent(new Event("visibilitychange"))
    expect(getLicenseStatus).toHaveBeenCalledTimes(1)
    // La coque a renouvelé la licence : relue tout de suite.
    changed?.()
    await vi.waitFor(() => expect(getLicenseStatus).toHaveBeenCalledTimes(2))
    // Une minute après cette lecture, le retour sur la fenêtre relit.
    time.now += REREAD_AFTER_MS - 1
    window.dispatchEvent(new Event("focus"))
    expect(getLicenseStatus).toHaveBeenCalledTimes(2)
    time.now += 1
    window.dispatchEvent(new Event("focus"))
    await vi.waitFor(() => expect(getLicenseStatus).toHaveBeenCalledTimes(3))
    time.now += REREAD_AFTER_MS
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.waitFor(() => expect(getLicenseStatus).toHaveBeenCalledTimes(4))

    stop()
    expect(stopShell).toHaveBeenCalled()
    time.now += REREAD_AFTER_MS
    window.dispatchEvent(new Event("focus"))
    document.dispatchEvent(new Event("visibilitychange"))
    expect(getLicenseStatus).toHaveBeenCalledTimes(4)
  })

  it("reads a clock set back again at each return to the window: the person sets it right, then comes back", async () => {
    const time = monotonicTime()
    const { store, getLicenseStatus } = await loadStore()
    getLicenseStatus.mockResolvedValueOnce({ ...ACTIVE, state: "CLOCK" }).mockResolvedValue(ACTIVE)

    const stop = store.getState().watch()
    await store.getState().load()
    time.now += 5_000
    window.dispatchEvent(new Event("focus"))
    await vi.waitFor(() => expect(store.getState().status).toEqual(ACTIVE))
    // L'horloge remise à l'heure : une lecture par minute au plus, de nouveau.
    window.dispatchEvent(new Event("focus"))
    expect(getLicenseStatus).toHaveBeenCalledTimes(2)
    stop()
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
  })

  it("closes a notice without a deadline for this session of the app only", async () => {
    const { store } = await loadStore()

    store.getState().dismissNotice(null)

    expect(store.getState().noticeDismissed).toBe(true)
    expect(store.getState().dismissed).toEqual([])
    expect((await loadStore()).store.getState().noticeDismissed).toBe(false)
  })

  it("remembers a closed notice from one launch to the next, by its key, and the latest twenty only", async () => {
    const { store } = await loadStore()

    store.getState().dismissNotice("ENDING:2027-03-31T00:00:00:early")
    store.getState().dismissNotice("ENDING:2027-03-31T00:00:00:early")

    expect(store.getState().dismissed).toEqual(["ENDING:2027-03-31T00:00:00:early"])
    const next = (await loadStore()).store
    expect(next.getState().dismissed).toEqual(["ENDING:2027-03-31T00:00:00:early"])
    expect(next.getState().status).toBeNull()
    for (let i = 0; i < 25; i++) next.getState().dismissNotice(`EXPIRED:${i}`)
    expect(next.getState().dismissed).toHaveLength(20)
    expect(next.getState().dismissed.at(-1)).toBe("EXPIRED:24")
  })
})
