import { afterEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render } from "@testing-library/react"
import { Eye, Send } from "lucide-react"

import { Dial, type DialSegment } from "./dial"
import { usePreferencesStore } from "@/lib/store/preferences-store"

const SEGMENTS: readonly DialSegment[] = [{ key: "read", icon: Eye }, { key: "send", icon: Send, quiet: true }]

const segments = (container: HTMLElement) => [...container.querySelectorAll("[data-slot=dial-segment]")]
const shapeOf = (segment: Element) => segment.querySelector("path")?.getAttribute("d")

/** La roue : un dessin de ce que la liste dit, hors du clavier et des lecteurs d'écran. */
describe("Dial", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    usePreferencesStore.setState({ reducedMotion: false })
  })

  it("stays out of the keyboard and of screen readers", () => {
    const { container } = render(<Dial segments={SEGMENTS} active="read" onPick={() => {}}>1</Dial>)
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true")
    expect(container.querySelectorAll("button, a, [tabindex], [role=button]")).toHaveLength(0)
  })

  it("fills the pointed segment, and only it", () => {
    const { container } = render(<Dial segments={SEGMENTS} active="read">1</Dial>)
    const [read, send] = segments(container)
    expect(read).toHaveAttribute("data-active", "true")
    expect(read.querySelector("path")).toHaveClass("fill-primary")
    expect(send).not.toHaveAttribute("data-active")
    expect(send.querySelector("path")).toHaveClass("fill-block-soft")
  })

  it("has its halo only when asked, and none without a pointed segment", () => {
    const { container, rerender } = render(<Dial segments={SEGMENTS} active="read" />)
    const halo = () => container.querySelector("[data-slot=dial-halo]")
    expect(halo()).toBeNull()
    rerender(<Dial segments={SEGMENTS} active="read" glow />)
    expect(halo()).not.toBeNull()
    rerender(<Dial segments={SEGMENTS} active={null} glow />)
    expect(halo()).toBeNull()
  })

  it("says which segment is under the mouse, then that it left, and which one was picked", () => {
    const onPoint = vi.fn()
    const onPick = vi.fn()
    const { container } = render(<Dial segments={SEGMENTS} active="read" onPoint={onPoint} onPick={onPick} />)

    fireEvent.pointerEnter(segments(container)[1])
    expect(onPoint).toHaveBeenLastCalledWith("send")
    fireEvent.click(segments(container)[1])
    expect(onPick).toHaveBeenCalledWith("send")
    fireEvent.pointerLeave(container.firstElementChild as HTMLElement)
    expect(onPoint).toHaveBeenLastCalledWith(null)
  })

  describe("moving from a segment to another", () => {
    /** Les images à venir, jouées à la main. */
    function frames() {
      const waiting: FrameRequestCallback[] = []
      vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => waiting.push(callback))
      vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {})
      return { play: (at: number) => act(() => waiting.shift()?.(at)), left: () => waiting.length }
    }
    const still = (matches: boolean) => vi.spyOn(window, "matchMedia").mockImplementation((query) => (
      { matches, media: query, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList))

    it("glides, then stops", () => {
      still(false)
      const { container, rerender } = render(<Dial segments={SEGMENTS} active="read" />)
      const { play, left } = frames()
      const start = shapeOf(segments(container)[1])
      rerender(<Dial segments={SEGMENTS} active="send" />)

      play(0)
      play(110)
      const half = shapeOf(segments(container)[1])
      expect(half).not.toBe(start)
      play(400)
      expect(shapeOf(segments(container)[1])).not.toBe(half)
      expect(left()).toBe(0)
    })

    it.each([["the system", true, false], ["the app", false, true]])("jumps when the person asked for no motion to %s", (_, system, app) => {
      still(system)
      usePreferencesStore.setState({ reducedMotion: app })
      const { container, rerender } = render(<Dial segments={SEGMENTS} active="read" />)
      const { play, left } = frames()
      rerender(<Dial segments={SEGMENTS} active="send" />)

      play(0)
      expect(left()).toBe(0)
      const { container: settled } = render(<Dial segments={SEGMENTS} active="send" />)
      expect(shapeOf(segments(container)[1])).toBe(shapeOf(segments(settled)[1]))
    })
  })
})
