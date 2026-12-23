import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import { MemberAvailabilityCard } from "./member-availability-card"
import { MemberSkillsCard } from "./member-skills-card"
import { useAvailabilityStore } from "@/lib/store/availability-store"
import { useSkillStore } from "@/lib/store/skill-store"

/** Les cartes d'un membre, dans les réglages et sur sa fiche : le niveau de leur titre suit la page. */
describe("MemberSkillsCard and MemberAvailabilityCard", () => {
  beforeEach(() => {
    useSkillStore.setState({ profilesByUser: {}, fetchMemberSkills: vi.fn(() => new Promise<never>(() => {})) })
    useAvailabilityStore.setState({ leavesByUser: {}, fetchLeaves: vi.fn(() => new Promise<never>(() => {})) })
  })

  it("title themselves at the second level by default, as in Settings under their section", () => {
    render(<><MemberSkillsCard slug="acme" userId={12} canEdit /><MemberAvailabilityCard slug="acme" userId={12} canEdit /></>)

    expect(screen.getByRole("heading", { level: 2, name: /^Skills/ })).toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: /^Availability/ })).toBeInTheDocument()
  })

  it("title themselves at the level the page asks for", () => {
    render(
      <>
        <MemberSkillsCard slug="acme" userId={12} canEdit headingLevel={4} />
        <MemberAvailabilityCard slug="acme" userId={12} canEdit headingLevel={4} />
      </>,
    )

    expect(screen.getByRole("heading", { level: 4, name: /^Skills/ })).toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 4, name: /^Availability/ })).toBeInTheDocument()
  })

  it("write their Add links in the ink blue made for text, which holds 4.5:1 in dark", async () => {
    useSkillStore.setState({ profilesByUser: {}, fetchMemberSkills: vi.fn(async () => undefined) })
    useAvailabilityStore.setState({ leavesByUser: {}, fetchLeaves: vi.fn(async () => undefined) })
    render(<><MemberSkillsCard slug="acme" userId={12} canEdit /><MemberAvailabilityCard slug="acme" userId={12} canEdit /></>)

    for (const name of ["Add some", "Add one"]) {
      const add = await screen.findByRole("button", { name })
      expect(add).toHaveClass("text-ink-blue")
      expect(add).not.toHaveClass("text-primary")
    }
  })
})
