import { describe, expect, it, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspace: "acme" }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock("@/lib/api/project-service", () => ({
  getProjectsHealthHistory: vi.fn(async () => []),
  getWorkspaceProjectsActivity: vi.fn(async () => []),
}))

import type { Project } from "@/lib/api/project-service"
import { useProjectStore } from "@/lib/store/project-store"
import ProjectsPage from "./page"

const project = (id: number, name: string): Project => ({
  id, name, identifier: name.slice(0, 3).toUpperCase(), description: null, status: "ACTIVE", isPublic: false,
  isFavorite: false, workspaceId: 1, workspaceSlug: "acme", createdById: 1, createdByName: "Ada Lovelace",
  memberCount: 1, totalIssues: 0, openIssues: 0, members: [], labels: [], iconUrl: null, color: "#2f6bf6",
  growthMode: false, repoProvider: null, repoFullName: null, createdAt: "2026-12-01T09:00:00",
  updatedAt: "2026-12-01T09:00:00",
})

describe("The projects list", () => {
  beforeEach(() => {
    useProjectStore.setState({ projects: [project(4, "Billing"), project(5, "Onboarding")], isLoading: false,
      fetchProjects: vi.fn(async () => {}) })
  })

  it("names the menu of each project by the project", async () => {
    const user = userEvent.setup()
    render(<ProjectsPage />)

    expect(screen.getByRole("progressbar", { name: "Progress of Billing" })).toHaveAttribute("aria-valuenow", "0")
    const billing = screen.getByRole("button", { name: "More actions on Billing" })
    expect(screen.getByRole("button", { name: "More actions on Onboarding" })).toBeTruthy()
    await user.click(billing)
    expect(await screen.findByRole("menuitem", { name: "Edit operation" })).toBeTruthy()
  })
})
