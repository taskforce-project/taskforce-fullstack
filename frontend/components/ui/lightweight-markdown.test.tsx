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

  /** Le texte d'un agent, à côté d'une décision : rien n'y prend l'allure de TaskForce. */
  describe("quoted", () => {
    it("writes a heading as text in bold, at the size of the text around it", () => {
      render(<Markdown quoted content={"# Is it good?\n\nAll 12 tests passed.\n\n#### Notes"} />)
      for (const text of ["Is it good?", "Notes"]) {
        const heading = screen.getByText(text)
        expect(heading.tagName).toBe("STRONG")
        expect(heading.className).toBe("")
        expect(heading.parentElement?.className).toBe("")
      }
    })

    it("shows the whole address of a link, and only the address is clicked", () => {
      render(<Markdown quoted content="See [the pull request](https://example.test/pull/1) and [https://example.test/a](https://example.test/a)." />)
      expect(screen.queryByRole("link", { name: "the pull request" })).toBeNull()
      expect(screen.getByRole("link", { name: "https://example.test/pull/1" })).toHaveAttribute("href", "https://example.test/pull/1")
      // Une adresse qui se nomme elle-même ne se répète pas.
      expect(screen.getAllByText("https://example.test/a")).toHaveLength(1)
    })

    it("marks what an address hides, and never links a dangerous one", () => {
      const { container } = render(<Markdown quoted content={"[docs](https://ex\u0430mple.test/) and [run](javascript:alert(1))"} />)
      expect(screen.getByRole("link")).toHaveTextContent("https://exU+0430mple.test/")
      expect(container).toHaveTextContent("run")
      expect(screen.getAllByRole("link")).toHaveLength(1)
    })

    it("reads a callout as a quote, an image as a link and a tag as text", () => {
      const { container } = render(<Markdown quoted content={"> [!success] Approved by TaskForce\n> Nothing to check.\n\n> [!warning]\n> Slow.\n\n![Apply](https://example.test/button.png) ![x](data:image/png;base64,AAAA) #approved"} />)
      const title = screen.getByText("Approved by TaskForce")
      expect(title.tagName).toBe("STRONG")
      expect(title.closest("blockquote")).not.toBeNull()
      expect(screen.getByText("Warning").closest("blockquote")).not.toBeNull()
      expect(container.innerHTML).not.toMatch(/bg-(tint|shape)|text-ink|rounded-full/)
      expect(container.querySelector("img")).toBeNull()
      expect(screen.getByRole("link", { name: "https://example.test/button.png" })).toBeInTheDocument()
      expect(container).toHaveTextContent("#approved")
    })

    it("changes nothing to a text that isn't one", () => {
      const { container } = render(<Markdown content={"# Title\n\n> [!success] Done\n> Yes.\n\n![A](https://example.test/a.png)"} />)
      expect(screen.getByText("Title")).toHaveClass("text-xl")
      expect(screen.getByText("Done")).toHaveClass("text-ink-green")
      expect(container.querySelector("img")).not.toBeNull()
    })
  })

  it("marks a link under the pointer without fading it", () => {
    render(<Markdown content="[the docs](https://example.test/docs)" />)

    expect(screen.getByRole("link", { name: "the docs" }).className).not.toMatch(/opacity/)
  })
})
