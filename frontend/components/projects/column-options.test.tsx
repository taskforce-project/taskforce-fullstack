import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"

import { ColumnOptions } from "./column-options"
import type { IssueStatus } from "@/lib/api/issue-service"

const status: IssueStatus = { id: 3, name: "To do", color: "#2f6bf6", category: "UNSTARTED", position: 1, isDefault: false }
const onRename = vi.fn(), onChangeColor = vi.fn(), onDelete = vi.fn()

function open(over: Partial<IssueStatus> = {}) {
  render(<ColumnOptions status={{ ...status, ...over }} onRename={onRename} onChangeColor={onChangeColor} onDelete={onDelete} />)
  const trigger = screen.getByRole("button", { name: "Column options: To do" })
  fireEvent.click(trigger)
  return { trigger, panel: screen.getByRole("dialog", { name: "Column options: To do" }) }
}

describe("les options d'une colonne", () => {
  beforeEach(() => { vi.clearAllMocks() })

  it("s'ouvrent dans un panneau, pas dans un menu, avec les couleurs dans un groupe nommé", () => {
    const { panel } = open()
    expect(screen.queryByRole("menu")).not.toBeInTheDocument()
    const colors = within(panel).getByRole("group", { name: "Color" })
    expect(within(colors).getByRole("button", { name: "#2f6bf6" })).toHaveAttribute("aria-pressed", "true")
    expect(within(colors).getByRole("button", { name: "#418b5c" })).toHaveAttribute("aria-pressed", "false")
  })

  it("une couleur s'applique sans fermer le panneau, on peut en essayer une autre", () => {
    open()
    fireEvent.click(screen.getByRole("button", { name: "#418b5c" }))
    expect(onChangeColor).toHaveBeenCalledWith("#418b5c")
    expect(screen.getByRole("dialog")).toBeInTheDocument()
  })

  it("renommer ferme le panneau et ne rend pas la main à son bouton : le champ du nom la prend", async () => {
    const { trigger } = open()
    fireEvent.click(screen.getByRole("button", { name: "Rename" }))
    expect(onRename).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    await new Promise((done) => setTimeout(done, 20))
    expect(trigger).not.toHaveFocus()
  })

  it("Échap ferme le panneau et rend la main à son bouton", async () => {
    const { trigger, panel } = open()
    fireEvent.keyDown(panel, { key: "Escape" })
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(onRename).not.toHaveBeenCalled()
  })

  it("supprimer ferme le panneau", async () => {
    open()
    fireEvent.click(screen.getByRole("button", { name: "Delete" }))
    expect(onDelete).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
  })

  it("ne proposent pas de supprimer une colonne par défaut", () => {
    open({ isDefault: true })
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument()
  })
})
