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

/** Le temps monotone et les minuteurs avancent ensemble, seconde par seconde : chaque relecture lit l'heure où elle part. */
async function pass(time: { now: number }, ms: number) {
  for (let left = ms; left > 0; left -= 1_000) {
    time.now += 1_000
    await vi.advanceTimersByTimeAsync(1_000)
  }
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

/** La coque simulée : la page de paiement et le portail s'ouvrent (ou non), la licence se relit à la demande. */
function shellWithBilling(answer: { ok: true } | { ok: false; error: string; refusal?: string } = { ok: true }) {
  const billing = {
    checkout: vi.fn().mockResolvedValue(answer),
    portal: vi.fn().mockResolvedValue(answer),
    refreshLicense: vi.fn().mockResolvedValue(undefined),
  }
  vi.stubGlobal("taskforceDesktop", { billing })
  return billing
}

const TRIAL = { ...ACTIVE, plan: "TRIAL" as const, role: "OWNER" as const, endsAt: "2027-01-20T00:00:00" }
const PAID = { ...ACTIVE, role: "OWNER" as const, renewsAt: "2027-01-31T00:00:00" }

describe("the seat prices, read through the shell", () => {
  beforeEach(() => keepStorage())
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("reads them once a launch, and again after an answer without them", async () => {
    const prices = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ currency: "eur", monthly: 1200, yearly: 12000, vat: null })
    vi.stubGlobal("taskforceDesktop", { billing: { prices } })
    const { store } = await loadStore()
    expect(store.getState().pricesRead).toBe(false)

    expect(await store.getState().loadPrices()).toBeNull()
    expect(store.getState().pricesRead).toBe(true)
    const read = { currency: "eur", monthly: 1200, yearly: 12000, vat: null }
    expect(await store.getState().loadPrices()).toEqual(read)
    expect(await store.getState().loadPrices()).toEqual(read)
    expect(prices).toHaveBeenCalledTimes(2)
    expect(store.getState().prices).toEqual(read)
  })

  it("has none from a shell that does not give them, or fails to", async () => {
    vi.stubGlobal("taskforceDesktop", { billing: {} })
    let { store } = await loadStore()
    expect(await store.getState().loadPrices()).toBeNull()
    expect(store.getState().pricesRead).toBe(true)

    vi.stubGlobal("taskforceDesktop", { billing: { prices: vi.fn().mockRejectedValue(new Error("no handler")) } })
    ;({ store } = await loadStore())
    expect(await store.getState().loadPrices()).toBeNull()
    expect(store.getState().pricesRead).toBe(true)
  })
})

