import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({ useParams: () => ({ workspace: "acme", id: "3" }) }))

import MemberProfilePage from "./page"
import type { WorkspaceMember } from "@/lib/api/workspace-service"
import { useAvailabilityStore } from "@/lib/store/availability-store"
import { useIssueStore } from "@/lib/store/issue-store"
import { useProjectStore } from "@/lib/store/project-store"
import { useSkillStore } from "@/lib/store/skill-store"
import { useUserStore } from "@/lib/store/user-store"
import { useWorkspaceStore } from "@/lib/store/workspace-store"

const ada: WorkspaceMember = {
  id: 3, userId: 12, email: "ada@example.test", displayName: "Ada Lovelace", avatarUrl: null, role: "MEMBER",
  joinedAt: "2026-11-02T09:00:00",
}

/** Les titres de la page, dans l'ordre, avec leur niveau. */
const outline = () => screen.getAllByRole("heading").map((h) => `${h.tagName.toLowerCase()} ${h.textContent?.trim()}`)

/** La fiche d'un membre, dans le volet : la fenêtre a son titre (h1), le volet le sien (h2). */
describe("MemberProfilePage", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ members: [ada], membersLoading: false, fetchMembers: vi.fn(async () => [ada]) })
    useUserStore.setState({ user: null })
    useProjectStore.setState({ projects: [], fetchProjects: vi.fn(async () => []) })
    useIssueStore.setState({ fetchIssues: vi.fn(async () => []) })
    // Les cartes des compétences et des disponibilités attendent leurs données : leurs titres sont déjà là.
    useSkillStore.setState({ profilesByUser: {}, fetchMemberSkills: vi.fn(() => new Promise<never>(() => {})) })
    useAvailabilityStore.setState({ leavesByUser: {}, fetchLeaves: vi.fn(() => new Promise<never>(() => {})) })
  })

  it("titles the member one level under the pane's title, with no first-level heading of its own", () => {
    render(<MemberProfilePage />)

    expect(screen.getByRole("heading", { level: 3, name: "Ada Lovelace" })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull()
  })

  it("goes back to the list under its own name, not the one of the pane", () => {
    render(<MemberProfilePage />)
    expect(screen.getByRole("link", { name: "Back to Members" })).toHaveAttribute("href", "/acme/members")
    expect(screen.queryByRole("link", { name: "Members" })).toBeNull()
  })

  it("titles the member's sections under the member's name", () => {
    render(<MemberProfilePage />)

    expect(outline()).toEqual([
      "h3 Ada Lovelace",
      "h4 Skills· used by Smart Assign",
      "h4 Availability· leave & unavailability",
      "h4 Recent issues",
    ])
  })
})
