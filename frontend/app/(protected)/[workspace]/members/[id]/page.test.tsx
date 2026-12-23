import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({ useParams: () => ({ workspace: "acme", id: "3" }) }))
// Les cartes des compétences et des disponibilités lisent leurs propres données : elles ne comptent pas ici.
vi.mock("@/components/members/member-skills-card", () => ({ MemberSkillsCard: () => null }))
vi.mock("@/components/members/member-availability-card", () => ({ MemberAvailabilityCard: () => null }))

import MemberProfilePage from "./page"
import type { WorkspaceMember } from "@/lib/api/workspace-service"
import { useIssueStore } from "@/lib/store/issue-store"
import { useProjectStore } from "@/lib/store/project-store"
import { useUserStore } from "@/lib/store/user-store"
import { useWorkspaceStore } from "@/lib/store/workspace-store"

const ada: WorkspaceMember = {
  id: 3, userId: 12, email: "ada@example.test", displayName: "Ada Lovelace", avatarUrl: null, role: "MEMBER",
  joinedAt: "2026-11-02T09:00:00",
}

/** La fiche d'un membre, dans le volet : la fenêtre a son titre (h1), le volet le sien (h2). */
describe("MemberProfilePage", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ members: [ada], membersLoading: false, fetchMembers: vi.fn(async () => [ada]) })
    useUserStore.setState({ user: null })
    useProjectStore.setState({ projects: [], fetchProjects: vi.fn(async () => []) })
    useIssueStore.setState({ fetchIssues: vi.fn(async () => []) })
  })

  it("titles the member one level under the pane's title, with no first-level heading of its own", () => {
    render(<MemberProfilePage />)

    expect(screen.getByRole("heading", { level: 3, name: "Ada Lovelace" })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull()
  })
})
