import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { PREFERENCES_KEY, REDUCED_MOTION_SCRIPT } from "./first-paint"

const read = (path: string) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", path), "utf8").replaceAll("\r\n", "\n")
const root = document.documentElement
/** Le script, comme le navigateur le joue en tête de page. */
const play = () => new Function(REDUCED_MOTION_SCRIPT)()

/** Le mouvement réduit, gardé après un redémarrage et tenu avant le premier affichage. */
describe("reduced motion from the first paint", () => {
  // Un vrai stockage : celui des essais (`vitest.setup`) ne garde rien.
  const kept = new Map<string, string>()
  beforeEach(() => {
    vi.mocked(localStorage.getItem).mockImplementation((key) => kept.get(key) ?? null)
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => { kept.set(key, value) })
  })
  afterEach(() => {
    kept.clear()
    vi.mocked(localStorage.getItem).mockReset()
    vi.mocked(localStorage.setItem).mockReset()
    root.classList.remove("reduce-motion")
    vi.resetModules()
  })

  it("is set before anything shows when the person turned it on", () => {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ state: { reducedMotion: true }, version: 0 }))
    play()
    expect(root).toHaveClass("reduce-motion")
  })

  it.each([
    ["the setting is off", JSON.stringify({ state: { reducedMotion: false }, version: 0 })],
    ["nothing is stored", null],
    ["the storage can't be read", "{not json"],
    ["the storage has another shape", JSON.stringify({ reducedMotion: true })],
  ])("leaves the system's setting decide when %s", (_, stored) => {
    if (stored !== null) localStorage.setItem(PREFERENCES_KEY, stored)
    expect(play).not.toThrow()
    expect(root).not.toHaveClass("reduce-motion")
  })

  it("reads what the preferences keep: the setting is still on after a restart", async () => {
    const { usePreferencesStore } = await import("@/lib/store/preferences-store")
    usePreferencesStore.getState().setReducedMotion(true)
    root.classList.remove("reduce-motion")

    // Le redémarrage : la page se rouvre, le script passe, puis les préférences se relisent.
    play()
    expect(root).toHaveClass("reduce-motion")
    root.classList.remove("reduce-motion")
    vi.resetModules()
    const { usePreferencesStore: reopened } = await import("@/lib/store/preferences-store")
    expect(reopened.getState().reducedMotion).toBe(true)
    expect(root).toHaveClass("reduce-motion")

    reopened.getState().setReducedMotion(false)
    expect(root).not.toHaveClass("reduce-motion")
  })

  it("runs at the head of the page, before what it holds still", () => {
    const layout = read("app/layout.tsx")
    expect(layout).toMatch(/<body[^>]*>\s*<script dangerouslySetInnerHTML=\{\{ __html: REDUCED_MOTION_SCRIPT \}\} \/>/)
  })
})

/** La même règle dans la feuille de style : le réglage de l'app s'ajoute à celui du système, il ne le défait pas. */
describe("reduced motion in the styles", () => {
  const css = read("app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "")
  const declarations = (selector: string) => {
    const at = css.indexOf(`${selector} {`)
    expect(at, selector).toBeGreaterThan(-1)
    return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at)).split(";").map((line) => line.trim()).filter(Boolean)
  }

  it("stops the same things for the app's setting as for the system's", () => {
    const system = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"))
    expect(system).toMatch(/^@media \(prefers-reduced-motion: reduce\) \{\s*\*, ::before, ::after \{/)
    const bySystem = declarations("*, ::before, ::after")
    const byApp = declarations("html.reduce-motion, html.reduce-motion *, html.reduce-motion ::before, html.reduce-motion ::after")
    expect(byApp).toEqual(bySystem)
    expect(bySystem.length).toBeGreaterThanOrEqual(6)
    expect(bySystem.every((line) => line.endsWith("!important"))).toBe(true)
  })

  it("gives both to the motion-reduce variant of the components", () => {
    const variant = /@custom-variant motion-reduce \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ""
    expect(variant).toContain("@media (prefers-reduced-motion: reduce) { @slot; }")
    expect(variant).toContain("&:is(.reduce-motion *) { @slot; }")
  })

  it("never brings motion back where the system refuses it", () => {
    expect(css).not.toMatch(/no-preference|motion-safe|:not\(\.reduce-motion/)
  })
})
