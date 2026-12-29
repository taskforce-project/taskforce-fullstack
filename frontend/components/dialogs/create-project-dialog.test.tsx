import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { CreateProjectDialog } from "./create-project-dialog"
import { useProjectStore } from "@/lib/store/project-store"
import { useWorkspaceStore } from "@/lib/store/workspace-store"
import type { Workspace } from "@/lib/api/workspace-service"

/** La barre de gauche : son bouton ouvre la création par le store, sans déclencheur de dialogue. */
function Sidebar() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <textarea id="command-bar-input" aria-label="Message" />
      <button type="button" onClick={() => setOpen(true)}>New project</button>
      <CreateProjectDialog open={open} onOpenChange={setOpen} />
    </>
  )
}

describe("CreateProjectDialog", () => {
  it("un fichier de projet ne s'importe qu'une fois dit d'où il vient, sans réponse choisie d'avance (V142)", async () => {
    const user = userEvent.setup()
    const importProject = vi.fn().mockResolvedValue(null)
    useWorkspaceStore.setState({ activeWorkspace: { id: 3, slug: "acme", name: "Acme" } as Workspace })
    useProjectStore.setState({ importProject })
    render(<CreateProjectDialog open onOpenChange={() => {}} />)

    await user.click(screen.getByRole("button", { name: "From a file" }))
    const file = new File(["PK"], "web.taskforce-project.zip", { type: "application/zip" })
    // Le champ est dans son étiquette : son focus au clavier se voit sur elle.
    expect(screen.getByLabelText(/Choose a TaskForce project file/).closest("label")).toHaveClass("has-[:focus-visible]:ring-[3px]")
    await user.upload(screen.getByLabelText(/Choose a TaskForce project file/), file)
    const go = screen.getByRole("button", { name: "Import project" })
    // La question vient avant le bouton qu'elle débloque.
    expect(screen.getByRole("group", { name: /comes? from|Where/i }).compareDocumentPosition(go) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(go).toBeDisabled()
    for (const radio of screen.getAllByRole("radio")) expect(radio).not.toBeChecked()

    await user.click(screen.getByRole("radio", { name: "From someone else" }))
    await user.click(go)
    await waitFor(() => expect(importProject).toHaveBeenCalledWith("acme", file, "someone-else", expect.any(Function)))
  })

  it("gives the focus back to the button that opened it when it closes", async () => {
    const user = userEvent.setup()
    render(<Sidebar />)

    await user.click(screen.getByRole("button", { name: "New project" }))
    await screen.findByRole("dialog", { name: "Create project" })
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    await waitFor(() => expect(screen.getByRole("button", { name: "New project" })).toHaveFocus())
  })
})
