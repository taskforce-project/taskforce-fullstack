import { afterEach, describe, expect, it } from "vitest"

import { lowestContrast, tokenContrast } from "./contrast"

/** Un texte dans ses parents, du plus haut au plus proche : `nest("bg-muted", "text-foreground")` rend le texte. */
function nest(...classes: readonly string[]): HTMLElement {
  let node: HTMLElement = document.body
  for (const className of classes) {
    const child = document.createElement("span")
    child.className = className
    node.append(child)
    node = child
  }
  node.textContent = "+3"
  return node
}

/** Le mètre des tests de contraste : il doit retrouver ce qu'axe-core mesure des mêmes couleurs dans un navigateur. */
describe("lowestContrast", () => {
  afterEach(() => document.body.replaceChildren())

  it("finds the ratios axe-core reports, in the light theme", () => {
    expect(lowestContrast(nest("text-muted-foreground/70"), "light", ["background"])).toBeCloseTo(3.68, 1)
    expect(lowestContrast(nest("text-chart-3"), "light", ["background"])).toBeCloseTo(4.14, 1)
    expect(lowestContrast(nest("text-chart-2"), "light", ["background"])).toBeCloseTo(4.17, 1)
  })

  it("reads the dark theme's own tokens, on the page and on a card", () => {
    expect(lowestContrast(nest("text-muted-foreground/70"), "dark", ["background"])).toBeCloseTo(5.11, 1)
    expect(lowestContrast(nest("text-muted-foreground/70"), "dark")).toBeCloseTo(4.98, 1)
  })

  it("lays the parents' backgrounds under the text, and the hover one when the row is hovered", () => {
    expect(lowestContrast(nest("text-subtle"), "light", ["background"])).toBeCloseTo(5.4, 1)
    expect(lowestContrast(nest("hover:bg-muted/60", "text-subtle"), "light", ["background"])).toBeCloseTo(5.13, 1)
    expect(lowestContrast(nest("bg-chart-2/10", "text-subtle"), "light", ["background"])).toBeCloseTo(4.71, 1)
  })

  it("lays a veil, a token with an opacity of its own, like any translucent surface", () => {
    expect(lowestContrast(nest("bg-soft", "text-foreground"), "light", ["background"])).toBeCloseTo(15.19, 1)
    expect(lowestContrast(nest("bg-soft", "text-subtle"), "light", ["background"])).toBeCloseTo(4.54, 1)
    expect(lowestContrast(nest("bg-soft", "text-subtle"), "dark", ["background"])).toBeCloseTo(5.24, 1)
  })

  it("takes the color of the closest parent when the text has none of its own", () => {
    expect(lowestContrast(nest("text-chart-3", "font-mono text-xs"), "light", ["background"])).toBeCloseTo(4.14, 1)
  })

  it("refuses to measure a text without a color", () => {
    expect(() => lowestContrast(nest("text-xs"), "light")).toThrow(/no text color/)
  })

  it("measures two theme colors written as CSS reads them, and refuses anything else", () => {
    expect(tokenContrast("var(--brand)", "var(--background)", "dark")).toBeCloseTo(5.72, 1)
    expect(tokenContrast(" var(--ink-blue) ", "var(--background)", "dark")).toBeCloseTo(10.13, 1)
    expect(() => tokenContrast("#2f6bf6", "var(--background)", "light")).toThrow(/is not a var\(--token\)/)
    expect(() => tokenContrast("", "var(--background)", "light")).toThrow(/is not a var\(--token\)/)
  })
})
