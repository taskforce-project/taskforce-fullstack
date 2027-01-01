import { act, render, screen } from "@testing-library/react"
import { useRef } from "react"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { useStaysInView } from "./use-stays-in-view"

function Row() {
  const ref = useRef<HTMLDivElement>(null)
  return <div ref={ref} data-testid="row">{useStaysInView(ref) ? "in view" : "in its place"}</div>
}

const size = (element: Element, height: number) => {
  Object.defineProperty(element, "offsetHeight", { value: height, configurable: true })
  Object.defineProperty(element, "clientHeight", { value: height, configurable: true })
}

describe("useStaysInView: the row stays at the bottom of the pane while there is room to read", () => {
  const original = globalThis.ResizeObserver
  let measure: () => void
  let watched: Set<Element>
  let stopped: boolean

  beforeEach(() => {
    watched = new Set()
    stopped = false
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) { measure = () => act(() => callback([], this as unknown as ResizeObserver)) }
      observe(element: Element) { watched.add(element) }
      unobserve(element: Element) { watched.delete(element) }
      disconnect() { stopped = true }
    } as unknown as typeof ResizeObserver
  })
  afterEach(() => { globalThis.ResizeObserver = original })

  it("stays up to a third of the pane; higher (a large text, a low window), it keeps its place", () => {
    render(<div data-testid="pane" style={{ overflowY: "auto" }}><section><Row /></section></div>)
    const row = screen.getByTestId("row")
    size(screen.getByTestId("pane"), 600)

    size(row, 200)
    measure()
    expect(row).toHaveTextContent("in view")
    size(row, 201)
    measure()
    expect(row).toHaveTextContent("in its place")
    size(screen.getByTestId("pane"), 900)
    measure()
    expect(row).toHaveTextContent("in view")
  })

  it("follows the block that scrolls when it changes, and stops with the row", () => {
    const { unmount } = render(<div data-testid="outer" style={{ overflowY: "auto" }}><div data-testid="inner"><Row /></div></div>)
    const [outer, inner] = [screen.getByTestId("outer"), screen.getByTestId("inner")]
    size(outer, 900)
    size(inner, 300)
    size(screen.getByTestId("row"), 150)
    measure()
    expect(watched.has(outer)).toBe(true)
    expect(screen.getByTestId("row")).toHaveTextContent("in view")

    inner.style.overflowY = "auto"
    measure()
    expect(watched.has(inner)).toBe(true)
    expect(watched.has(outer)).toBe(false)
    expect(screen.getByTestId("row")).toHaveTextContent("in its place")

    unmount()
    expect(stopped).toBe(true)
  })

  it("reads the page when nothing scrolls around the row", () => {
    render(<Row />)
    measure()
    expect(watched.has(document.documentElement)).toBe(true)
  })
})
