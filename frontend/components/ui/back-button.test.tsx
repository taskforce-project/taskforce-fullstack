import { createRef } from "react"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { BackButton } from "./back-button"

describe("BackButton", () => {
  it("shows the place it goes back to, and says so to a screen reader", () => {
    const back = vi.fn()
    render(<BackButton place="Integrations" onClick={back} />)
    const button = screen.getByRole("button", { name: "Back to Integrations" })
    expect(button).toHaveTextContent(/^Integrations$/)
    expect(button).toHaveClass("bg-soft", "h-control")
    fireEvent.click(button)
    expect(back).toHaveBeenCalledOnce()
  })

  it("is a link when the place has an address", () => {
    render(<BackButton place="Cycles" href="/acme/projects/3/cycles" />)
    expect(screen.getByRole("link", { name: "Back to Cycles" })).toHaveAttribute("href", "/acme/projects/3/cycles")
  })

  it("goes through the window's own gesture on a plain click, and opens a tab on the others", () => {
    const open = vi.fn()
    render(<BackButton place="Mission" href="/acme/missions/4" open={open} />)
    const link = screen.getByRole("link", { name: "Back to Mission" })
    expect(link).toHaveAttribute("href", "/acme/missions/4")
    fireEvent.click(link)
    expect(open).toHaveBeenCalledOnce()
    link.addEventListener("click", (e) => e.preventDefault())
    fireEvent.click(link, { ctrlKey: true })
    expect(open).toHaveBeenCalledOnce()
  })

  it("can take the focus, and wait", () => {
    const ref = createRef<HTMLButtonElement>()
    render(<BackButton place="Sign-up" onClick={() => undefined} buttonRef={ref} disabled />)
    expect(ref.current).toBe(screen.getByRole("button", { name: "Back to Sign-up" }))
    expect(ref.current).toBeDisabled()
  })
})
