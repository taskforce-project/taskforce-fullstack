import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { PickList } from "./pick-list"
import { tokenContrast } from "@/lib/__tests__/contrast"
import type { PickOption } from "@/lib/cortex/composer-picker"

const ROW = 32
/** Le titre d'un groupe, au-dessus de ses options. */
const TITLE = 24
const issue = (n: number): PickOption => ({
  id: `issue:${n}`, group: "issues", label: `TF-${n}`, detail: null, insert: `#TF-${n}`, attach: null,
})
const person = (n: number): PickOption => ({
  id: `person:${n}`, group: "people", label: `Person ${n}`, detail: null, insert: `@person${n}`, attach: null,
})
const options = Array.from({ length: 9 }, (_, i) => issue(i + 1))

/**
 * Une mise en page simulée, que happy-dom ne calcule pas : la vue de la liste commence à 100 px et fait `height` px ;
 * dans chaque groupe, son titre puis ses options sont l'un sous l'autre, remontés de ce que la liste a défilé.
 */
function layOut(list: HTMLElement, height: number) {
  Object.defineProperty(list, "clientHeight", { configurable: true, get: () => height })
  vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 100, 320, height))
  let y = 100
  list.querySelectorAll<HTMLElement>('[role="group"] > *').forEach((row) => {
    const at = y
    const size = row.getAttribute("role") === "option" ? ROW : TITLE
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, at - list.scrollTop, 320, size))
    y += size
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

/** L'option active se voit : ce qu'Entrée va choisir est marqué d'un filet, pas seulement d'un fond voisin de la liste. */
describe("The active option of the composer's list", () => {
  it("is marked by a line at 3:1 at least on its own background and on the list, in both themes", () => {
    render(<PickList id="pick" options={options} active={2} onPick={vi.fn()} onActive={vi.fn()} />)

    const active = screen.getByRole("option", { selected: true })
    const line = /shadow-\[inset_\d+px_0_0_(var\(--[\w-]+\))\]/.exec(active.className)?.[1]
    const background = /(?:^|\s)bg-([\w-]+)(?:\s|$)/.exec(active.className)?.[1]
    expect(line).toBeDefined()
    expect(background).toBeDefined()
    for (const theme of ["light", "dark"] as const) {
      expect(tokenContrast(line!, `var(--${background})`, theme)).toBeGreaterThanOrEqual(3)
      expect(tokenContrast(line!, "var(--popover)", theme)).toBeGreaterThanOrEqual(3)
    }
    for (const other of screen.getAllByRole("option", { selected: false })) {
      expect(other.className).not.toMatch(/shadow-\[inset/)
    }
  })
})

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
    expect(listbox.scrollTop).toBe(TITLE + 3 * ROW)
    rerender(list(8))
    expect(listbox.scrollTop).toBe(TITLE + 6 * ROW)
    rerender(list(7))
    expect(listbox.scrollTop).toBe(TITLE + 6 * ROW)
    // Revenue à la première option, la liste montre aussi le titre de son groupe.
    rerender(list(0))
    expect(listbox.scrollTop).toBe(0)
  })

  it("brings a group's title back into view when the keyboard returns to its first option", () => {
    const both = [issue(1), issue(2), issue(3), person(1), person(2), person(3)]
    const list = (active: number) => (
      <PickList id="pick" options={both} active={active} onPick={vi.fn()} onActive={vi.fn()} />
    )
    const { rerender } = render(list(0))
    const listbox = screen.getByRole("listbox")
    layOut(listbox, 3 * ROW)

    rerender(list(5))
    expect(listbox.scrollTop).toBe(2 * TITLE + 3 * ROW)
    // La première personne est en vue, pas le titre de son groupe : la liste le ramène.
    rerender(list(3))
    expect(listbox.scrollTop).toBe(TITLE + 3 * ROW)
    rerender(list(2))
    expect(listbox.scrollTop).toBe(TITLE + 2 * ROW)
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
    expect(listbox.scrollTop).toBe(TITLE + 1.5 * ROW)
  })
})
