import { afterEach, describe, expect, it, vi } from "vitest";

import type { DesktopGateHold } from "../desktop";

/** `IS_DESKTOP` est figé au chargement (comme au build) : chaque cas recharge le store avec son environnement. */
async function loadStore(flag: string | undefined = "true") {
  if (flag !== undefined) vi.stubEnv("NEXT_PUBLIC_DESKTOP", flag);
  vi.resetModules();
  return import("./desktop-runner-store");
}

const HOLD: DesktopGateHold = { run: 42, keys: ["enabledPlugins", "permissions"], policy: false };

/** Pont de la coque, tel que `desktop/src/preload.ts` l'expose : seuls les canaux de l'alerte servent ici. */
function installBridge(runner?: { gateHold: ReturnType<typeof vi.fn>; acceptSettings: ReturnType<typeof vi.fn> }) {
  (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = runner ? { runner } : {};
  return runner;
}

describe("useDesktopRunnerStore (N1, revue de #571)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop;
  });

  it("hors de l'app desktop, ou avec une coque plus ancienne : rien, et l'écran montre la commande", async () => {
    let store = await loadStore("false");
    expect(store.acceptsInApp()).toBe(false);
    expect(await store.useDesktopRunnerStore.getState().fetchHold()).toBeNull();
    expect(await store.useDesktopRunnerStore.getState().acceptSettings()).toBe(false);
    installBridge();
    store = await loadStore();
    expect(store.acceptsInApp()).toBe(false);
  });

  it("lit l'alerte qui tient, ou l'absence d'alerte", async () => {
    const bridge = installBridge({ gateHold: vi.fn().mockResolvedValueOnce(HOLD).mockResolvedValueOnce(null), acceptSettings: vi.fn() });
    const { acceptsInApp, useDesktopRunnerStore } = await loadStore();
    expect(acceptsInApp()).toBe(true);
    expect(await useDesktopRunnerStore.getState().fetchHold()).toEqual(HOLD);
    expect(useDesktopRunnerStore.getState()).toMatchObject({ hold: HOLD, checked: true });
    expect(await useDesktopRunnerStore.getState().fetchHold()).toBeNull();
    expect(useDesktopRunnerStore.getState().hold).toBeNull();
    expect(bridge?.gateHold).toHaveBeenCalledTimes(2);
  });

  it("une coque qui ne répond pas : rien à accepter", async () => {
    installBridge({ gateHold: vi.fn().mockRejectedValue(new Error("gone")), acceptSettings: vi.fn() });
    const { useDesktopRunnerStore } = await loadStore();
    expect(await useDesktopRunnerStore.getState().fetchHold()).toBeNull();
    expect(useDesktopRunnerStore.getState().checked).toBe(true);
  });

  it("accepter lève l'alerte", async () => {
    installBridge({ gateHold: vi.fn().mockResolvedValue(HOLD), acceptSettings: vi.fn().mockResolvedValue({ ok: true, value: true }) });
    const { useDesktopRunnerStore } = await loadStore();
    await useDesktopRunnerStore.getState().fetchHold();
    expect(await useDesktopRunnerStore.getState().acceptSettings()).toBe(true);
    expect(useDesktopRunnerStore.getState()).toMatchObject({ hold: null, accepting: false, error: null });
  });

  it("un refus de la coque, une alerte qui tient encore, ou une coque qui ne répond pas : faux, avec le message", async () => {
    const acceptSettings = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: "TaskForce is still starting. Try again in a moment." })
      .mockResolvedValueOnce({ ok: true, value: false })
      .mockRejectedValueOnce(new Error("gone"));
    installBridge({ gateHold: vi.fn().mockResolvedValue(HOLD), acceptSettings });
    const { useDesktopRunnerStore } = await loadStore();
    expect(await useDesktopRunnerStore.getState().acceptSettings()).toBe(false);
    expect(useDesktopRunnerStore.getState().error).toBe("TaskForce is still starting. Try again in a moment.");
    expect(await useDesktopRunnerStore.getState().acceptSettings()).toBe(false);
    expect(useDesktopRunnerStore.getState().error).toBe("Your settings weren't accepted. Please try again.");
    expect(await useDesktopRunnerStore.getState().acceptSettings()).toBe(false);
    expect(useDesktopRunnerStore.getState()).toMatchObject({ accepting: false, error: "Your settings weren't accepted. Please try again." });
  });
});
