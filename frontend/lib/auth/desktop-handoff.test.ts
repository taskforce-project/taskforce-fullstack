import { afterEach, describe, expect, it, vi } from "vitest";

import {
  afterSignInPath,
  clearDesktopRequest,
  DESKTOP_SIGN_IN_PATH,
  pendingDesktopRequest,
  readDesktopRequest,
  saveDesktopRequest,
} from "./desktop-handoff";

const CHALLENGE = "c".repeat(43);
const REDIRECT = "http://127.0.0.1:47812/callback";

function params(values: Record<string, string>) {
  return new URLSearchParams(values);
}

describe("desktop-handoff", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  describe("readDesktopRequest", () => {
    it("reads what the app asked for", () => {
      expect(readDesktopRequest(params({ code_challenge: CHALLENGE, redirect_uri: REDIRECT, state: "state-1234" }), 5))
        .toEqual({ codeChallenge: CHALLENGE, redirectUri: REDIRECT, state: "state-1234", signUp: false, savedAt: 5 });
    });

    it("notes when the app asked to create an account", () => {
      const request = readDesktopRequest(params({ code_challenge: CHALLENGE, redirect_uri: REDIRECT, state: "state-1234", signup: "1" }));

      expect(request?.signUp).toBe(true);
    });

    it.each([
      ["a callback on another port", { code_challenge: CHALLENGE, redirect_uri: "http://127.0.0.1:8080/callback", state: "state-1234" }],
      ["a callback on another host", { code_challenge: CHALLENGE, redirect_uri: "http://evil.example/callback", state: "state-1234" }],
      ["a short challenge", { code_challenge: "abc", redirect_uri: REDIRECT, state: "state-1234" }],
      ["a strange state", { code_challenge: CHALLENGE, redirect_uri: REDIRECT, state: "a b" }],
      ["nothing", {}],
    ])("refuses %s", (_case, values) => {
      expect(readDesktopRequest(params(values as Record<string, string>))).toBeNull();
    });
  });

  describe("pending request", () => {
    const request = { codeChallenge: CHALLENGE, redirectUri: REDIRECT, state: "state-1234", signUp: false, savedAt: 1_000 };

    it("waits in the tab while the person signs in", () => {
      saveDesktopRequest(request);

      expect(pendingDesktopRequest(2_000)).toEqual(request);
    });

    it("sends the sign-in back to the app's agreement page", () => {
      saveDesktopRequest({ ...request, savedAt: Date.now() });

      expect(afterSignInPath("/onboarding")).toBe(DESKTOP_SIGN_IN_PATH);
    });

    it("forgets a request older than thirty minutes", () => {
      saveDesktopRequest(request);

      expect(pendingDesktopRequest(request.savedAt + 30 * 60_000)).toBeNull();
      expect(sessionStorage.getItem("tf.desktopSignIn")).toBeNull();
    });

    it("forgets a tampered request", () => {
      sessionStorage.setItem("tf.desktopSignIn", JSON.stringify({ ...request, redirectUri: "http://evil.example/callback" }));

      expect(pendingDesktopRequest(2_000)).toBeNull();
    });

    it("ignores unreadable storage", () => {
      sessionStorage.setItem("tf.desktopSignIn", "{not json");

      expect(pendingDesktopRequest(2_000)).toBeNull();
      expect(afterSignInPath("/")).toBe("/");
    });

    it("clears the request once used", () => {
      saveDesktopRequest(request);
      clearDesktopRequest();

      expect(pendingDesktopRequest(2_000)).toBeNull();
    });

    it("keeps going when the storage is unavailable", () => {
      const blocked = () => { throw new Error("blocked"); };
      vi.stubGlobal("sessionStorage", { setItem: blocked, getItem: blocked, removeItem: blocked });

      expect(() => saveDesktopRequest(request)).not.toThrow();
      expect(pendingDesktopRequest(2_000)).toBeNull();
      expect(() => clearDesktopRequest()).not.toThrow();
    });
  });

  describe("in the account-only build of the online service", () => {
    afterEach(() => vi.unstubAllEnvs());

    /** `ACCOUNT_ONLY` est figé au chargement : le module est rechargé avec le drapeau du build. */
    async function load() {
      vi.stubEnv("NEXT_PUBLIC_ACCOUNT_ONLY", "true");
      vi.resetModules();
      return import("./desktop-handoff");
    }

    it("lands every sign-in on the account page, never on the onboarding nor the home of a workspace", async () => {
      const handoff = await load();

      expect(handoff.afterSignInPath("/")).toBe("/account");
      expect(handoff.afterSignInPath("/onboarding")).toBe("/account");
    });

    it("still sends a sign-in the desktop app asked for back to the app's agreement page", async () => {
      const handoff = await load();
      handoff.saveDesktopRequest({ codeChallenge: CHALLENGE, redirectUri: REDIRECT, state: "state-123", signUp: false, savedAt: Date.now() });

      expect(handoff.afterSignInPath("/")).toBe(DESKTOP_SIGN_IN_PATH);
    });
  });
});
