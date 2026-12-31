import { useState } from "react"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { Fold } from "./fold"

const toggle = (details: HTMLDetailsElement, open: boolean) => { details.open = open; fireEvent(details, new Event("toggle")) }

describe("Fold", () => {
  it("keeps its content in the page, closed until it is asked for", () => {
    render(<Fold title="Learn more"><p>The long help.</p></Fold>)
    const fold = screen.getByText("Learn more").closest("details")
    expect(fold).not.toHaveAttribute("open")
    expect(fold).toContainElement(screen.getByText("The long help."))
  })

  it("starts open when asked", () => {
    render(<Fold title="Files" defaultOpen>Two files.</Fold>)
    expect(screen.getByText("Files").closest("details")).toHaveAttribute("open")
  })

  it("as a row, says on its right what is known without opening it", () => {
    render(<Fold variant="row" title="Files" aside="2 changed">Two files.</Fold>)
    const summary = screen.getByText("Files").closest("summary")
    expect(summary).toHaveTextContent("Files2 changed")
    expect(summary).toHaveClass("w-full")
  })

  it("follows the state its parent holds, and tells it when it opens", () => {
    const changed = vi.fn()
    function Parent() {
      const [open, setOpen] = useState(false)
      return <Fold title="Details" open={open} onOpenChange={(next) => { changed(next); setOpen(next) }}>All of it.</Fold>
    }
    render(<Parent />)
    const fold = screen.getByText("Details").closest("details") as HTMLDetailsElement
    toggle(fold, true)
    expect(changed).toHaveBeenLastCalledWith(true)
    expect(fold).toHaveAttribute("open")
    toggle(fold, false)
    expect(changed).toHaveBeenLastCalledWith(false)
    expect(fold).not.toHaveAttribute("open")
  })
})
