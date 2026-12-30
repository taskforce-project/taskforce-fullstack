import { describe, expect, it } from "vitest"

import { CONSTANTS_EN } from "@/lib/constants_en"
import { missionFigure, type FigureFacts } from "./mission-figures"
import type { MissionStep, MissionStepKey, MissionStepState } from "./mission-sequence"

const t = CONSTANTS_EN.missionSequence.figures
const ORDER: readonly MissionStepKey[] = ["understand", "plan", "do", "check", "handover"]

const step = (key: MissionStepKey, state: MissionStepState = "done"): MissionStep => ({ key, name: key, state, sentence: "", lines: [], current: false })
const facts = (over: Partial<Omit<FigureFacts, "sequence">> & { states?: Partial<Record<MissionStepKey, MissionStepState>>; filesRead?: number | null } = {}): FigureFacts => ({
  run: over.run ?? { status: "RUNNING", tests: null, outcome: null },
  sequence: { steps: ORDER.map((key) => step(key, over.states?.[key])), filesRead: over.filesRead ?? null },
  changes: over.changes,
  pending: over.pending ?? [],
})
const file = (path: string) => ({
  path, status: "modified" as const, added: 1, removed: 0, binary: false, truncated: false, withheld: false, revision: "r", reverting: false, error: null, updatedAt: null,
})
const tests = (over: object = {}) => ({ command: "npm test", ran: true, passed: true, passedCount: 48, total: 48, ...over })

/** Le nombre du moyeu : vrai, ou absent. */
describe("missionFigure", () => {
  it("counts the files read, in the singular too", () => {
    expect(missionFigure("understand", facts({ filesRead: 6 }), t)).toEqual({ value: "6", caption: "files read", unit: "files" })
    expect(missionFigure("understand", facts({ filesRead: 1 }), t)).toEqual({ value: "1", caption: "file read", unit: "file" })
  })

  it("has no number when it isn't known, nor zero, nor for a plan", () => {
    expect(missionFigure("understand", facts(), t)).toBeNull()
    expect(missionFigure("understand", facts({ filesRead: 0 }), t)).toBeNull()
    expect(missionFigure("plan", facts({ filesRead: 3 }), t)).toBeNull()
    expect(missionFigure("do", facts(), t)).toBeNull()
    expect(missionFigure("do", facts({ changes: { mode: null, files: [], more: 0 } }), t)).toBeNull()
    expect(missionFigure("do", facts({ changes: { mode: "repo", files: [], more: 0 } }), t)).toBeNull()
  })

  it("counts the files the runner saw change, those past the cap of the list too", () => {
    expect(missionFigure("do", facts({ changes: { mode: "repo", files: [file("a"), file("b")], more: 40 } }), t)).toEqual({ value: "42", caption: "files changed", unit: "files" })
  })

  it("has no number for a step that didn't happen", () => {
    const changes = { mode: "repo" as const, files: [file("a")], more: 0 }
    expect(missionFigure("do", facts({ changes, states: { do: "not-started" } }), t)).toBeNull()
    expect(missionFigure("do", facts({ changes, states: { do: "skipped" } }), t)).toBeNull()
  })

  it.each([
    ["all of them", tests(), { value: "48", caption: "tests passed", unit: "tests" }],
    ["one test", tests({ passedCount: 1, total: 1 }), { value: "1", caption: "test passed", unit: "test" }],
    ["a success with skipped tests", tests({ passedCount: 45 }), { value: "45/48", caption: "tests passed", unit: "tests" }],
    ["a failure", tests({ passed: false, passedCount: 45 }), null],
    ["a failure of them all", tests({ passed: false, passedCount: 0 }), null],
    ["a failure though every test passed", tests({ passed: false }), null],
    ["an unknown count", tests({ passedCount: null, total: null }), null],
    ["tests that did not run", tests({ ran: false }), null],
    ["tests older than the files", tests({ stale: true }), null],
    ["no test at all", tests({ passedCount: 0, total: 0 }), null],
  ])("says how many tests passed: %s", (_, ran, figure) => {
    expect(missionFigure("check", facts({ run: { status: "RUNNING", tests: ran, outcome: null } }), t)).toEqual(figure)
  })

  it("never says passed beside a step that failed, even when its tests passed", () => {
    expect(missionFigure("check", facts({ run: { status: "FAILED", tests: tests(), outcome: null }, states: { check: "failed" } }), t)).toBeNull()
  })

  it("counts the requests of the step that waits, and says for whom", () => {
    const waiting = { states: { do: "waiting" as const }, changes: { mode: "repo" as const, files: [file("a")], more: 0 } }
    expect(missionFigure("do", facts({ ...waiting, pending: [{ canDecide: true }] }), t)).toEqual({ value: "1", caption: "request for you", unit: "request" })
    expect(missionFigure("do", facts({ ...waiting, pending: [{ canDecide: true }, { canDecide: false }] }), t)).toEqual({ value: "2", caption: "requests waiting", unit: "requests" })
  })

  it("hands over files to review, then files changed once the person judged", () => {
    const changes = { mode: "repo" as const, files: [file("a"), file("b"), file("c")], more: 0 }
    const over = (outcome: "APPLIED" | null) => facts({ changes, run: { status: "DONE", tests: null, outcome }, states: { handover: outcome ? "done" : "waiting" } })
    expect(missionFigure("handover", over(null), t)).toEqual({ value: "3", caption: "files to review", unit: "files" })
    expect(missionFigure("handover", over("APPLIED"), t)).toEqual({ value: "3", caption: "files changed", unit: "files" })
    expect(missionFigure("handover", facts({ changes, states: { handover: "failed" } }), t)).toBeNull()
  })
})
