import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import { Button } from "./button"
import type { ComponentProps } from "react"
import { THEMES, lowestContrast, tokenContrast } from "@/lib/__tests__/contrast"

/** Le bouton principal : son texte blanc se lit sur son bleu, au repos comme sous la souris, en clair comme en sombre. */
describe("Button", () => {
  it("keeps the white text of the primary button readable at rest and under the mouse, in light and dark", () => {
    for (const theme of THEMES) {
      expect(tokenContrast("var(--primary-foreground)", "var(--primary)", theme), `${theme}, at rest`)
        .toBeGreaterThanOrEqual(4.5)
      expect(tokenContrast("var(--primary-foreground)", "var(--primary-hover)", theme), `${theme}, under the mouse`)
        .toBeGreaterThanOrEqual(4.5)
    }

    render(<Button>Save profile</Button>)
    const button = screen.getByRole("button", { name: "Save profile" })
    for (const theme of THEMES) expect(lowestContrast(button, theme), theme).toBeGreaterThanOrEqual(4.5)
  })

  it("writes a link button in a blue that reads on the page and on a card, in light and dark", () => {
    render(<Button variant="link">See your plan</Button>)
    const link = screen.getByRole("button", { name: "See your plan" })
    for (const theme of THEMES) expect(lowestContrast(link, theme), theme).toBeGreaterThanOrEqual(4.5)
  })

  it.each<NonNullable<ComponentProps<typeof Button>["variant"]>>(
    ["default", "destructive", "dangerGhost", "outline", "secondary", "ghost", "link"],
  )("shows its keyboard focus with a solid ring at 3:1 at least on the page and on a card (%s)", (variant) => {
    render(<Button variant={variant}>Go</Button>)
    const classes = screen.getByRole("button", { name: "Go" }).className.split(/\s+/)

    // Un anneau de 2 px, détaché du bouton par 2 px du fond, et un seul cadre : le bord ne change pas au focus.
    expect(classes, "a ring 2 px wide").toContain("focus-visible:ring-2")
    expect(classes.filter((c) => /^focus-visible:ring-\d/.test(c)), "one ring width").toEqual(["focus-visible:ring-2"])
    expect(classes, "a gap of 2 px").toContain("focus-visible:ring-offset-2")
    expect(classes.filter((c) => /^focus-visible:ring-offset-\d/.test(c)), "one gap").toEqual(["focus-visible:ring-offset-2"])
    expect(classes.filter((c) => c.includes("focus-visible:border")), "no border of its own at the focus").toEqual([])

    // La dernière couleur d'anneau l'emporte, comme dans la feuille de Tailwind : celle de la variante.
    const rings = classes.filter((c) => /^focus-visible:ring-(?!offset-|\d|\[)/.test(c))
    const ring = rings.at(-1)?.replace("focus-visible:ring-", "")
    const offset = classes.find((c) => c.startsWith("focus-visible:ring-offset-") && !/\d$/.test(c))
      ?.replace("focus-visible:ring-offset-", "")
    expect(ring, "a ring color").toMatch(/^[\w-]+$/)
    expect(classes.some((c) => c.startsWith("dark:focus-visible:ring-")), "no other ring in the dark theme").toBe(false)
    expect(offset, "a gap of the page's color between the button and its ring").toBe("background")
    for (const theme of THEMES) {
      expect(tokenContrast(`var(--${ring})`, "var(--background)", theme), `${theme}, on the page`).toBeGreaterThanOrEqual(3)
      expect(tokenContrast(`var(--${ring})`, "var(--card)", theme), `${theme}, on a card`).toBeGreaterThanOrEqual(3)
    }
  })
})
