import { describe, expect, it } from "vitest"
import { fireEvent, render, screen, within } from "@testing-library/react"

import { MissionStepIcon, MissionSteps, timeOf } from "./mission-steps"
import type { MissionLine, MissionStep, MissionStepState } from "@/lib/delivery/mission-sequence"
import { lowestContrast, THEMES } from "@/lib/__tests__/contrast"

const line = (seq: number, sentence: string, over: Partial<MissionLine> = {}): MissionLine =>
  ({ seq, sentence, raw: `raw ${sentence}`, at: "2026-11-09T00:45:00", failed: false, ...over })

const STEPS: readonly MissionStep[] = [
  { key: "understand", name: "Understand", state: "done", sentence: "Read the issue", lines: [line(1, "Read the issue")], current: false },
  { key: "plan", name: "Plan", state: "skipped", sentence: "Skipped", lines: [], current: false },
  { key: "do", name: "Do", state: "in-progress", sentence: "Wrote c2.md", lines: [line(2, "Wrote c1.md"), line(3, "Wrote c2.md")], current: true },
  { key: "check", name: "Check", state: "not-started", sentence: "Not started", lines: [], current: false },
  { key: "handover", name: "Hand over", state: "not-started", sentence: "Not started", lines: [], current: false },
]

const row = (name: RegExp) => screen.getByRole("button", { name })

