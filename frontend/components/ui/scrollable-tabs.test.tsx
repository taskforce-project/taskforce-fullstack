import { describe, expect, it } from "vitest"
import { act, render, screen } from "@testing-library/react"

import { ScrollableTabs } from "./scrollable-tabs"

/** Une boîte posée à la main : happy-dom ne met rien en page. */
const rect = (left: number, right: number) =>
  ({ left, right, top: 0, bottom: 40, width: right - left, height: 40, x: left, y: 0, toJSON: () => null }) as DOMRect

function tabs(active: string) {
  return ["Board", "Workflow", "List", "Settings"].map((name) => (
    <button key={name} type="button" aria-current={name === active ? "page" : undefined}>{name}</button>
  ))
}

/** La bande d'onglets d'un projet (R161, M9) : l'onglet de la page se lit en entier, jamais sous un chevron. */
describe("ScrollableTabs", () => {
  it("brings the page's tab out from under the right chevron, whole", () => {
    const realRect = HTMLElement.prototype.getBoundingClientRect
    // La bande fait 200 px ; « Workflow » finit à 230 px, sous le chevron de droite et au-delà.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.getAttribute("aria-current") === "page") return rect(150, 230)
      if (this.classList.contains("overflow-x-auto")) return rect(0, 200)
      return realRect.call(this)
    }
    try {
      render(<ScrollableTabs activeKey="/workflow">{tabs("Workflow")}</ScrollableTabs>)
      const strip = screen.getByRole("button", { name: "Workflow" }).parentElement as HTMLElement
      // 230 - (200 - 32) : la fin de l'onglet passe le chevron.
      expect(strip.scrollLeft).toBe(62)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = realRect
    }
  })

  it("covers whole the tab the edge would cut: it reads entirely, or not at all", () => {
    const realRect = HTMLElement.prototype.getBoundingClientRect
    const spots: Record<string, DOMRect> = { Board: rect(0, 90), Workflow: rect(90, 150), List: rect(150, 230), Settings: rect(230, 310) }
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.classList.contains("overflow-x-auto")) return rect(0, 200)
      return spots[this.textContent ?? ""] ?? realRect.call(this)
    }
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth")
    const seen = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth")
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => 310 })
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 200 })
    try {
      render(<ScrollableTabs activeKey="/">{tabs("Board")}</ScrollableTabs>)
      // « List » dépasse le bord à 200 px : le chevron couvre depuis la fin de « Workflow », à 150 px.
      expect(screen.getByRole("button", { name: "Scroll right" })).toHaveStyle({ width: "50px" })
      expect(screen.queryByRole("button", { name: "Scroll left" })).toBeNull()

      const strip = screen.getByRole("button", { name: "Board" }).parentElement as HTMLElement
      strip.scrollLeft = 60
      act(() => { strip.dispatchEvent(new Event("scroll")) })
      // Rien n'est décalé ici : le premier onglet entier après le chevron est « Workflow », à 90 px.
      expect(screen.getByRole("button", { name: "Scroll left" })).toHaveStyle({ width: "90px" })
    } finally {
      HTMLElement.prototype.getBoundingClientRect = realRect
      if (width) Object.defineProperty(HTMLElement.prototype, "scrollWidth", width)
      if (seen) Object.defineProperty(HTMLElement.prototype, "clientWidth", seen)
    }
  })

  it("leaves the strip where it is when the page's tab already reads whole, or when nothing is laid out", () => {
    render(<ScrollableTabs activeKey="/">{tabs("Board")}</ScrollableTabs>)
    const strip = screen.getByRole("button", { name: "Board" }).parentElement as HTMLElement
    expect(strip.scrollLeft).toBe(0)
  })
})
