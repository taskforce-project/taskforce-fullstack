import { createRef } from "react"
import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { Button } from "./button"
import { SectionHeader } from "./section-header"

describe("SectionHeader", () => {
  it("says the title, one sentence, and gives the action", () => {
    render(<SectionHeader title="Integrations" description="The tools TaskForce works with." actions={<Button>Connect</Button>} />)
    expect(screen.getByRole("heading", { level: 3, name: "Integrations" })).toHaveClass("text-section")
    expect(screen.getByText("The tools TaskForce works with.")).toHaveClass("text-sm")
    expect(screen.getByRole("button", { name: "Connect" })).toBeInTheDocument()
  })

  it.each([["page", 2, "text-title"], ["section", 3, "text-section"], ["group", 4, "text-sm"]] as const)(
    "as a %s, is a heading of level %i in its own size", (size, level, look) => {
      render(<SectionHeader size={size} title="Rules" />)
      expect(screen.getByRole("heading", { level, name: "Rules" })).toHaveClass(look)
    })

  it("takes the level its place in the page asks for", () => {
    render(<SectionHeader size="page" as="h1" title="Account" />)
    expect(screen.getByRole("heading", { level: 1, name: "Account" })).toHaveClass("text-title")
  })

  it("folds the long help behind Learn more, or the word it is given", () => {
    const { unmount } = render(<SectionHeader title="Sources" help={<p>An address that ends with / covers the pages under it.</p>} />)
    const fold = screen.getByText("Learn more").closest("details")
    expect(fold).not.toHaveAttribute("open")
    expect(fold).toHaveTextContent("covers the pages under it")
    unmount()
    render(<SectionHeader title="Sources" help="More." helpLabel="How addresses work" />)
    expect(screen.getByText("How addresses work").closest("details")).not.toBeNull()
  })

  it("counts, and marks what is dangerous", () => {
    render(<SectionHeader title="Members" count={1200} danger icon={<svg data-testid="icon" />} />)
    expect(screen.getByText("1,200")).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Members" })).toHaveClass("text-ink-red")
    expect(screen.getByTestId("icon")).toBeInTheDocument()
  })

  it("lets a link bring the focus to its title", () => {
    const ref = createRef<HTMLHeadingElement>()
    render(<SectionHeader title="Plan" headingRef={ref} id="plan" />)
    ref.current?.focus()
    expect(screen.getByRole("heading", { name: "Plan" })).toHaveFocus()
    expect(ref.current).toHaveAttribute("id", "plan")
  })
})
