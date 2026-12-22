import { afterEach, describe, expect, it, vi } from "vitest"

async function contentSecurityPolicy(): Promise<string> {
  vi.resetModules()
  const { default: config } = await import("./next.config")
  const [everyPage] = (await config.headers?.()) ?? []
  return everyPage.headers.find(({ key }) => key === "Content-Security-Policy")?.value ?? ""
}

/** Ce que la politique de sécurité laisse charger, selon le build : les pages du compte n'ont aucune mesure d'audience. */
describe("the Content-Security-Policy", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("lets Cloudflare's audience script run in the web app", async () => {
    expect(await contentSecurityPolicy()).toContain("https://static.cloudflareinsights.com")
  })

  it("refuses it on the account pages, and keeps the sign-up's robot check", async () => {
    vi.stubEnv("NEXT_PUBLIC_ACCOUNT_ONLY", "true")
    const policy = await contentSecurityPolicy()

    expect(policy).not.toContain("cloudflareinsights")
    expect(policy).toMatch(/script-src [^;]*https:\/\/challenges\.cloudflare\.com/)
  })
})
