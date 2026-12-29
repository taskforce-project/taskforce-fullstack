import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("@/lib/api/issue-service", async (original) => ({
  ...(await original<typeof import("@/lib/api/issue-service")>()),
  listChecklist: vi.fn(),
}))

import { ChecklistTab } from "./issue-sheet"
import { listChecklist, type ChecklistItem } from "@/lib/api/issue-service"

const item = (patch: Partial<ChecklistItem>): ChecklistItem => ({
  id: 1, content: "Fix the footer", done: true, position: 0, checkedByRunId: null, checkedByAgent: false, uncheckedByPerson: false, ...patch,
})

// Une case que l'agent d'une mission a cochée dit ce qu'il dit avoir fait, pas ce qu'une personne a vérifié (m7 de #609).
describe("ChecklistTab : la case cochée par l'agent", () => {
  it("porte son étiquette juste après le texte, lisible sans survol, et ne se confond pas avec une case faite par une personne", async () => {
    vi.mocked(listChecklist).mockResolvedValue([
      item({ id: 1, content: "Fix the footer", checkedByRunId: 42, checkedByAgent: true }),
      item({ id: 2, content: "Update the links" }),
    ])
    render(<ChecklistTab issueId={5} projectId={3} workspaceSlug="acme" />)

    const label = await screen.findByText("checked by an agent, not verified by a person yet")
    expect(label.previousElementSibling).toHaveTextContent("Fix the footer")
    expect(screen.getAllByText("checked by an agent, not verified by a person yet")).toHaveLength(1)
    const [byAgent, byPerson] = screen.getAllByRole("button", { name: "Uncheck" })
    expect(byAgent).not.toHaveClass("bg-primary")
    expect(byPerson).toHaveClass("bg-primary")
  })

  it("une case qu'un agent a cochée hors d'une mission, par le serveur MCP, porte la même étiquette (V144)", async () => {
    vi.mocked(listChecklist).mockResolvedValue([item({ id: 1, content: "Fix the footer", checkedByRunId: null, checkedByAgent: true })])
    render(<ChecklistTab issueId={5} projectId={3} workspaceSlug="acme" />)

    expect(await screen.findByText("checked by an agent, not verified by a person yet")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Uncheck" })).not.toHaveClass("bg-primary")
  })
})
