import { act, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ThinkingBar, TokenMeter } from "@/components/chat"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/** Ce qui bouge par JavaScript pendant une réponse : le CSS ne l'arrête pas, le réglage doit le faire ici. */
describe("the chat under reduced motion", () => {
  const still = (on: boolean) => usePreferencesStore.setState({ reducedMotion: on })
  beforeEach(() => still(false))
  afterEach(() => {
    still(false)
    vi.restoreAllMocks()
  })

  it("the waiting line is plain text next to a still ring", () => {
    const { container, unmount } = render(<ThinkingBar label="Reading the project" />)
    // Avec le mouvement : une lettre par élément, et un dessin qui s'anime seul.
    expect(screen.queryByText("Reading the project")).toBeNull()
    expect(container.querySelector("animateTransform")).not.toBeNull()
    unmount()

    still(true)
    const { container: calm } = render(<ThinkingBar label="Reading the project" />)
    expect(screen.getByText("Reading the project")).toBeInTheDocument()
    expect(screen.getByRole("progressbar")).toBeInTheDocument()
    expect(calm.querySelector("animate, animateTransform")).toBeNull()
  })

  it("the counter shows its new number at once", () => {
    const waiting: FrameRequestCallback[] = []
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => waiting.push(callback))
    still(true)
    const { container, rerender } = render(<TokenMeter value={100} />)
    rerender(<TokenMeter value={900} />)
    act(() => waiting.shift()?.(performance.now()))
    expect(container).toHaveTextContent("900")
    expect(waiting).toHaveLength(0)
  })
})
