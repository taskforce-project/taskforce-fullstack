import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

function screens(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) return screens(path)
    return entry.name.endsWith(".tsx") && !entry.name.includes(".test.") ? [path] : []
  })
}

const SOURCES = ["app", "components"].flatMap(screens).map((path) => ({ path, source: readFileSync(join(ROOT, path), "utf8") }))

/** La même famille partout : une action est un bouton, un lien est souligné dans l'encre du texte, un retour est `BackButton`. */
describe("one family of controls", () => {
  it("writes no action and no link in blue: blue is for the focus, the selection, a state and the logo", () => {
    const blue = SOURCES.flatMap(({ path, source }) =>
      source.split("\n").filter((line) => /text-ink-blue/.test(line) && /underline|hover:text-ink-blue|onClick=|href=/.test(line)).map((line) => `${path}: ${line.trim().slice(0, 80)}`))
    expect(blue).toEqual([])
  })

  it("draws the arrow of a way back in one place", () => {
    const arrows = SOURCES.filter(({ source }) => /<(ArrowLeft|ChevronLeft)[^>]*>\s*(Back|All )/.test(source)).map(({ path }) => path)
    expect(arrows).toEqual([])
    expect(SOURCES.filter(({ source }) => source.includes("<ArrowLeft")).map(({ path }) => path)).toEqual(["components/ui/back-button.tsx"])
  })
})
