import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { AgentWords } from "./agent-words"
import { leadAndRest } from "@/lib/delivery/result-card"

const LONG = "Each of the other pages keeps its own title and its own description, and the sitemap lists them all with the date of their last change, as the task asked for."

describe("AgentWords", () => {
  it("shows the first paragraph, and folds the rest of a long report", () => {
    render(<AgentWords words={`Fixed three links.\n\n${LONG}\n\nThe tests pass.`} />)
    expect(screen.getByText("Fixed three links.").closest("details")).toBeNull()
    const fold = screen.getByText(LONG).closest("details")
    expect(fold).not.toHaveAttribute("open")
    expect(fold).toContainElement(screen.getByText("The tests pass."))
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
