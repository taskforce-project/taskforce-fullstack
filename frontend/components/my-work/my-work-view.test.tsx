import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspace: "acme" }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock("@/lib/hooks/use-pane-navigation", () => ({ usePaneNavigation: () => ({ openIssue: vi.fn() }) }))
vi.mock("@/lib/api/issue-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/issue-service")>()),
  listMyIssues: vi.fn(async () => []),
}))
vi.mock("@/lib/api/cycle-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/cycle-service")>()),
  listWorkspaceCycles: vi.fn(),
}))

import { MyWorkView } from "./my-work-view"
import { listWorkspaceCycles, type Cycle } from "@/lib/api/cycle-service"
import { useUserStore } from "@/lib/store/user-store"

const CYCLE: Cycle = {
  id: 4, name: "Sprint 12", description: null, startDate: "2026-12-14", endDate: "2026-12-28", status: "ACTIVE",
  createdBy: { id: 12, email: "ada@example.test", displayName: "Ada Lovelace", avatarUrl: null },
  createdAt: "2026-12-10T09:00:00", updatedAt: "2026-12-10T09:00:00", issueCount: 4, completedCount: 3,
}

describe("MyWorkView", () => {
  beforeEach(() => {
    vi.mocked(listWorkspaceCycles).mockResolvedValue([{ projectId: 7, projectName: "Website", cycle: CYCLE }])
    useUserStore.setState({ user: { id: 12, email: "ada@example.test" }, fetchMe: vi.fn(async () => undefined) } as never)
  })

  it("names the progress bar of each of your sprints after it, with the share of its issues done", async () => {
    render(<MyWorkView defaultTab="cycles" />)

    const bar = await screen.findByRole("progressbar", { name: "Progress of Sprint 12" })
    expect(bar).toHaveAttribute("aria-valuenow", "75")
  })
})
