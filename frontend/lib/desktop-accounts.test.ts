import { afterEach, describe, expect, it, vi } from "vitest"

import type { DesktopBridge } from "./desktop"

/** Le pont de la coque, réduit à ce que l'interrupteur lit. */
const bridge = (accounts?: boolean) => ({ accounts }) as unknown as DesktopBridge

describe("online accounts in the desktop app", () => {
  afterEach(() => vi.unstubAllEnvs())

  /** `ACCOUNTS_BUILD` est figé au chargement, comme au build : chaque cas recharge le module avec son environnement. */
  async function load(flag?: string) {
    if (flag !== undefined) vi.stubEnv("NEXT_PUBLIC_ACCOUNTS", flag)
    vi.resetModules()
    return import("./desktop-accounts")
  }

  it("are off unless the build turns them on", async () => {
    expect((await load()).ACCOUNTS_BUILD).toBe(false)
    expect((await load("false")).ACCOUNTS_BUILD).toBe(false)
    expect((await load("1")).ACCOUNTS_BUILD).toBe(false)
    expect((await load("true")).ACCOUNTS_BUILD).toBe(true)
  })

  it("need both the build and the shell: one of them off, they stay off", async () => {
    const { desktopAccountsOn } = await load()
    expect(desktopAccountsOn(bridge(true), true)).toBe(true)
    expect(desktopAccountsOn(bridge(false), true)).toBe(false)
    // A shell from before the switch says nothing: off.
    expect(desktopAccountsOn(bridge(undefined), true)).toBe(false)
    expect(desktopAccountsOn(bridge(true), false)).toBe(false)
    // Outside the desktop app there is no shell.
    expect(desktopAccountsOn(null, true)).toBe(false)
  })

  it("read the build and the shell by default", async () => {
    vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
    const { desktopAccountsOn } = await load("true")
    ;(window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = { accounts: true }
    try {
      expect(desktopAccountsOn()).toBe(true)
    } finally {
      delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
    }
  })
})
