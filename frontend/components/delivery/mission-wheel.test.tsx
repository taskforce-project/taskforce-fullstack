import { describe, expect, it, vi } from "vitest"
import { fireEvent, render } from "@testing-library/react"

import { MissionWheel } from "./mission-wheel"
import type { MissionStep, MissionStepKey, MissionStepState } from "@/lib/delivery/mission-sequence"

const step = (key: MissionStepKey, name: string, state: MissionStepState, current = false): MissionStep => ({ key, name, state, sentence: "", lines: [], current })
const STEPS: readonly MissionStep[] = [
  step("understand", "Understand", "done"), step("plan", "Plan", "skipped"), step("do", "Do", "in-progress", true),
  step("check", "Check", "not-started"), step("handover", "Hand over", "not-started"),
]
const DO = STEPS[2]

/** La roue d'une mission : cinq secteurs, celui où elle en est, un nombre vrai au centre. */
describe("MissionWheel", () => {
  const wheel = (over: Partial<Parameters<typeof MissionWheel>[0]> = {}) => {
    const onPoint = vi.fn()
    const { container } = render(<MissionWheel steps={STEPS} shown={DO} figure={{ value: "3", caption: "files changed", unit: "files" }} live onPoint={onPoint} {...over} />)
    return { container, onPoint, segments: [...container.querySelectorAll("[data-slot=dial-segment]")] }
  }

  it("has the five steps, the current one filled, those that didn't happen in the background", () => {
    const { segments } = wheel()
    expect(segments).toHaveLength(5)
    expect(segments.map((segment) => segment.getAttribute("data-active"))).toEqual([null, null, "true", null, null])
    expect(segments.map((segment) => segment.querySelector("path")?.classList.contains("fill-block-soft"))).toEqual([false, true, false, true, true])
  })

  it("shows the number and what it counts: one word on a small wheel, the whole caption on a large one", () => {
    const { container } = wheel()
    const [value, unit, caption] = container.querySelectorAll("span")
    expect(value).toHaveTextContent(/^3$/)
    expect(unit).toHaveTextContent(/^files$/)
    expect(unit).toHaveClass("text-xs", "@min-[660px]:hidden")
    expect(caption).toHaveTextContent(/^files changed$/)
    expect(caption).toHaveClass("hidden", "@min-[660px]:block")
  })

  it("makes a long number smaller", () => {
    const { container } = wheel({ figure: { value: "45/48", caption: "tests passed", unit: "tests" } })
    expect(container.querySelector("span")).toHaveClass("text-sm")
    const { container: longer } = wheel({ figure: { value: "1204/1310", caption: "tests passed", unit: "tests" } })
    expect(longer.querySelector("span")).toHaveClass("text-xs")
  })

  it("says only the name of the step without a known number", () => {
    expect(wheel({ figure: null }).container).toHaveTextContent(/^Do$/)
  })

  it.each([["stopped", "Stopped", false], ["failed", "Failed", true]] as const)("a step that %s says so at the center, without a number", (state, word, red) => {
    const ended = STEPS.map((one) => (one.key === "do" ? { ...one, state } : one))
    const { container, segments } = wheel({ steps: ended, shown: ended[2], live: false })
    // Trois fichiers changés sont vrais, mais ce qu'il faut savoir d'abord est que la mission s'est arrêtée là.
    expect(container).toHaveTextContent(new RegExp(`^Do${word}$`))
    expect(segments[2]).toHaveAttribute("data-active", "true")
    expect(segments[2].querySelector("path")).toHaveClass(red ? "fill-tint-red" : "fill-primary")
    expect(segments[2].querySelector("svg")).toHaveClass(red ? "text-ink-red" : "text-primary-foreground")
  })

  it("keeps a failed step red while another one is shown", () => {
    const failed = STEPS.map((one) => (one.key === "check" ? { ...one, state: "failed" as const } : one))
    const { container, segments } = wheel({ steps: failed })
    expect(segments[3].querySelector("path")).toHaveClass("fill-tint-red")
    expect(segments[2].querySelector("path")).toHaveClass("fill-primary")
    // Le centre dit l'étape montrée, pas l'échec d'une autre.
    expect(container).toHaveTextContent(/^3filesfiles changed$/)
  })

  it("has its halo only while the mission works or waits", () => {
    expect(wheel().container.querySelector("[data-slot=dial-halo]")).not.toBeNull()
    expect(wheel({ live: false }).container.querySelector("[data-slot=dial-halo]")).toBeNull()
  })

  it("tells the list which step the mouse points at", () => {
    const { segments, onPoint } = wheel()
    fireEvent.pointerEnter(segments[0])
    expect(onPoint).toHaveBeenCalledWith("understand")
  })

  it("before the mission starts, says so and fills no segment", () => {
    const queued = STEPS.map((one, index) => ({ ...one, state: "not-started" as const, current: index === 0 }))
    const { container, segments } = wheel({ steps: queued, shown: queued[0], figure: null, live: false })
    expect(container).toHaveTextContent(/^Not started$/)
    expect(segments.some((segment) => segment.hasAttribute("data-active"))).toBe(false)
    // La souris sur une étape à venir dit son nom.
    expect(wheel({ steps: queued, shown: queued[3], figure: null, live: false }).container).toHaveTextContent(/^Check$/)
  })

  it("draws nothing without a step", () => {
    expect(wheel({ shown: undefined }).container).toBeEmptyDOMElement()
  })
})
