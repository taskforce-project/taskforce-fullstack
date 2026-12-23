import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { THEMES, tokenContrast } from "@/lib/__tests__/contrast"

const CSS = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../app/globals.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")

/** L'anneau du compositeur quand le focus y est : la première ombre de sa règle `:focus-within`. */
function composerRing(): { width: number; color: string } {
  const rule = /^\.cortex-composer:focus-within \{([^}]*)\}/m.exec(CSS)?.[1] ?? ""
  const shadow = /box-shadow:\s*([^;]+);/.exec(rule)?.[1] ?? ""
  const ring = /^0 0 0 (\d+)px (\S+?),/.exec(shadow.trim())
  if (!ring) throw new Error(`no ring in "${shadow}"`)
  return { width: Number(ring[1]), color: ring[2] ?? "" }
}

/** Le compositeur, où le focus revient le plus souvent : son anneau se voit, à 3:1 au moins, dans les deux thèmes. */
describe("The composer's focus ring", () => {
  it("is a solid theme color, 2 px wide, at 3:1 at least on the composer and on the page", () => {
    const { width, color } = composerRing()
    expect(width).toBeGreaterThanOrEqual(2)
    for (const theme of THEMES) {
      expect(tokenContrast(color, "var(--card)", theme), `${theme}, on the composer`).toBeGreaterThanOrEqual(3)
      expect(tokenContrast(color, "var(--background)", theme), `${theme}, on the page`).toBeGreaterThanOrEqual(3)
    }
  })
})
