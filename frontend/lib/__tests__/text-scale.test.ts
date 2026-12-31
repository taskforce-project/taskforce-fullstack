import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const CSS = readFileSync(join(ROOT, "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
const SMALLEST_PX = 12

/** La taille d'un pas de l'échelle, en pixels, quand le texte est au réglage normal. */
const step = (name: string): number => Number(new RegExp(`--text-${name}: ([0-9.]+)rem;`).exec(CSS)?.[1]) * 16

const px = (value: string, unit: string): number => Number(value) * (unit === "px" ? 1 : 16)

function screens(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return screens(path)
    return entry.name.endsWith(".tsx") && !entry.name.includes(".test.") ? [path] : []
  })
}

/** L'échelle du texte : des pas nets, et rien à lire sous 12 px, où que ce soit écrit. */
describe("the text scale", () => {
  it("has one size for each thing to read", () => {
    expect(["title", "section", "sm", "xs", "2xs"].map(step)).toEqual([22, 17, 14, 13, 12])
  })

  it("writes nothing under 12 px in the stylesheet", () => {
    const sizes = [...CSS.matchAll(/font-size: ([0-9.]+)(rem|px);/g)].map((m) => px(m[1] ?? "", m[2] ?? ""))
    expect(sizes.length).toBeGreaterThan(5)
    expect(sizes.filter((size) => size < SMALLEST_PX)).toEqual([])
  })

  it("writes nothing under 12 px in a screen", () => {
    const small = ["app", "components"].flatMap(screens).flatMap((path) => {
      const source = readFileSync(join(ROOT, path), "utf8")
      const classes = [...source.matchAll(/text-\[([0-9.]+)(rem|px)\]/g)].map((m) => px(m[1] ?? "", m[2] ?? ""))
      const styles = [...source.matchAll(/fontSize: ([0-9.]+)\b/g)].map((m) => Number(m[1]))
      return [...classes, ...styles].filter((size) => size < SMALLEST_PX).map((size) => `${relative(ROOT, join(ROOT, path))}: ${size}`)
    })
    expect(small).toEqual([])
  })
})
