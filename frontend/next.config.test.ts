import { readFileSync } from "node:fs"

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

/** Les pages que l'app desktop n'a pas : un lien resté vers elles ramène à l'app. */
describe("the pages of the online service only", () => {
  afterEach(() => vi.unstubAllEnvs())

  async function redirected(): Promise<string[]> {
    vi.resetModules()
    const { default: config } = await import("./next.config")
    return ((await config.redirects?.()) ?? []).map(({ source }) => source)
  }

  it("sends the desktop app back home from Stripe's return pages, and serves them online", async () => {
    vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
    expect(await redirected()).toContain("/billing/:path*")

    vi.stubEnv("NEXT_PUBLIC_DESKTOP", "false")
    expect(await redirected()).not.toContain("/billing/:path*")
  })
})

/** Le numéro que l'app montre : celui du produit sur le web, celui de l'app installée dans l'app desktop. */
describe("the version the app shows", () => {
  afterEach(() => vi.unstubAllEnvs())

  const versionOf = (file: string): string => (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version

  async function shown(): Promise<string | undefined> {
    vi.resetModules()
    const { default: config } = await import("./next.config")
    return config.env?.NEXT_PUBLIC_APP_SEMVER
  }

  it("is the product's on the web", async () => {
    vi.stubEnv("NEXT_PUBLIC_DESKTOP", "false")
    expect(await shown()).toBe(versionOf("./product-version.json"))
  })

  it("is the installed app's in the desktop app, as its installer and its updates say", async () => {
    vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
    expect(await shown()).toBe(versionOf("../desktop/package.json"))
  })
})
