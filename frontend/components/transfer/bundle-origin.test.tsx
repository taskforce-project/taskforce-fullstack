import { useState } from "react"
import { describe, expect, it } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { BundleOrigin } from "./bundle-origin"
import type { BundleFrom } from "@/lib/api/project-service"

function Asked({ disabled = false }: Readonly<{ disabled?: boolean }>) {
  const [from, setFrom] = useState<BundleFrom | null>(null)
  return (
    <>
      <BundleOrigin value={from} onChange={setFrom} disabled={disabled} />
      <output>{from ?? "none"}</output>
    </>
  )
}

// D'où vient un fichier, demandé avant l'import (V142, ADR-032) : rien n'est choisi d'avance.
describe("BundleOrigin", () => {
  it("pose la question sans rien cocher d'avance, et dit quoi faire tant qu'il n'y a pas de réponse", () => {
    render(<Asked />)

    const group = screen.getByRole("group", { name: "Where does this file come from?" })
    expect(group).toHaveAccessibleDescription("From someone else, its texts count as written outside: agents that read them ask you more often.")
    for (const radio of screen.getAllByRole("radio")) expect(radio).not.toBeChecked()
    expect(screen.getByText("Say where the file comes from to import it.")).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent("none")
  })

  it("rend la réponse de la personne, et ne redit plus quoi faire", () => {
    render(<Asked />)

    fireEvent.click(screen.getByRole("radio", { name: "From someone else" }))
    expect(screen.getByRole("status")).toHaveTextContent("someone-else")
    fireEvent.click(screen.getByRole("radio", { name: "From my own TaskForce" }))
    expect(screen.getByRole("status")).toHaveTextContent("mine")
    expect(screen.getByRole("radio", { name: "From my own TaskForce" })).toBeChecked()
    expect(screen.queryByText("Say where the file comes from to import it.")).toBeNull()
  })

  it("pendant l'import, la réponse ne change plus", () => {
    render(<Asked disabled />)

    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled()
  })
})
