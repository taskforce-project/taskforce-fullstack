import { afterEach, describe, expect, it, vi } from "vitest";

/** `ACCOUNT_ONLY` est figé au chargement (comme au build) : chaque cas recharge le module avec son environnement. */
async function load(flag?: string) {
  if (flag !== undefined) vi.stubEnv("NEXT_PUBLIC_ACCOUNT_ONLY", flag);
  vi.resetModules();
  return import("./account-only");
}

describe("the account-only build of the online service", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is off in the web app and in the desktop app", async () => {
    expect((await load()).ACCOUNT_ONLY).toBe(false);
    expect((await load("false")).ACCOUNT_ONLY).toBe(false);
  });

  it("is on when the build says so", async () => {
    expect((await load("true")).ACCOUNT_ONLY).toBe(true);
  });

  it("serves the account page and nothing else behind the sign-in", async () => {
    const { isAccountPage, ACCOUNT_HOME } = await load("true");

    expect(ACCOUNT_HOME).toBe("/account");
    expect(isAccountPage("/account")).toBe(true);
    expect(isAccountPage("/account/devices")).toBe(true);
    expect(isAccountPage("/")).toBe(false);
    expect(isAccountPage("/acme/dashboard")).toBe(false);
    expect(isAccountPage("/accounting")).toBe(false);
    expect(isAccountPage(null)).toBe(false);
  });
});
