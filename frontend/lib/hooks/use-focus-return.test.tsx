import { afterEach, describe, expect, it } from "vitest"
import { renderHook } from "@testing-library/react"

import { useFocusReturn } from "./use-focus-return"

const added: HTMLElement[] = []
/** Des éléments de la page, hors de tout composant. */
function page(html: string) {
  const box = document.createElement("div")
  box.innerHTML = html
  document.body.append(box)
  added.push(box)
}
const byId = (id: string) => document.getElementById(id) as HTMLElement
/** Le dialogue s'ouvre : `open` passe à vrai. */
function opened() {
  const hook = renderHook(({ open }) => useFocusReturn(open), { initialProps: { open: false } })
  hook.rerender({ open: true })
  return hook.result.current
}
/** L'évènement que Radix envoie au dialogue qui se ferme. */
const closing = () => new Event("focusScope.autoFocusOnUnmount", { cancelable: true })

/** Un dialogue sans déclencheur rend le focus à ce qui l'avait, ou au compositeur. */
describe("useFocusReturn", () => {
  afterEach(() => {
    for (const box of added.splice(0)) box.remove()
  })

  it("gives the focus back to what had it when the dialog opened", () => {
    page('<textarea id="command-bar-input"></textarea><button id="search">Search</button>')
    byId("search").focus()
    const dialog = opened()

    byId("search").blur()
    const event = closing()
    dialog.onCloseAutoFocus(event)

    expect(event.defaultPrevented).toBe(true)
    expect(byId("search")).toHaveFocus()
  })

  it("gives it to the composer when that has left the page", () => {
    page('<textarea id="command-bar-input"></textarea><button id="search">Search</button>')
    byId("search").focus()
    const dialog = opened()

    byId("search").remove()
    dialog.onCloseAutoFocus(closing())

    expect(byId("command-bar-input")).toHaveFocus()
  })

  it("gives it to the button of a menu whose item opened the dialog, the item gone with its menu", () => {
    page(`<button id="more" aria-controls="menu">More</button>
      <div role="menu" id="menu"><div role="menuitem" tabindex="-1" id="item">New project</div></div>`)
    byId("item").focus()
    const dialog = opened()

    byId("menu").remove()
    dialog.onCloseAutoFocus(closing())

    expect(byId("more")).toHaveFocus()
  })

  it("leaves the focus where an action put it", () => {
    page('<textarea id="command-bar-input"></textarea><button id="search">Search</button><input id="name">')
    byId("search").focus()
    const dialog = opened()

    byId("name").focus()
    const event = closing()
    dialog.onCloseAutoFocus(event)

    expect(event.defaultPrevented).toBe(true)
    expect(byId("name")).toHaveFocus()
  })

  it("leaves it on the page when there is nothing to give it to", () => {
    page('<button id="search">Search</button>')
    byId("search").focus()
    const dialog = opened()

    byId("search").remove()
    dialog.onCloseAutoFocus(closing())

    expect(document.activeElement).toBe(document.body)
  })
})
