import { useState, type ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

vi.mock("@/lib/api/analytics-service", () => ({ generateChart: vi.fn(), listSavedCharts: vi.fn(async () => []) }))

import type { Project } from "@/lib/api/project-service"
import { AddCardDialog } from "@/components/dashboard/add-card-dialog"
import { DeleteConfirmDialog } from "@/components/dialogs/delete-confirm-dialog"
import { EditProjectDialog } from "@/components/dialogs/edit-project-dialog"
import { DisconnectConfirmDialog } from "@/components/integrations/disconnect-confirm-dialog"
import { ObjectiveDialog } from "@/components/workflow/objective-dialog"

const project: Project = {
  id: 4, name: "Billing", identifier: "BIL", description: null, status: "ACTIVE", isPublic: false, isFavorite: false,
  workspaceId: 1, workspaceSlug: "acme", createdById: 1, createdByName: "Ada Lovelace", memberCount: 1, totalIssues: 0,
  openIssues: 0, members: [], labels: [], iconUrl: null, color: "#2f6bf6", growthMode: false, repoProvider: null,
  repoFullName: null, createdAt: "2026-12-01T09:00:00", updatedAt: "2026-12-01T09:00:00",
}

type Opened = (open: boolean, onOpenChange: (open: boolean) => void) => ReactNode
type Role = "dialog" | "alertdialog"

/** Une page qui ouvre le dialogue par son état, d'un bouton qui n'est pas un déclencheur de Radix. */
function Page({ dialog }: Readonly<{ dialog: Opened }>) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <textarea id="command-bar-input" aria-label="Message" />
      <button type="button" onClick={() => setOpen(true)}>Open it</button>
      {dialog(open, setOpen)}
    </>
  )
}

/**
 * Les dialogues qu'un état de la page ouvre, sans déclencheur : Radix rend le focus au déclencheur qu'ils n'ont pas, et
 * il tombait sur la page. Fermés par Échap, ils le rendent au bouton qui les a ouverts.
 */
describe("Dialogs that the page's state opens", () => {
  it.each<[string, Role, Opened]>([
    ["Add a card", "dialog", (open, onOpenChange) => <AddCardDialog slug="acme" open={open} onOpenChange={onOpenChange} />],
    ["Edit operation", "dialog", (open, onOpenChange) => (
      <EditProjectDialog project={project} slug="acme" open={open} onOpenChange={onOpenChange} />
    )],
    ["What is this project for?", "dialog", (open, onOpenChange) => (
      <ObjectiveDialog slug="acme" projectId={4} objective={undefined} open={open} onOpenChange={onOpenChange} />
    )],
    ["Disconnect GitHub?", "alertdialog", (open, onOpenChange) => (
      <DisconnectConfirmDialog open={open} onOpenChange={onOpenChange} name="GitHub" consequence="Access ends." onConfirm={vi.fn()} />
    )],
    ["Delete this webhook?", "dialog", (open, onOpenChange) => (
      <DeleteConfirmDialog open={open} onOpenChange={onOpenChange} title="Delete this webhook?" description="Gone." onConfirm={vi.fn()} />
    )],
  ])("%s gives the focus back to the button that opened it", async (title, role, dialog) => {
    const user = userEvent.setup()
    render(<Page dialog={dialog} />)

    await user.click(screen.getByRole("button", { name: "Open it" }))
    const shown = await screen.findByRole(role, { name: title })
    // Le focus est dans le dialogue : Tab l'y amène quand le dialogue ne le prend pas de lui-même.
    if (!shown.contains(document.activeElement)) await user.tab()
    expect(shown).toContainElement(document.activeElement as HTMLElement)
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole(role)).toBeNull())

    await waitFor(() => expect(screen.getByRole("button", { name: "Open it" })).toHaveFocus())
  })

  it("leaves the focus to the trigger of a delete confirmation that has one", async () => {
    const user = userEvent.setup()
    render(
      <DeleteConfirmDialog title="Delete this cycle?" description="Gone." onConfirm={vi.fn()}>
        <button type="button">Delete cycle</button>
      </DeleteConfirmDialog>,
    )

    await user.click(screen.getByRole("button", { name: "Delete cycle" }))
    await screen.findByRole("dialog", { name: "Delete this cycle?" })
    await user.keyboard("{Escape}")

    await waitFor(() => expect(screen.getByRole("button", { name: "Delete cycle" })).toHaveFocus())
  })
})
