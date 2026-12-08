import { afterEach, describe, expect, it, vi } from "vitest";

/** `IS_DESKTOP` est figé au chargement (comme au build) : chaque cas recharge le store avec son environnement. */
async function loadStore(flag: string | undefined = "true") {
  if (flag !== undefined) vi.stubEnv("NEXT_PUBLIC_DESKTOP", flag);
  vi.resetModules();
  return (await import("./desktop-account-store")).useDesktopAccountStore;
}

/** Pont de la coque, tel que `desktop/src/preload.ts` l'expose : seuls le compte et les profils servent ici. */
function installBridge(extra: Record<string, unknown> = {}) {
  const bridge = {
    email: "",
    signedIn: false,
    account: vi.fn(),
    signIn: vi.fn(),
    answerSignIn: vi.fn(),
    profiles: vi.fn(),
    openProfile: vi.fn(),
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

  describe("work found on the computer (R159, B1, M1 and M3)", () => {
    const question = {
      kind: "unlinked" as const,
      email: "bob@example.com",
      workName: "Alice",
      workEmail: "",
      lastOpened: "2026-12-06T09:00:00.000Z",
    };

    it("asks the person before opening it, instead of restarting", async () => {
      const bridge = installBridge();
      bridge.signIn.mockResolvedValue({ ok: true, question });
      const store = await loadStore();

      expect(await store.getState().signIn(false)).toBe(true);
      expect(store.getState().question).toEqual(question);
      expect(store.getState().signingIn).toBe(false);
    });

    it("sends the person's answer, then lets the app restart", async () => {
      const bridge = installBridge();
      bridge.answerSignIn.mockResolvedValue({ ok: true });
      const store = await loadStore();
      store.setState({ question });

      expect(await store.getState().answer("separate")).toBe(true);
      expect(bridge.answerSignIn).toHaveBeenCalledWith("separate");
      expect(store.getState().question).toBeNull();
      expect(store.getState().signingIn).toBe(true);
    });

    it("changes nothing when the person gives up", async () => {
      const bridge = installBridge();
      bridge.answerSignIn.mockResolvedValue({ ok: true });
      const store = await loadStore();
      store.setState({ question });

      expect(await store.getState().answer("cancel")).toBe(true);
      expect(store.getState().question).toBeNull();
      expect(store.getState().signingIn).toBe(false);
    });

    it("says why an answer didn't go through", async () => {
      const bridge = installBridge();
      bridge.answerSignIn.mockResolvedValueOnce({ ok: false, error: "The sign-in expired. Try again." });
      bridge.answerSignIn.mockRejectedValueOnce(new Error("IPC closed"));
      const store = await loadStore();

      expect(await store.getState().answer("link")).toBe(false);
      expect(store.getState().error).toBe("The sign-in expired. Try again.");
      expect(store.getState().signingIn).toBe(false);
      expect(await store.getState().answer("link")).toBe(false);
      expect(store.getState().error).toBe("Sign-in didn't finish. Try again.");
    });

    it("cannot answer with an older shell", async () => {
      installBridge({ answerSignIn: undefined });
      const store = await loadStore();

      expect(await store.getState().answer("link")).toBe(false);
      expect(store.getState().error).toBe("Only available in the TaskForce desktop app");
    });
  });

  describe("the work of each person on the computer", () => {
    const profiles = {
      current: { id: "kc-bob", name: "Bob", email: "bob@example.com", lastOpened: "2026-12-07T09:00:00.000Z" },
      others: [{ id: "local-1", name: "Alice", email: "", lastOpened: "2026-12-06T09:00:00.000Z" }],
    };

    it("reads the profiles of the computer from the shell", async () => {
      const bridge = installBridge();
      bridge.profiles.mockResolvedValue(profiles);
      const store = await loadStore();

      expect(await store.getState().loadProfiles()).toEqual(profiles);
      expect(store.getState().profiles).toEqual(profiles);
    });

    it("reads none from an older shell, or a shell that fails", async () => {
      installBridge({ profiles: undefined });
      expect(await (await loadStore()).getState().loadProfiles()).toBeNull();

      const bridge = installBridge();
      bridge.profiles.mockRejectedValue(new Error("IPC closed"));
      const store = await loadStore();
      expect(await store.getState().loadProfiles()).toBeNull();
      expect(store.getState().profiles).toBeNull();
    });

    it("opens another person's work, then lets the app restart", async () => {
      const bridge = installBridge();
      bridge.openProfile.mockResolvedValue({ ok: true });
      const store = await loadStore();

      expect(await store.getState().openProfile("local-1")).toBe(true);
      expect(bridge.openProfile).toHaveBeenCalledWith("local-1");
      expect(store.getState().opening).toBe(true);
    });

    it("says why it couldn't open the work", async () => {
      const bridge = installBridge();
      bridge.openProfile.mockResolvedValueOnce({ ok: false, error: "This work is no longer on this computer." });
      bridge.openProfile.mockRejectedValueOnce(new Error("IPC closed"));
      const store = await loadStore();

      expect(await store.getState().openProfile("local-9")).toBe(false);
      expect(store.getState().openError).toBe("This work is no longer on this computer.");
      expect(store.getState().opening).toBe(false);
      expect(await store.getState().openProfile("local-9")).toBe(false);
      expect(store.getState().openError).toBe("TaskForce couldn't open that work. Try again.");
      expect(store.getState().error).toBeNull();
    });

    it("cannot open another work with an older shell", async () => {
      installBridge({ openProfile: undefined });
      const store = await loadStore();

      expect(await store.getState().openProfile("local-1")).toBe(false);
      expect(store.getState().openError).toBe("Only available in the TaskForce desktop app");
    });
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
