import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { InlineIssueFilters } from "./issue-filters"
import { EMPTY_ISSUE_FILTERS } from "@/lib/issue-filters"

describe("les filtres d'une liste d'issues", () => {
  it("chaque ligne est une case qui dit son nom et son état, sans autre case dedans", () => {
    const onChange = vi.fn()
    render(<InlineIssueFilters issues={[]} value={{ ...EMPTY_ISSUE_FILTERS, priorities: ["HIGH"] }} onChange={onChange} />)
    fireEvent.click(screen.getByRole("button", { name: /Priority/ }))

    expect(screen.getAllByRole("checkbox")).toHaveLength(5)
    expect(screen.getByRole("checkbox", { name: "High" })).toBeChecked()
    expect(screen.getByRole("checkbox", { name: "Urgent" })).not.toBeChecked()

    fireEvent.click(screen.getByRole("checkbox", { name: "Urgent" }))
    expect(onChange).toHaveBeenCalledWith({ ...EMPTY_ISSUE_FILTERS, priorities: ["HIGH", "URGENT"] })
    fireEvent.keyDown(screen.getByRole("checkbox", { name: "High" }), { key: " " })
    expect(onChange).toHaveBeenLastCalledWith({ ...EMPTY_ISSUE_FILTERS, priorities: [] })
  })
})