/** Le déroulé : cinq lignes, l'étape en cours ouverte, chacune se déplie d'un clic (R138, « Le dessin »). */
describe("MissionSteps", () => {
  it("shows the five steps, with their state and their sentence", () => {
    render(<MissionSteps steps={STEPS} showCommands={false} />)

    const items = screen.getAllByRole("list")[0].children
    expect(items).toHaveLength(5)
    expect(row(/^Done Understand Read the issue/)).toHaveAttribute("aria-expanded", "false")
    expect(items[1]).toHaveTextContent("PlanSkipped")
    expect(row(/^In progress Do Wrote c2.md/)).toHaveAttribute("aria-expanded", "true")
    expect(items[3]).toHaveTextContent("CheckNot started")
    expect(within(items[3] as HTMLElement).getByRole("img", { name: "Not started" })).toBeInTheDocument()
  })

  it("a step with nothing to show doesn't pretend it unfolds", () => {
    render(<MissionSteps steps={STEPS} showCommands={false} />)

    expect(screen.queryByRole("button", { name: /Plan Skipped/ })).toBeNull()
    expect(screen.queryByRole("button", { name: /Check/ })).toBeNull()
    expect(screen.getAllByRole("button")).toHaveLength(2)
  })

  it("opens the current step, and only it", () => {
    render(<MissionSteps steps={STEPS} showCommands={false} />)

    expect(screen.getByText("Wrote c1.md")).toBeInTheDocument()
    expect(screen.getAllByText("Read the issue")).toHaveLength(1)
  })

  it("unfolds a step on a click, and folds it back", () => {
    render(<MissionSteps steps={STEPS} showCommands={false} />)

    fireEvent.click(row(/^Done Understand/))
    expect(screen.getAllByText("Read the issue")).toHaveLength(2)
    expect(row(/^Done Understand/)).toHaveAttribute("aria-expanded", "true")

    fireEvent.click(row(/^Done Understand/))
    expect(screen.getAllByText("Read the issue")).toHaveLength(1)
  })

  it("keeps a step the person closed closed when the mission moves on, and follows otherwise", () => {
    const { rerender } = render(<MissionSteps steps={STEPS} showCommands={false} />)
    fireEvent.click(row(/^In progress Do/))
    expect(screen.queryByText("Wrote c1.md")).toBeNull()

    const moved = STEPS.map((step) => step.key === "understand" ? { ...step, current: true } : step)
    rerender(<MissionSteps steps={moved} showCommands={false} />)

    expect(screen.queryByText("Wrote c1.md")).toBeNull()
    expect(row(/^Done Understand/)).toHaveAttribute("aria-expanded", "true")
  })

  it("reads repeated sentences once, with their number", () => {
    const repeated = [{ ...STEPS[2], lines: [line(1, "Commented on the issue"), line(2, "Commented on the issue"), line(3, "Commented on the issue")] }]
    render(<MissionSteps steps={repeated} showCommands={false} />)

    expect(screen.getAllByText(/^Commented on the issue/)).toHaveLength(1)
    expect(screen.getByText("· 3 times")).toBeInTheDocument()
  })

  it("the switch brings the raw lines with their times, one by one", () => {
    const repeated = [{ ...STEPS[2], lines: [line(1, "Commented on the issue", { raw: "taskforce: add_comment {1}" }), line(2, "Commented on the issue", { raw: "taskforce: add_comment {2}" })] }]
    render(<MissionSteps steps={repeated} showCommands />)

    expect(screen.getByText("taskforce: add_comment {1}")).toBeInTheDocument()
    expect(screen.getByText("taskforce: add_comment {2}")).toBeInTheDocument()
    expect(screen.getAllByText(timeOf("2026-11-09T00:45:00"))).toHaveLength(2)
  })

  it("shows no raw line when the switch is off", () => {
    render(<MissionSteps steps={STEPS} showCommands={false} />)
    expect(screen.queryByText("raw Wrote c1.md")).toBeNull()
  })

  it("marks a line that failed", () => {
    render(<MissionSteps steps={[{ ...STEPS[2], lines: [line(1, "That didn't work", { failed: true })] }]} showCommands={false} />)
    expect(screen.getByText("That didn't work")).toHaveClass("text-destructive")
  })

  it("marks a line the person has to check, apart from a failure", () => {
    render(<MissionSteps steps={[{ ...STEPS[2], lines: [line(1, "Check it before you merge", { toCheck: true })] }]} showCommands={false} />)
    expect(screen.getByText("Check it before you merge")).toHaveClass("text-ink-yellow")
  })

  it("keeps a long step short, the latest lines first in view, and shows the rest on a click", () => {
    const lines = Array.from({ length: 11 }, (_, i) => line(i, `Wrote f${i}.md`))
    render(<MissionSteps steps={[{ ...STEPS[2], lines }]} showCommands={false} />)

    expect(screen.queryByText("Wrote f2.md")).toBeNull()
    expect(screen.getByText("Wrote f3.md")).toBeInTheDocument()
    expect(screen.getByText("Wrote f10.md")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Show 3 earlier" }))
    expect(screen.getByText("Wrote f0.md")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /earlier/ })).toBeNull()
  })

  // Revue axe-core de la vue de travail : au gris à 70 %, « No tests » tenait 3,58:1 en clair, de 4,2 à 4,5:1 en sombre.
  it.each(THEMES)("keeps the sentence of every step readable in the %s theme, a step skipped or not started too (WCAG AA)", (theme) => {
    const steps = STEPS.map((step) => step.key === "check" ? { ...step, state: "skipped" as MissionStepState, sentence: "No tests" } : step)
    render(<MissionSteps steps={steps} showCommands={false} />)

    const sentences = ["Read the issue", "Skipped", "Wrote c2.md", "No tests", "Not started"].flatMap((sentence) => screen.getAllByText(sentence))
    expect(sentences).toHaveLength(6)
    for (const sentence of sentences) expect(lowestContrast(sentence, theme)).toBeGreaterThanOrEqual(4.5)
  })

  describe("what waits for the person", () => {
    const waiting = STEPS.map((step) => step.key === "do" ? { ...step, state: "waiting" as MissionStepState, sentence: "Wants to run a script" } : step)

    it("shows inside its step, and the step stays open until it's answered", () => {
      render(<MissionSteps steps={waiting} showCommands={false} waiting={<p>The request</p>} />)
      expect(screen.getByText("The request")).toBeInTheDocument()

      fireEvent.click(row(/^Waiting for you Do/))

      expect(screen.getByText("The request")).toBeInTheDocument()
      expect(row(/^Waiting for you Do/)).toHaveAttribute("aria-expanded", "true")
    })

    it("names the wait for a teammate", () => {
      render(<MissionSteps steps={waiting} showCommands={false} waitingLabel="Waiting for an answer" />)
      expect(row(/^Waiting for an answer Do/)).toBeInTheDocument()
    })

    it("a request waiting in a step with no line yet opens it", () => {
      const first = STEPS.map((step) => step.key === "plan" ? { ...step, state: "waiting" as MissionStepState, sentence: "Wants to run a script" } : step)
      render(<MissionSteps steps={first} showCommands={false} waiting={<p>The request</p>} />)

      expect(row(/^Waiting for you Plan/)).toHaveAttribute("aria-expanded", "true")
      expect(screen.getByText("The request")).toBeInTheDocument()
    })

    it("a hand-over waiting for a review has no request to hold: it folds", () => {
      const review = STEPS.map((step) => step.key === "handover" ? { ...step, state: "waiting" as MissionStepState, current: true, lines: [line(9, "Wrote its account")] } : { ...step, current: false })
      render(<MissionSteps steps={review} showCommands={false} />)

      fireEvent.click(row(/^Waiting for you Hand over/))
      expect(screen.queryByText("Wrote its account")).toBeNull()
    })
  })
})

describe("MissionStepIcon", () => {
  it.each([
    ["not-started", "Not started"], ["in-progress", "In progress"], ["waiting", "Waiting for you"], ["done", "Done"],
    ["skipped", "Did not happen"], ["failed", "Failed"], ["stopped", "Stopped"],
  ] as const)("names %s for a screen reader and on hover", (state, label) => {
    render(<MissionStepIcon state={state} label={label} />)
    const icon = screen.getByRole("img", { name: label })
    expect(icon).toHaveAttribute("title", label)
    expect(icon).toHaveAttribute("data-state", state)
  })

  it("doesn't spin under reduced motion", () => {
    const { container } = render(<MissionStepIcon state="in-progress" label="x" />)
    expect(container.querySelector("svg")).toHaveClass("motion-reduce:animate-none")
  })
})

describe("timeOf", () => {
  it("says nothing without a time", () => {
    expect(timeOf(null)).toBe("")
  })
})