describe("paying for the team from the desktop app", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    keepStorage()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("opens the payment page, then reads the license again until the paid team's arrives", async () => {
    vi.useFakeTimers()
    const billing = shellWithBilling()
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_POLL_MS } = await import("./license-store")
    expect(PAYMENT_POLL_MS).toBe(30_000)
    getLicenseStatus.mockResolvedValueOnce(TRIAL).mockResolvedValueOnce(PAID)
    store.getState().viewPayment(true)

    expect(await store.getState().checkout({ interval: "YEAR", seats: 3 })).toBe(true)
    expect(billing.checkout).toHaveBeenCalledWith({ interval: "YEAR", seats: 3 })
    expect(store.getState().payment).toBe("waiting")
    expect(billing.refreshLicense).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    expect(store.getState().payment).toBe("waiting")

    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)
    expect(store.getState().payment).toBe("received")
    expect(store.getState().status).toEqual(PAID)

    // Reçue, l'attente s'arrête : plus aucune relecture.
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS * 3)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)
  })

  it("stops waiting after a quarter of an hour, and checks again on demand", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    const billing = shellWithBilling()
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_POLL_MS, PAYMENT_WAIT_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    store.getState().viewPayment(true)

    await store.getState().checkout({ interval: "MONTH", seats: 2 })
    for (let waited = 0; waited < PAYMENT_WAIT_MS; waited += PAYMENT_POLL_MS) {
      time.now += PAYMENT_POLL_MS
      await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    }
    expect(store.getState().payment).toBe("late")
    const reads = billing.refreshLicense.mock.calls.length
    // Le dialogue ouvert tout du long : une relecture toutes les 30 secondes, la dernière tombant sur la fin.
    expect(reads).toBe(PAYMENT_WAIT_MS / PAYMENT_POLL_MS - 1)
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS * 3)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(reads)

    expect(await store.getState().checkPayment()).toBe(false)
    expect(store.getState().payment).toBe("late")
    getLicenseStatus.mockResolvedValue(PAID)
    expect(await store.getState().checkPayment()).toBe(true)
    expect(store.getState().payment).toBe("received")
    expect(store.getState().checking).toBe(false)
  })

  it("keeps reading the license when the shell could not, and says why a page did not open", async () => {
    vi.useFakeTimers()
    const billing = shellWithBilling()
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_POLL_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(PAID)
    billing.refreshLicense.mockRejectedValueOnce(new Error("offline"))
    store.getState().viewPayment(true)

    await store.getState().checkout({ interval: "MONTH", seats: 2 })
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    expect(store.getState().payment).toBe("received")

    billing.checkout.mockResolvedValueOnce({ ok: false, error: "The team has 3 people: choose 3 seats or more.",
      refusal: "TOO_FEW_SEATS" })
    store.getState().resetBilling()
    expect(await store.getState().checkout({ interval: "MONTH", seats: 2 })).toBe(false)
    expect(store.getState().billingError).toBe("The team has 3 people: choose 3 seats or more.")
    expect(store.getState().billingRefusal).toBe("TOO_FEW_SEATS")
    expect(store.getState().payment).toBe("idle")

    billing.checkout.mockRejectedValueOnce(new Error("no handler"))
    expect(await store.getState().checkout({ interval: "MONTH", seats: 2 })).toBe(false)
    expect(store.getState().billingError).toBe("The payment page didn't open. Try again in a moment.")
    expect(store.getState().billingRefusal).toBeNull()
    expect(store.getState().opening).toBe(false)

    // Le portail est la page de l'abonnement : son échec ne parle pas de paiement.
    billing.portal.mockRejectedValueOnce(new Error("no handler"))
    expect(await store.getState().openPortal()).toBe(false)
    expect(store.getState().billingError).toBe("The subscription page didn't open. Try again in a moment.")
  })

  it("stops waiting when the person starts again, and reads nothing more on its own", async () => {
    vi.useFakeTimers()
    const billing = shellWithBilling()
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_POLL_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    store.getState().viewPayment(true)
    await store.getState().checkout({ interval: "MONTH", seats: 2 })

    store.getState().abandonPayment()

    expect(store.getState().payment).toBe("idle")
    await vi.advanceTimersByTimeAsync(3 * PAYMENT_POLL_MS)
    expect(billing.refreshLicense).not.toHaveBeenCalled()
    store.getState().viewPayment(false)
  })

  it("waits for a payment already made instead of opening a second page, and reads the license as the wait does", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    const billing = shellWithBilling({ ok: false, error: "Your payment went through", refusal: "PAYMENT_PENDING" })
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_POLL_MS, PAYMENT_WAIT_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    const stop = store.getState().watch()
    store.getState().viewPayment(true)

    expect(await store.getState().checkout({ interval: "MONTH", seats: 2 })).toBe(false)
    expect(store.getState().payment).toBe("confirming")
    expect(store.getState().billingError).toBeNull()
    expect(store.getState().opening).toBe(false)
    // Le dialogue promet le plan dès que Stripe confirme : la licence se relit d'elle-même, toutes les 30 secondes.
    time.now += PAYMENT_POLL_MS
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    // Fermé, plus rien d'elle-même ; le retour sur la fenêtre relit, comme pendant l'attente.
    store.getState().viewPayment(false)
    time.now += 60_000
    await vi.advanceTimersByTimeAsync(60_000)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event("focus"))
    await vi.waitFor(() => expect(billing.refreshLicense).toHaveBeenCalledTimes(2))
    // Le quart d'heure passé, plus rien d'elle-même, dialogue ouvert compris ; la vue dit que la confirmation tarde, et
    // « Check again » relit.
    time.now += PAYMENT_WAIT_MS
    store.getState().viewPayment(true)
    await vi.advanceTimersByTimeAsync(2 * PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)
    expect(store.getState().payment).toBe("unconfirmed")
    stop()

    expect(await store.getState().checkPayment()).toBe(false)
    expect(store.getState().payment).toBe("unconfirmed")
    getLicenseStatus.mockResolvedValue(PAID)
    expect(await store.getState().checkPayment()).toBe(true)
    expect(store.getState().payment).toBe("received")
    store.getState().viewPayment(false)
  })

  it("counts the quarter of an hour of a payment already made from the refusal, not from the page opened before", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    const billing = shellWithBilling()
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_WAIT_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    store.getState().viewPayment(true)
    await store.getState().checkout({ interval: "MONTH", seats: 2 })

    // Dix minutes après la page ouverte, une seconde demande : la première est payée, le service n'en ouvre pas d'autre.
    await pass(time, 10 * 60_000)
    billing.checkout.mockResolvedValueOnce({ ok: false, error: "Your payment went through", refusal: "PAYMENT_PENDING" })
    expect(await store.getState().checkout({ interval: "MONTH", seats: 2 })).toBe(false)
    expect(store.getState().payment).toBe("confirming")
    // La licence se relit toutes les 30 secondes pendant le quart d'heure qui suit le refus, puis plus d'elle-même.
    const before = billing.refreshLicense.mock.calls.length
    await pass(time, PAYMENT_WAIT_MS - 60_000)
    expect(billing.refreshLicense.mock.calls.length - before).toBe(28)
    await pass(time, 2 * 60_000)
    expect(billing.refreshLicense.mock.calls.length - before).toBe(29)
    store.getState().viewPayment(false)
  })

  it("says the confirmation is late once the quarter of an hour is over, dialog open or not", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    const billing = shellWithBilling({ ok: false, error: "Your payment went through", refusal: "PAYMENT_PENDING" })
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_WAIT_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    const stop = store.getState().watch()
    store.getState().viewPayment(true)
    await store.getState().checkout({ interval: "MONTH", seats: 2 })

    // Le dialogue ouvert : la relecture qui tombe après le quart d'heure le dit, sans relire.
    await pass(time, PAYMENT_WAIT_MS - 30_000)
    expect(store.getState().payment).toBe("confirming")
    const read = billing.refreshLicense.mock.calls.length
    await pass(time, 30_000)
    expect(store.getState().payment).toBe("unconfirmed")
    expect(billing.refreshLicense).toHaveBeenCalledTimes(read)

    // Fermé pendant le quart d'heure, puis rouvert ou retrouvé après lui : la même vue, sans relire.
    for (const after of ["reopened", "back"] as const) {
      store.getState().viewPayment(false)
      billing.checkout.mockResolvedValueOnce({ ok: false, error: "Your payment went through", refusal: "PAYMENT_PENDING" })
      await store.getState().checkout({ interval: "MONTH", seats: 2 })
      time.now += PAYMENT_WAIT_MS
      if (after === "reopened") store.getState().viewPayment(true)
      else window.dispatchEvent(new Event("focus"))
      expect(store.getState().payment).toBe("unconfirmed")
      expect(billing.refreshLicense).toHaveBeenCalledTimes(read)
    }
    // Fermé de nouveau : le dialogue rouvert le redit, au lieu de reproposer de payer.
    store.getState().resetBilling()
    expect(store.getState().payment).toBe("unconfirmed")
    stop()
  })

  it("keeps a payment already made on screen when the dialog closes, for the quarter of an hour of its wait", async () => {
    const time = monotonicTime()
    shellWithBilling({ ok: false, error: "Your payment went through", refusal: "PAYMENT_PENDING" })
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_WAIT_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    await store.getState().checkout({ interval: "MONTH", seats: 2 })

    store.getState().resetBilling()
    expect(store.getState().payment).toBe("confirming")
    // Passé le quart d'heure, le dialogue repart du choix : le service refuse encore une page tant que le paiement attend.
    time.now += PAYMENT_WAIT_MS
    store.getState().resetBilling()
    expect(store.getState().payment).toBe("idle")
  })

  it("reads the license again on its own only while the dialog is open, every 30 seconds", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    const billing = shellWithBilling()
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_POLL_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    store.getState().viewPayment(true)
    await store.getState().checkout({ interval: "MONTH", seats: 2 })

    time.now += PAYMENT_POLL_MS
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)

    // Fermé : plus rien d'elle-même, même dix minutes.
    store.getState().viewPayment(false)
    time.now += 10 * 60_000
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    expect(store.getState().payment).toBe("waiting")

    // Rouvert : une relecture tout de suite, puis toutes les 30 secondes.
    store.getState().viewPayment(true)
    await vi.waitFor(() => expect(billing.refreshLicense).toHaveBeenCalledTimes(2))
    time.now += PAYMENT_POLL_MS
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(3)
    store.getState().viewPayment(false)
  })

  it("reads the license when the window comes back during the wait, once more soon after, for a quarter of an hour at most", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    const billing = shellWithBilling()
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_WAIT_MS, FOLLOW_UP_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    const stop = store.getState().watch()
    await store.getState().checkout({ interval: "MONTH", seats: 2 })

    // Le dialogue fermé : rien sans retour sur la fenêtre.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(billing.refreshLicense).not.toHaveBeenCalled()

    // La personne revient du navigateur : le focus, puis la page visible, font une seule relecture.
    time.now += 60_000
    window.dispatchEvent(new Event("focus"))
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.waitFor(() => expect(billing.refreshLicense).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    // Rien encore : le retour a pu précéder le paiement de peu. Une autre relecture suit, puis plus rien, dialogue fermé.
    time.now += FOLLOW_UP_MS
    await vi.advanceTimersByTimeAsync(FOLLOW_UP_MS - 1_000)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)
    time.now += 5 * 60_000
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)

    // Au-delà du quart d'heure, le retour dit le retard, sans relire.
    time.now += PAYMENT_WAIT_MS
    window.dispatchEvent(new Event("focus"))
    expect(store.getState().payment).toBe("late")
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)
    stop()
  })

  it("reads the license online at each return for a quarter of an hour after the customer portal opens", async () => {
    vi.useFakeTimers()
    const billing = shellWithBilling()
    const time = monotonicTime()
    const { store, getLicenseStatus } = await loadStore()
    const { FOLLOW_UP_MS, PAYMENT_BACK_GAP_MS, PORTAL_WATCH_MS } = await import("./license-store")
    const YEARLY = { ...PAID, renewsAt: "2027-12-31T00:00:00" }
    const CANCELLED = { ...YEARLY, renewsAt: null, endsAt: "2027-12-31T00:00:00" }
    getLicenseStatus.mockResolvedValue(PAID)
    const stop = store.getState().watch()
    await store.getState().load()

    window.dispatchEvent(new Event("focus"))
    expect(billing.refreshLicense).not.toHaveBeenCalled()

    await store.getState().openPortal()
    // Le premier retour arrive avant que Stripe ait prévenu le service : rien de nouveau, une autre relecture suit.
    time.now += 20_000
    window.dispatchEvent(new Event("focus"))
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.waitFor(() => expect(billing.refreshLicense).toHaveBeenCalledTimes(1))
    getLicenseStatus.mockResolvedValue(YEARLY)
    time.now += FOLLOW_UP_MS
    await vi.advanceTimersByTimeAsync(FOLLOW_UP_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)
    expect(store.getState().status).toEqual(YEARLY)
    // Arrivé : pas d'autre relecture d'elle-même, la carte n'étant pas à l'écran.
    time.now += 60_000
    await vi.advanceTimersByTimeAsync(60_000)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)

    // Retournée dans le portail pour résilier : le retour suivant relit encore, à cinq secondes au moins du précédent.
    getLicenseStatus.mockResolvedValue(CANCELLED)
    window.dispatchEvent(new Event("focus"))
    await vi.waitFor(() => expect(store.getState().status).toEqual(CANCELLED))
    expect(billing.refreshLicense).toHaveBeenCalledTimes(3)
    time.now += PAYMENT_BACK_GAP_MS - 1
    window.dispatchEvent(new Event("focus"))
    expect(billing.refreshLicense).toHaveBeenCalledTimes(3)
    // Le changement vu, pas de relecture de suite.
    time.now += FOLLOW_UP_MS
    await vi.advanceTimersByTimeAsync(FOLLOW_UP_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(3)

    // Le quart d'heure passé, le retour suit la règle d'avant : la licence du poste, une minute au moins après.
    time.now += PORTAL_WATCH_MS
    window.dispatchEvent(new Event("focus"))
    await vi.waitFor(() => expect(getLicenseStatus).toHaveBeenCalledTimes(5))
    expect(billing.refreshLicense).toHaveBeenCalledTimes(3)
    stop()
  })

  it("reads the license online every 30 seconds while the plan card is on screen, for a quarter of an hour after the portal", async () => {
    vi.useFakeTimers()
    const billing = shellWithBilling()
    const time = monotonicTime()
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_POLL_MS, PORTAL_WATCH_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(PAID)
    store.getState().viewPlan(true)
    // Sans portail ouvert, la carte ne relit rien d'elle-même.
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS * 2)
    expect(billing.refreshLicense).not.toHaveBeenCalled()

    await store.getState().openPortal()
    time.now += PAYMENT_POLL_MS
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    time.now += PAYMENT_POLL_MS
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)

    // La carte quitte l'écran : plus rien ; revenue, une relecture tout de suite, puis au rythme.
    store.getState().viewPlan(false)
    time.now += PAYMENT_POLL_MS * 4
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS * 4)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)
    store.getState().viewPlan(true)
    await vi.waitFor(() => expect(billing.refreshLicense).toHaveBeenCalledTimes(3))

    // Jusqu'au quart d'heure, pas au-delà : une relecture par demi-minute au plus, deux demandes au service chacune.
    for (let waited = PAYMENT_POLL_MS * 6; waited < PORTAL_WATCH_MS + PAYMENT_POLL_MS * 4; waited += PAYMENT_POLL_MS) {
      time.now += PAYMENT_POLL_MS
      await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    }
    const reads = billing.refreshLicense.mock.calls.length
    expect(reads).toBeLessThanOrEqual(PORTAL_WATCH_MS / PAYMENT_POLL_MS)
    time.now += PAYMENT_POLL_MS * 4
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS * 4)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(reads)
    store.getState().viewPlan(false)
  })

  it("checks the plan on demand, and keeps quiet when the service asks to wait during the reads on its own", async () => {
    vi.useFakeTimers()
    const billing = shellWithBilling()
    const time = monotonicTime()
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_POLL_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(PAID)
    await store.getState().load()

    billing.refreshLicense.mockResolvedValue("renewed")
    expect(await store.getState().checkPlan()).toBe("current")
    billing.refreshLicense.mockResolvedValue("offline")
    expect(await store.getState().checkPlan()).toBe("unreachable")
    billing.refreshLicense.mockRejectedValueOnce(new Error("no handler"))
    expect(await store.getState().checkPlan()).toBe("unreachable")
    // La coque a relu, mais le backend local n'a pas rendu l'offre : elle n'est pas lue.
    billing.refreshLicense.mockResolvedValue("renewed")
    getLicenseStatus.mockRejectedValueOnce(new Error("local backend down"))
    expect(await store.getState().checkPlan()).toBe("unreachable")
    billing.refreshLicense.mockResolvedValue("limited")
    expect(await store.getState().checkPlan()).toBe("limited")

    // D'elles-mêmes, après le portail : refusées pour trop de demandes, elles ne changent rien et ne disent rien.
    store.getState().viewPlan(true)
    await store.getState().openPortal()
    time.now += PAYMENT_POLL_MS
    await vi.advanceTimersByTimeAsync(PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(6)
    expect(store.getState().status).toEqual(PAID)
    expect(store.getState().failed).toBe(false)
    expect(store.getState().billingError).toBeNull()
    expect(store.getState().checking).toBe(false)
    store.getState().viewPlan(false)
  })

  it("reads the plan online when a Stripe page's button brings the app back, five seconds apart at least", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    let returned: (() => void) | null = null
    const stopReturn = vi.fn()
    const billing = {
      checkout: vi.fn().mockResolvedValue({ ok: true }),
      portal: vi.fn().mockResolvedValue({ ok: true }),
      refreshLicense: vi.fn().mockResolvedValue("renewed"),
    }
    vi.stubGlobal("taskforceDesktop", { billing, onBillingReturn: (callback: () => void) => ((returned = callback), stopReturn) })
    const { store, getLicenseStatus } = await loadStore()
    const { FOLLOW_UP_MS, PAYMENT_BACK_GAP_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    const stop = store.getState().watch()
    await store.getState().load()

    // Après le paiement, la page de Stripe ramène l'app : la relecture trouve l'équipe payée.
    await store.getState().checkout({ interval: "MONTH", seats: 2 })
    getLicenseStatus.mockResolvedValue(PAID)
    returned?.()
    await vi.waitFor(() => expect(store.getState().payment).toBe("received"))
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)

    // Le même lien suivi aussitôt : pas de seconde relecture ; cinq secondes après, si, et une autre de suite si rien.
    store.getState().resetBilling()
    returned?.()
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    time.now += PAYMENT_BACK_GAP_MS
    returned?.()
    await vi.waitFor(() => expect(billing.refreshLicense).toHaveBeenCalledTimes(2))
    time.now += FOLLOW_UP_MS
    await vi.advanceTimersByTimeAsync(FOLLOW_UP_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(3)

    stop()
    expect(stopReturn).toHaveBeenCalled()
  })

  it("opens the customer portal, and says why it did not", async () => {
    const billing = shellWithBilling()
    const { store } = await loadStore()

    expect(await store.getState().openPortal()).toBe(true)
    expect(billing.portal).toHaveBeenCalledTimes(1)
    expect(store.getState().billingError).toBeNull()

    billing.portal.mockResolvedValueOnce({ ok: false, error: "This team has no subscription to manage." })
    expect(await store.getState().openPortal()).toBe(false)
    expect(store.getState().billingError).toBe("This team has no subscription to manage.")
    expect(store.getState().opening).toBe(false)
  })

  it("keeps one read every 30 seconds during the wait, however many times the window comes back", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    const billing = shellWithBilling()
    const at: number[] = []
    billing.refreshLicense.mockImplementation(async () => void at.push(time.now))
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_BACK_GAP_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    const stop = store.getState().watch()
    store.getState().viewPayment(true)
    await store.getState().checkout({ interval: "MONTH", seats: 2 })

    // Quatre allers et retours rapides avec le navigateur, chacun après l'écart de cinq secondes.
    for (let back = 0; back < 4; back++) {
      await pass(time, 2 * PAYMENT_BACK_GAP_MS)
      window.dispatchEvent(new Event("focus"))
    }
    // La minute suivante : la relecture de suite du dernier retour, puis une toutes les 30 secondes, jamais deux à la fois.
    const before = at.length
    await pass(time, 60_000)
    expect(at.length - before).toBe(2)
    expect(new Set(at).size).toBe(at.length)
    store.getState().viewPayment(false)
    stop()
  })

  it("keeps one read every 30 seconds after the portal, however many times the window comes back", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    const billing = shellWithBilling()
    const at: number[] = []
    billing.refreshLicense.mockImplementation(async () => void at.push(time.now))
    const { store, getLicenseStatus } = await loadStore()
    const { PAYMENT_BACK_GAP_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(PAID)
    const stop = store.getState().watch()
    await store.getState().load()
    store.getState().viewPlan(true)
    await store.getState().openPortal()

    for (let back = 0; back < 4; back++) {
      await pass(time, 2 * PAYMENT_BACK_GAP_MS)
      window.dispatchEvent(new Event("focus"))
    }
    const before = at.length
    await pass(time, 60_000)
    expect(at.length - before).toBe(2)
    expect(new Set(at).size).toBe(at.length)
    store.getState().viewPlan(false)
    stop()
  })

  it("lets a read already on its way answer a return to the window and a check on demand, instead of starting another", async () => {
    vi.useFakeTimers()
    const time = monotonicTime()
    const billing = shellWithBilling()
    let answer: () => void = () => {}
    const { store, getLicenseStatus } = await loadStore()
    const { FOLLOW_UP_MS, PAYMENT_BACK_GAP_MS, PAYMENT_POLL_MS } = await import("./license-store")
    getLicenseStatus.mockResolvedValue(TRIAL)
    const stop = store.getState().watch()
    store.getState().viewPayment(true)
    await store.getState().checkout({ interval: "MONTH", seats: 2 })

    // La relecture des 30 secondes part, et le service tarde à répondre.
    billing.refreshLicense.mockImplementationOnce(() => new Promise<void>((resolve) => (answer = resolve)))
    await pass(time, PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)
    // La personne revient, bien après l'écart de cinq secondes, puis demande « Check again » : rien ne part en plus.
    await pass(time, 2 * PAYMENT_BACK_GAP_MS)
    window.dispatchEvent(new Event("focus"))
    const checked = store.getState().checkPayment()
    expect(billing.refreshLicense).toHaveBeenCalledTimes(1)

    // La réponse vaut pour les trois ; le retour en demande une autre de suite, puis le rythme reprend, seul.
    answer()
    expect(await checked).toBe(false)
    await pass(time, FOLLOW_UP_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(2)
    await pass(time, PAYMENT_POLL_MS)
    expect(billing.refreshLicense).toHaveBeenCalledTimes(3)
    store.getState().viewPayment(false)
    stop()
  })

  it("asks one page at a time, and keeps the wait when the dialog closes during it", async () => {
    vi.useFakeTimers()
    const billing = shellWithBilling()
    let opened: (value: { ok: true }) => void = () => {}
    billing.checkout.mockReturnValueOnce(new Promise((resolve) => (opened = resolve)))
    const { store } = await loadStore()

    const first = store.getState().checkout({ interval: "MONTH", seats: 2 })
    expect(store.getState().opening).toBe(true)
    expect(await store.getState().checkout({ interval: "MONTH", seats: 2 })).toBe(false)
    expect(await store.getState().openPortal()).toBe(false)
    opened({ ok: true })
    expect(await first).toBe(true)
    expect(billing.checkout).toHaveBeenCalledTimes(1)

    store.getState().resetBilling()
    expect(store.getState().payment).toBe("waiting")
  })

  it("does nothing outside the desktop app, or with a shell that cannot pay", async () => {
    vi.stubGlobal("taskforceDesktop", {})
    const { store } = await loadStore()

    expect(await store.getState().checkout({ interval: "MONTH", seats: 2 })).toBe(false)
    expect(store.getState().billingError).toBe("Only available in the TaskForce desktop app")
    expect(await store.getState().openPortal()).toBe(false)
    expect(await store.getState().checkPayment()).toBe(false)
  })
})
