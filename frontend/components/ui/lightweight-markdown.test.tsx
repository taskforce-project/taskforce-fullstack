import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import { Markdown } from "./lightweight-markdown"
import { THEMES, lowestContrast } from "@/lib/__tests__/contrast"

/** Les fonds où se pose le texte d'une note, d'une issue, d'un commentaire ou de la conversation. */
const PAGES = ["background", "card", "muted", "popover"]

/** Le texte d'une note : ses liens, les titres des notes qu'elle cite et ses étiquettes, avec ou sans geste à faire. */
describe("Markdown", () => {
  it("writes its links, note titles and tags readable in both themes, at rest and under the pointer", () => {
    render(
      <>
        <Markdown
          content="See [[Support tools]], #release and [the docs](https://example.test/docs)"
          onWikiLink={vi.fn()}
          onTag={vi.fn()}
        />
        <Markdown content="Read [[Release checklist]] and #ops" />
      </>,
    )
    const blue = [
      screen.getByRole("button", { name: "Support tools" }),
      screen.getByRole("button", { name: "#release" }),
      screen.getByRole("link", { name: "the docs" }),
      screen.getByText("Release checklist"),
      screen.getByText("#ops"),
    ]

    for (const element of blue) {
      for (const theme of THEMES) {
        expect(lowestContrast(element, theme, PAGES), `${element.textContent}, ${theme}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it("marks a link under the pointer without fading it", () => {
    render(<Markdown content="[the docs](https://example.test/docs)" />)

    expect(screen.getByRole("link", { name: "the docs" }).className).not.toMatch(/opacity/)
  })
})
