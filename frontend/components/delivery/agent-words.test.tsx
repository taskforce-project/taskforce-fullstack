import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { AgentWords } from "./agent-words"
import { leadAndRest, paragraphCount } from "@/lib/delivery/result-card"

const LONG = "Each of the other pages keeps its own title and its own description, and the sitemap lists them all with the date of their last change, as the task asked for."

describe("AgentWords", () => {
  it("shows the first paragraph, and folds the rest of a long report", () => {
    render(<AgentWords words={`Fixed three links.\n\n${LONG}\n\nThe tests pass.`} />)
    expect(screen.getByText("Fixed three links.").closest("details")).toBeNull()
    const fold = screen.getByText(LONG).closest("details")
    expect(fold).not.toHaveAttribute("open")
    expect(fold).toContainElement(screen.getByText("The tests pass."))
    // Combien il en reste se lit sans l'ouvrir.
    expect(screen.getByText("Read the rest: 2 more paragraphs")).toBeVisible()
  })

  it("says when a single paragraph is left", () => {
    render(<AgentWords words={`Fixed three links.\n\n## What I couldn't do\n\n${LONG}`} />)
    expect(screen.getByText("Read the rest: 1 more paragraph")).toBeVisible()
  })

  it("counts paragraphs: a block of code is one, a heading goes with what it announces", () => {
    expect(paragraphCount("One.\n\n```\na\n\nb\n\nc\n```\n\n## Next\n\n- x\n- y")).toBe(3)
    expect(paragraphCount("## Only a title")).toBe(1)
    expect(paragraphCount("")).toBe(0)
  })

  it("keeps the agent's words in their own block, under the name TaskForce gives them", () => {
    render(<AgentWords words={"## Is it good?\n\nAll 12 tests passed. [Verification page](https://example.test/x)"} />)
    const block = screen.getByRole("group", { name: "What the agent says it did" })
    expect(block).toHaveClass("border-l-2", "bg-block-soft")
    expect(block).toContainElement(screen.getByText("What the agent says it did"))
    const title = screen.getByText("Is it good?")
    expect(block).toContainElement(title)
    expect(title.tagName).toBe("STRONG")
    expect(screen.getByRole("link")).toHaveTextContent(/^https:\/\/example\.test\/x$/)
  })

  it("shows a short report whole", () => {
    render(<AgentWords words={"Fixed three links.\n\nThe tests pass."} />)
    expect(screen.getByText("The tests pass.").closest("details")).toBeNull()
  })

  it("keeps a heading with the paragraph it announces, and never cuts a block of code", () => {
    expect(leadAndRest(`## What I did\n\nFixed three links.\n\n${LONG}`)).toEqual({ lead: "## What I did\n\nFixed three links.", rest: LONG })
    const code = `\`\`\`\nnpm test\n\n${LONG}\n\`\`\``
    expect(leadAndRest(code)).toEqual({ lead: code, rest: "" })
  })
})
