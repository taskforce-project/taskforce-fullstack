import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspace: "acme" }),
  useRouter: () => ({ push: vi.fn() }),
}))

import CyclesPage from "./page"
import type { Cycle } from "@/lib/api/cycle-service"
import type { Project } from "@/lib/api/project-service"
import { useCycleStore } from "@/lib/store/cycle-store"
import { useProjectStore } from "@/lib/store/project-store"

const PROJECT = {
  id: 7, name: "Website", identifier: "WEB", description: null, status: "ACTIVE", isPublic: false, isFavorite: false,
  workspaceId: 1, workspaceSlug: "acme", createdById: 12, iconUrl: null, color: "#2f6bf6", growthMode: false,
  repoProvider: null, repoFullName: null, createdAt: "2026-12-01T09:00:00", updatedAt: "2026-12-01T09:00:00",
} as Project

const CYCLE: Cycle = {
  id: 4, name: "Sprint 12", description: null, startDate: "2026-12-14", endDate: "2026-12-28", status: "ACTIVE",
  createdBy: { id: 12, email: "ada@example.test", displayName: "Ada Lovelace", avatarUrl: null },
  createdAt: "2026-12-10T09:00:00", updatedAt: "2026-12-10T09:00:00", issueCount: 4, completedCount: 1,
}

describe("CyclesPage", () => {
  beforeEach(() => {
    useProjectStore.setState({ fetchProjects: vi.fn(async () => [PROJECT]) } as never)
    useCycleStore.setState({ isLoading: false, fetchCycles: vi.fn(async () => [CYCLE]) } as never)
  })

  it("names the progress bar of each cycle after it, with the share of its issues done", async () => {
    render(<CyclesPage />)

    const bar = await screen.findByRole("progressbar", { name: "Progress of Sprint 12" })
    expect(bar).toHaveAttribute("aria-valuenow", "25")
  })
})
