import { describe, expect, it } from "vitest"

import { CONSTANTS_EN } from "@/lib/constants_en"
import { treeCheck, type TreeFaultKind } from "@/lib/evidence/verifier/tree"
import { chained } from "./__tests__/records"
import { verificationPage } from "./verification"
import { checkRecord } from "./verification-check"
import { alertLines, alertTitle, verdictLines, type Line } from "./verification-words"

/**
 * Un dossier dont l'arbre du travail se contredit : le vérificateur du runner échoue dessus, la page le met dans l'alerte,
 * sans dire que quelqu'un l'a changé dans cette ligne. Ce qui a pu se perdre est une réserve.
 */

const t = CONSTANTS_EN.verification
type Ev = { type: string; data: Record<string, unknown>; actor?: { kind: string; id: string } }

const START: Ev = { type: "mission.started", data: { mission: 42, workspace: "acme" } }
const END: Ev = { type: "mission.ended", data: { status: "DONE" } }
const launch = (agent: number, call: number): Ev => ({ type: "agent.started", actor: { kind: "agent", id: "claude-code" }, data: { agent, call } })
const decided = (call: number, agent?: number): Ev => ({ type: "action.decided", actor: { kind: "rule", id: "read" },
  data: { kind: "decision", tool: "Read", effect: "allow", call, ...(agent ? { agent } : {}) } })

const verdict = async (events: Ev[]): Promise<Line[]> => {
  const file = chained([START, ...events], { format: "taskforce-evidence/2" })
  return verdictLines(verificationPage(file, await checkRecord(file, null)), t)
}
const texts = (lines: readonly Line[]) => lines.map((l) => l.text)

describe("a record whose work tree contradicts itself", () => {
  it("is an alert, that names the event and accuses no one", async () => {
    const alert = alertLines(await verdict([decided(1), launch(1, 1), decided(2, 7), END]))
    expect(texts(alert)).toContain("Event 4: it names sub-agent 7, which this record never launches. The record contradicts itself.")
  })

  it("has its own title and first line: it never says that someone changed the record", async () => {
    const file = { ...chained([START, decided(1), launch(1, 1), decided(2, 7), END], { format: "taskforce-evidence/2" }),
      mission: { id: 42, workspace: "acme" } }
    const lines = verdictLines(verificationPage(file, await checkRecord(file, null)), t)
    const alert = alertLines(lines)
    expect(texts(alert)).toEqual(["Event 4: it names sub-agent 7, which this record never launches. The record contradicts itself."])
    expect(alertTitle(alert, t)).toEqual({ title: "This record contradicts itself", says: "What the record says:" })
    expect(lines[0]?.text).toMatch(/, but it contradicts itself: see above\.$/)
    expect(texts(lines).join(" ")).not.toMatch(/changed after it was written/)
    // A rule that was not followed besides changes nothing; a line that says the record changed keeps the title that says so.
    expect(alertTitle([...alert, { text: "a", alert: true, rule: true }], t)).toEqual(t.contradictsItself)
    expect(alertTitle([...alert, { text: "a", alert: true }], t)).toEqual(t.changedRecord)
  })

  it.each([[1, "Event 2: TaskForce could not read which agent this comes from. It may not be the main agent."],
    [2, "2 events: TaskForce could not read which agent they come from. It may not be the main agent."]])(
    "says that the place of %i events is unknown, without an alert", async (count, said) => {
      const lost: Ev = { type: "action.decided", actor: { kind: "rule", id: "read" }, data: { kind: "decision", tool: "Read", unplaced: true } }
      const lines = await verdict([...Array.from({ length: count }, () => lost), END])
      expect(texts(lines)).toContain(said)
      expect(texts(alertLines(lines))).not.toContain(said)
    })

  it("says nothing when the tree agrees", async () => {
    const lines = await verdict([decided(1), launch(1, 1), decided(2, 1), END])
    expect(texts(lines).join(" ")).not.toMatch(/contradicts itself|may be among them/)
  })

  it("is a reserve, not an alert, when the missing event may have been lost", async () => {
    const gap: Ev = { type: "note", actor: { kind: "server", id: "taskforce" }, data: { kind: "gap", from: 1, to: 2 } }
    const lines = await verdict([gap, decided(2, 7), END])
    const said = "Event 3: it names sub-agent 7, which this record never launches. Events are missing from this record, or the mission has not ended: it may be among them."
    expect(texts(lines)).toContain(said)
    expect(texts(alertLines(lines))).not.toContain(said)
  })

  it.each([[6, "1 more event says something else that does not go together."], [8, "3 more events say something else that does not go together."]])(
    "names five of %i contradictions, and counts the others", async (count, more) => {
      const alert = texts(alertLines(await verdict([...Array.from({ length: count }, (_, i) => decided(i + 1, 7)), END])))
      expect(alert.filter((text) => text.endsWith("The record contradicts itself."))).toHaveLength(5)
      expect(alert).toContain(more)
    })

  it("has words for everything the verifier can find", () => {
    const events = chained([START, launch(1, 1), END], { format: "taskforce-evidence/2" }).events
    expect(treeCheck(events as unknown as Parameters<typeof treeCheck>[0]).faults).toEqual([])
    const words: Record<TreeFaultKind, string> = t.verdict.treeFaults
    for (const said of Object.values(words)) expect(said).toMatch(/^[a-z].*[^.]$/)
  })
})
