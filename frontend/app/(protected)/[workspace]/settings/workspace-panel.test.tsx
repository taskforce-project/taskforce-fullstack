import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import { useWorkspaceStore } from "@/lib/store/workspace-store"
import type { Workspace } from "@/lib/api/workspace-service"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { SettingsPanels } from "./page"

const acme: Workspace = {
  id: 1, uuid: "w-1", name: "Acme", slug: "acme", description: null, logoUrl: null, activity: null, ownerId: 99,
  ownerName: "Grace Hopper", memberCount: 2, createdAt: "2026-12-01T09:00:00", updatedAt: "2026-12-01T09:00:00",
}

/** Settings, Workspace : chaque champ est nommé par son libellé, comme ceux du profil. */
describe("Settings, Workspace: the fields", () => {
  it("names each field by its label, not by the example it shows", () => {
    useWorkspaceStore.setState({ activeWorkspace: acme })
    render(<SettingsPanels active="workspace" />)

    expect(screen.getByRole("textbox", { name: "Workspace name" })).toHaveValue("Acme")
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("")
    expect(screen.getByRole("textbox", { name: "Activity" })).toHaveValue("")
    expect(screen.getByRole("textbox", { name: "Slug" })).toHaveValue("acme")
  })
})
