import { describe, expect, it } from "vitest"

import { THEMES, tokenContrast } from "./contrast"

/** Les jetons de `globals.css` entre eux : ce que chaque encre donne sur chaque surface, calculé dans les deux thèmes. */
const token = (name: string) => `var(--${name})`
const SURFACES = ["background", "card", "popover", "canvas", "block", "block-soft"] as const

describe.each(THEMES)("the %s theme", (theme) => {
  it.each(SURFACES)("keeps the three levels of text, the links and the errors readable on --%s", (surface) => {
    for (const ink of ["foreground", "muted-foreground", "subtle", "ink-blue", "destructive"]) {
      expect(tokenContrast(token(ink), token(surface), theme), `--${ink}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each(["blue", "red", "green", "lime", "yellow", "pink", "sky"])("reads the %s state on its own tint", (hue) => {
    expect(tokenContrast(token(`ink-${hue}`), token(`tint-${hue}`), theme)).toBeGreaterThanOrEqual(4.5)
  })

  it.each([["primary-foreground", "primary"], ["primary-foreground", "primary-hover"], ["brand-foreground", "brand"], ["destructive-foreground", "destructive"], ["sidebar-primary-foreground", "sidebar-primary"], ["sidebar-accent-foreground", "sidebar-accent"], ["accent-foreground", "accent"]])(
    "reads --%s on --%s",
    (ink, surface) => {
      expect(tokenContrast(token(ink), token(surface), theme)).toBeGreaterThanOrEqual(4.5)
    },
  )

  it("shows the focus ring and the edge of an empty box at 3:1 at least where they are drawn", () => {
    for (const surface of ["background", "card", "popover", "canvas"]) {
      expect(tokenContrast(token("ring"), token(surface), theme), `ring on --${surface}`).toBeGreaterThanOrEqual(3)
      expect(tokenContrast(token("control-line"), token(surface), theme), `box on --${surface}`).toBeGreaterThanOrEqual(3)
    }
  })
})
