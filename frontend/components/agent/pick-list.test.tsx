import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { PickList } from "./pick-list"
import type { PickOption } from "@/lib/cortex/composer-picker"

const ROW = 32
const options: PickOption[] = Array.from({ length: 9 }, (_, i) => ({
  id: `issue:${i + 1}`, group: "issues", label: `TF-${i + 1}`, detail: null, insert: `#TF-${i + 1}`, attach: null,
}))

/**
 * Une mise en page simulée, que happy-dom ne calcule pas : la vue de la liste commence à 100 px et fait `height` px,
 * ses options sont l'une sous l'autre, remontées de ce que la liste a défilé.
 */
function layOut(list: HTMLElement, height: number) {
  Object.defineProperty(list, "clientHeight", { configurable: true, get: () => height })
  vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 100, 320, height))
  screen.getAllByRole("option").forEach((option, index) => {
    vi.spyOn(option, "getBoundingClientRect")
      .mockImplementation(() => new DOMRect(0, 100 + index * ROW - list.scrollTop, 320, ROW))
  })
}

/** Le compositeur : la souris rend une option active, le clavier passe à la suivante. */
function Composer() {
  const [active, setActive] = useState(0)
  return (
    <>
      <button type="button" onClick={() => setActive((index) => index + 1)}>Arrow down</button>
      <PickList id="pick" options={options} active={active} onPick={vi.fn()} onActive={setActive} />
    </>
  )
}

/** La liste du compositeur suit l'option active au clavier, que le champ nomme sans quitter le focus. */
describe("PickList", () => {
  it("scrolls to the option made active with the keyboard, down to the last and back to the first", () => {
    const list = (active: number) => (
      <PickList id="pick" options={options} active={active} onPick={vi.fn()} onActive={vi.fn()} />
    )
    const { rerender } = render(list(0))
    const listbox = screen.getByRole("listbox")
    layOut(listbox, 3 * ROW)

    rerender(list(5))
    expect(listbox.scrollTop).toBe(3 * ROW)
    rerender(list(8))
    expect(listbox.scrollTop).toBe(6 * ROW)
    rerender(list(7))
    expect(listbox.scrollTop).toBe(6 * ROW)
    rerender(list(0))
    expect(listbox.scrollTop).toBe(0)
  })

  it("leaves the list still when the mouse makes an option active, and follows the keyboard again after", () => {
    render(<Composer />)
    const listbox = screen.getByRole("listbox")
    // La troisième option n'est qu'à moitié en vue, sous le pointeur.
    layOut(listbox, 2.5 * ROW)

    fireEvent.mouseEnter(screen.getAllByRole("option")[2])
    expect(screen.getAllByRole("option")[2]).toHaveAttribute("aria-selected", "true")
    expect(listbox.scrollTop).toBe(0)

    fireEvent.click(screen.getByRole("button", { name: "Arrow down" }))
    expect(screen.getAllByRole("option")[3]).toHaveAttribute("aria-selected", "true")
    expect(listbox.scrollTop).toBe(1.5 * ROW)
  })
})
