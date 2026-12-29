import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import { LabelChip } from "./label-chip"

/** L'étiquette d'une tâche : son nom reste lisible quelle que soit la couleur choisie. */
describe("LabelChip", () => {
  it("writes the name in the theme's ink, and keeps the colour for the dot", () => {
    const { container } = render(<LabelChip name="design" color="#ffee99" />)

    const chip = container.querySelector<HTMLElement>('[data-slot="label-chip"]')
    expect(chip).toHaveClass("text-foreground")
    expect(chip?.getAttribute("style")).toBeNull()
    expect(screen.getByText("design").getAttribute("style")).toBeNull()
    expect(container.querySelector<HTMLElement>('[aria-hidden="true"]')?.style.backgroundColor).toBeTruthy()
  })
})
