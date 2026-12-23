import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { CreateProjectDialog } from "./create-project-dialog"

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
