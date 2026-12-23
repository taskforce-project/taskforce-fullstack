import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import { Button } from "./button"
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
})
