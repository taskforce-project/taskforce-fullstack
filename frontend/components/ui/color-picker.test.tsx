import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { ColorPicker } from "./color-picker"

const onChange = vi.fn()

function field() {
  render(<ColorPicker value="#2f6bf6" onChange={onChange} />)
  return screen.getByRole("textbox", { name: "Color code" })
}

/** Taper lettre par lettre, comme une personne : le champ voit chaque état intermédiaire. */
function type(input: HTMLElement, text: string) {
  for (let i = 1; i <= text.length; i++) fireEvent.change(input, { target: { value: text.slice(0, i) } })
}

describe("le champ du code couleur", () => {
  beforeEach(() => { onChange.mockClear() })

  it("ne dit rien pendant la frappe, même quand le code est entier, puis une seule fois à Entrée", () => {
    const input = field()
    type(input, "#418b5c")
    expect(input).toHaveValue("#418b5c")
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: "Enter" })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith("#418b5c")
  })

  it("part aussi en quittant le champ, et le dièse s'ajoute tout seul", () => {
    const input = field()
    type(input, "418b5c")
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith("#418b5c")
  })

  it.each(["", "#", "#41", "#418", "#418b5", "#zzzzzz", "red"])("un code qui n'en est pas un (« %s ») ne part pas, et la couleur d'avant revient", (code) => {
    const input = field()
    fireEvent.change(input, { target: { value: code } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(input).toHaveValue("#2f6bf6")

    fireEvent.change(input, { target: { value: code } })
    fireEvent.blur(input)
    expect(input).toHaveValue("#2f6bf6")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("Échap abandonne un code entier", () => {
    const input = field()
    type(input, "#418b5c")
    fireEvent.keyDown(input, { key: "Escape" })
    fireEvent.blur(input)
    expect(input).toHaveValue("#2f6bf6")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("la même couleur, ou un passage sans rien taper, ne part pas", () => {
    const input = field()
    fireEvent.blur(input)
    fireEvent.change(input, { target: { value: "#2F6BF6" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onChange).not.toHaveBeenCalled()
  })

  it("une couleur proposée part au clic", () => {
    field()
    fireEvent.click(screen.getByRole("button", { name: "#418b5c" }))
    expect(onChange).toHaveBeenCalledWith("#418b5c")
  })
})
