import { afterEach, describe, expect, it, vi } from "vitest";

/** `IS_DESKTOP` est figé au chargement (comme au build) : chaque cas recharge le store avec son environnement. */
async function loadStore(flag: string | undefined = "true") {
  if (flag !== undefined) vi.stubEnv("NEXT_PUBLIC_DESKTOP", flag);
  vi.resetModules();
  return (await import("./desktop-account-store")).useDesktopAccountStore;
}

/** Pont de la coque, tel que `desktop/src/preload.ts` l'expose : seul le compte sert ici. */
function installBridge(extra: Record<string, unknown> = {}) {
  const bridge = {
    email: "",
    signedIn: false,
    account: vi.fn(),
    signIn: vi.fn(),
    ...extra,
  };
  (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = bridge;
  return bridge;
}

describe("useDesktopAccountStore", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop;
  });

  it("reads nothing and signs in nobody outside the desktop app", async () => {
    const bridge = installBridge();
    const store = await loadStore("false");

    expect(await store.getState().load()).toBeNull();
    expect(await store.getState().signIn(false)).toBe(false);
    expect(store.getState().error).toBe("Only available in the TaskForce desktop app");
    expect(bridge.account).not.toHaveBeenCalled();
    expect(bridge.signIn).not.toHaveBeenCalled();
  });

  it("reads the account of the moment from the shell", async () => {
    const bridge = installBridge({ signedIn: true });
    bridge.account.mockResolvedValue({ signedIn: false, email: "" });
    const store = await loadStore();

    expect(await store.getState().load()).toEqual({ signedIn: false, email: "" });
    expect(store.getState().account).toEqual({ signedIn: false, email: "" });
  });

  it("falls back on what the shell said at launch when it cannot say more", async () => {
    installBridge({ account: undefined, signedIn: true, email: "ada@example.com" });
    const store = await loadStore();

    expect(await store.getState().load()).toEqual({ signedIn: true, email: "ada@example.com" });
  });

  it("takes an older shell, which always had an account, as signed in", async () => {
    installBridge({ account: undefined, signedIn: undefined, email: "ada@example.com" });
    const store = await loadStore();

    expect(await store.getState().load()).toEqual({ signedIn: true, email: "ada@example.com" });
  });

  it("waits for the browser while signing in, then lets the app restart", async () => {
    const bridge = installBridge();
    let finish: (value: unknown) => void = () => undefined;
    bridge.signIn.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const store = await loadStore();

    const pending = store.getState().signIn(true);
    expect(store.getState().signingIn).toBe(true);
    finish({ ok: true });

    expect(await pending).toBe(true);
    expect(bridge.signIn).toHaveBeenCalledWith(true);
    expect(store.getState().error).toBeNull();
  });

  it("says why a sign-in didn't finish, and lets the person try again", async () => {
    const bridge = installBridge();
    bridge.signIn.mockResolvedValue({ ok: false, error: "Sign-in was cancelled. Try again when you're ready." });
    const store = await loadStore();

    expect(await store.getState().signIn(false)).toBe(false);
    expect(store.getState().signingIn).toBe(false);
    expect(store.getState().error).toBe("Sign-in was cancelled. Try again when you're ready.");
  });

  it("does not throw when the shell fails", async () => {
    const bridge = installBridge();
    bridge.signIn.mockRejectedValue(new Error("IPC closed"));
    bridge.account.mockRejectedValue(new Error("IPC closed"));
    const store = await loadStore();

    expect(await store.getState().signIn(false)).toBe(false);
    expect(store.getState().error).toBe("Sign-in didn't finish. Try again.");
    expect(await store.getState().load()).toEqual({ signedIn: false, email: "" });
  });
});
