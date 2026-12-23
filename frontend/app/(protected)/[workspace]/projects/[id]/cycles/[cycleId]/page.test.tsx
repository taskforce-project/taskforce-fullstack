import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspace: "acme", id: "7", cycleId: "4" }),
  useRouter: () => ({ push: vi.fn() }),
}))

import CycleDetailPage from "./page"
import type { Cycle } from "@/lib/api/cycle-service"
import type { Issue } from "@/lib/api/issue-service"
import { useCycleStore } from "@/lib/store/cycle-store"

const cycle: Cycle = {
  id: 4, name: "Sprint 12", description: null, startDate: "2026-12-14", endDate: "2026-12-28", status: "ACTIVE",
  createdBy: { id: 12, email: "ada@example.test", displayName: "Ada Lovelace", avatarUrl: null },
  createdAt: "2026-12-10T09:00:00", updatedAt: "2026-12-10T09:00:00", issueCount: 0, completedCount: 0,
}

const issue = (id: number, category: Issue["status"]["category"]): Issue => ({
  id, sequenceNumber: id, identifier: `WEB-${id}`, projectId: 7, projectName: "Website", title: `Issue ${id}`,
  description: null, priority: "MEDIUM", status: { id, name: category, category }, type: null, assignee: null,
  reporter: { id: 12, email: "ada@example.test" }, assignmentStatus: null, parent: null, childCount: 0, startDate: null,
  dueDate: null, completedAt: null, storyPoints: null, labels: [], commentCount: 0, archived: false, pinned: false,
  createdAt: "2026-12-14T09:00:00", updatedAt: "2026-12-14T09:00:00",
} as Issue)

/** Un cycle, dans le volet : la fenêtre a son titre (h1), le volet le sien (h2). */
describe("CycleDetailPage", () => {
  beforeEach(() => {
    useCycleStore.setState({
      activeCycle: cycle, cycleIssues: [], isLoading: false, error: null,
      fetchCycle: vi.fn(async () => cycle), fetchCycleIssues: vi.fn(async () => []),
    })
  })

  it("titles the cycle one level under the pane's title, with no first-level heading of its own", () => {
    render(<CycleDetailPage />)

    expect(screen.getByRole("heading", { level: 3, name: "Sprint 12" })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull()
  })

  it("names its progress bar after the cycle, with the share of its issues done", () => {
    useCycleStore.setState({ cycleIssues: [issue(1, "COMPLETED"), issue(2, "STARTED")] })
    render(<CycleDetailPage />)

    const bar = screen.getByRole("progressbar", { name: "Progress of Sprint 12" })
    expect(bar).toHaveAttribute("aria-valuenow", "50")
    expect(bar).toHaveAttribute("aria-valuemax", "100")
  })

  it("titles the cycle's issues under the cycle's name", () => {
    render(<CycleDetailPage />)

    expect(screen.getAllByRole("heading").map((h) => `${h.tagName.toLowerCase()} ${h.textContent?.trim()}`))
      .toEqual(["h3 Sprint 12", "h4 Cycle issues"])
  })
})
