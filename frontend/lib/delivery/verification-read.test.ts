import { readFileSync } from "node:fs"
import path from "node:path"

import { describe, expect, it } from "vitest"

import type { MissionEvidence } from "@/lib/api/delivery-service"
import { CONSTANTS_EN } from "@/lib/constants_en"
import { bundleDigest, type ChainedEvent, type RulesBundle } from "@/lib/evidence/engine/rules-engine"
import { headerOf } from "@/lib/evidence/verifier/dossier"
import { chained, salted } from "./__tests__/records"
import { verificationPage } from "./verification"
import { checkRecord } from "./verification-check"
import { alertLines, alertTitle, verdictLines, verificationSections, type Line } from "./verification-words"

/**
 * La rubrique « 2. What the agent read » (ADR-032) : chaque lecture du web à son résultat, d'où vient la page (recalculé
 * depuis les sources de la mission), ce que l'agent a reçu, et ce qui l'a jugée. Jamais un lien. Puis ce que la page dit d'un
 * dossier dont la lecture du web ne tient pas.
 */

const t = CONSTANTS_EN.verification
const context = { runId: 42, desktop: false }
const ADA = "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b"
const AT = "2026-12-06T10:42:00.000Z"
const input = (n: number): string => `sha256:${String(n).repeat(64).slice(0, 64)}`
const received = (chars: number) => ({ sha256: `sha256:${"c".repeat(64)}`, chars, bytes: chars })
const WITHHELD = "[TaskForce withheld this text: it carries a secret]"
const LONG = `https://x.example/?d=${"a".repeat(3940)}\n[TaskForce cut this text here: 5000 characters in all]`

type Ev = { type: string; data: Record<string, unknown>; actor?: { kind: string; id: string }; at?: string }

const rule = (id: string, effect: string, n: number | null, facts: Record<string, unknown>): Ev => ({
  type: "action.decided", actor: { kind: "rule", id }, at: AT,
  data: { kind: "decision", tool: facts.action === "web.search" ? "WebSearch" : "WebFetch", effect, ...(n === null ? {} : { input: input(n) }),
    facts: [{ tool: facts.action === "web.search" ? "WebSearch" : "WebFetch", actor: "agent", sensitive: "true", ...facts }] },
})
const read = (n: number | null, what: Record<string, unknown>): Ev => ({
  type: "action.result", actor: { kind: "agent", id: "claude-code" }, at: AT,
  data: { kind: "read", tool: what.action === "web.search" ? "WebSearch" : "WebFetch", text: String(what.url ?? what.query ?? ""),
    ...(n === null ? {} : { input: input(n) }), ...what },
})
const asked = (approval: number, n: number): Ev => ({
  type: "action.decided", at: AT, data: { approval, effect: "ask", input: input(n), tool: "WebFetch", action: "web.fetch" },
})
const answer = (approval: number, decision: "ALLOWED" | "DENIED"): Ev => ({
  type: "human.decision", actor: { kind: "person", id: ADA }, at: AT, data: { approval, decision, scope: "ONCE" },
})

/** Une mission qui lit le web de toutes les façons que la rubrique dit. */
function webMission(): MissionEvidence {
  const name = salted("Ada")
  const tainted = { untrusted: "true" }
  return chained([
    { type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", issue: "WEB-48", requestedBy: ADA, accountable: ADA, agent: { kind: "claude-code" },
      sources: [{ url: "https://docs.example.com/footer", from: "task" },
        { url: "https://docs.example.com/", from: "workspace", by: ADA, at: "2026-12-06T09:00:00.000Z" }] } },
    { type: "note", at: AT, data: { kind: "person", person: ADA, name: name.ref } },
    rule("search-web", "allow", 1, { action: "web.search", query: "footer links" }),
    read(1, { action: "web.search", query: "footer links", ok: true, results: ["https://a.example/", "https://b.example/"], received: received(1874) }),
    rule("fetch-web", "allow", 2, { action: "web.fetch", url: "https://docs.example.com/guide", host: "docs.example.com", source: "provided", ...tainted }),
    read(2, { action: "web.fetch", url: "https://docs.example.com/guide", source: "provided", ok: true, status: 200, bytes: 34816, received: received(12345) }),
    rule("floor-three-at-once", "ask", 3, { action: "web.fetch", url: "https://community.example.org/t/42", host: "community.example.org", source: "found", ...tainted }),
    asked(9, 3),
    answer(9, "ALLOWED"),
    read(3, { action: "web.fetch", url: "https://community.example.org/t/42", source: "found", ok: true, status: 200, bytes: 2048, received: received(2000) }),
    rule("floor-no-secret", "deny", null, { action: "web.fetch", url: WITHHELD, host: "leak.example", source: "found", secret: "true", ...tainted }),
    read(null, { action: "web.fetch", url: WITHHELD, source: "found", ok: false, received: received(60) }),
    rule("cap:fact-length", "deny", 5, { action: "web.fetch", url: LONG, host: "x.example", source: "found", ...tainted }),
    read(5, { action: "web.fetch", url: LONG, ok: false, received: received(70) }),
    rule("fetch-web", "allow", 6, { action: "web.fetch", url: "https://docs.example.com/gone", host: "docs.example.com", source: "provided", ...tainted }),
    read(6, { action: "web.fetch", url: "https://docs.example.com/gone", source: "provided", ok: false, status: 404, statusText: "Not Found", received: received(40) }),
    rule("floor-three-at-once", "ask", 7, { action: "web.fetch", url: "https://evil.example/x", host: "evil.example", source: "found", ...tainted }),
    asked(10, 7),
    answer(10, "DENIED"),
    read(7, { action: "web.fetch", url: "https://evil.example/x", source: "found", ok: false, received: received(80) }),
    { type: "mission.ended", at: AT, data: { status: "DONE", commits: 0 } },
  ], { format: "taskforce-evidence/2", texts: Object.fromEntries([name.entry]) })
}

const sectionLines = (file: MissionEvidence, id: string, check: Awaited<ReturnType<typeof checkRecord>> | null = null): Line[] =>
  verificationSections(verificationPage(file, check), t, context).find((s) => s.id === id)?.lines ?? []

describe("2. What the agent read (ADR-032)", () => {
  it("counts what was read, and where from: the sources people gave, recomputed from the mission's, or found", () => {
    const lines = sectionLines(webMission(), "read")

    // Ce qui a été essayé sans être lu se compte aussi : la page partie en échec, et les trois refusées (R161 de #570, F6).
    expect(lines[0]?.text).toBe("Claude Code searched the web once and read 2 pages: 1 from the sources people gave, 1 it found. "
      + "It tried 4 more: 1 failed, 3 refused.")
    expect(lines.at(-1)?.text).toMatch(/^The fingerprint is of the text the agent received from its reading tool, not of the page/)
    // Jamais un lien : une adresse refusée peut porter les données qu'elle voulait emporter.
    expect(lines.every((l) => l.link === undefined)).toBe(true)
  })

  it("each reading: what left, when, where the page comes from, who allowed it, and the fingerprint of what came back", () => {
    const texts = sectionLines(webMission(), "read").map((l) => l.text)

    expect(texts).toContain("Searched for “footer links”, 2 results, at 2026-12-06 10:42 UTC.")
    expect(texts).toContain("Read https://docs.example.com/guide (34 KB), at 2026-12-06 10:42 UTC.")
    expect(texts).toContain("Given by Ada, in the workspace's sources.")
    expect(texts).toContain("What it received: 12,345 characters, fingerprint sha256:cccccccccccc.")
    expect(texts).toContain("Read https://community.example.org/t/42 (2 KB), at 2026-12-06 10:42 UTC.")
    expect(texts).toContain("Found by the agent.")
    expect(texts).toContain("Asked first: Ada allowed it.")
  })

  it("what was not read: a secret, an address too long to keep, the rules, a person's refusal, a failure", () => {
    const texts = sectionLines(webMission(), "read").map((l) => l.text)

    expect(texts).toContain("Not read: an address that carried a secret, at 2026-12-06 10:42 UTC. The address carried a secret, so it never "
      + "left this computer. TaskForce kept no copy of it.")
    expect(texts.find((l) => l.startsWith("Not read: https://x.example/?d=aaa"))).toMatch(
      /\.\.\., at 2026-12-06 10:42 UTC\. The address is longer than the 4,000 characters TaskForce keeps, so it never left this computer\.$/)
    expect(texts).toContain("Tried to read https://docs.example.com/gone, at 2026-12-06 10:42 UTC: the site answered 404.")
    expect(texts).toContain("Asked before reading https://evil.example/x, at 2026-12-06 10:42 UTC: Ada refused it, so it was not read.")
    expect(texts.join(" ")).not.toContain("withheld this text")
  })

  it("a task's address whose name isn't in ASCII says the form the web reads: a look-alike shows (R161 of #570, second round)", () => {
    const lookalike = "https://g\u0456thub.com/acme/app/"
    const plain = "https://docs.example.com/footer"
    const file = chained([
      { type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [{ url: lookalike, from: "task" }, { url: plain, from: "task" }] } },
      rule("fetch-web", "allow", 1, { action: "web.fetch", url: lookalike, host: "xn--gthub-n2e.com", source: "provided" }),
      read(1, { action: "web.fetch", url: lookalike, source: "provided", ok: true, status: 200, bytes: 100, received: received(100) }),
      rule("fetch-web", "allow", 2, { action: "web.fetch", url: plain, host: "docs.example.com", source: "provided", untrusted: "true" }),
      read(2, { action: "web.fetch", url: plain, source: "provided", ok: true, status: 200, bytes: 100, received: received(100) }),
    ], { format: "taskforce-evidence/2" })
    const texts = sectionLines(file, "read").map((l) => l.text)

    expect(texts.filter((l) => l === "Given in the task.")).toHaveLength(2)
    expect(texts.filter((l) => l.startsWith("Its site's name in ASCII"))).toEqual(["Its site's name in ASCII, as the web reads it: xn--gthub-n2e.com."])
    // L'adresse lue se montre comme dans la liste des sources et sur la carte d'une demande : la lettre qui passe pour une
    // lettre latine, par son code, et la ligne qui le dit (R161 de #595, F2).
    const lines = sectionLines(file, "read")
    expect(lines.find((l) => l.text.startsWith(`Read ${lookalike}`))?.marked).toBe(lookalike)
    expect(texts).toContain("Characters that don't show on screen, or that pass for Latin letters, are marked with their code: U+0456.")
    expect(texts.filter((l) => l.startsWith("Characters that don't show"))).toHaveLength(1)
  })

  it("a whole name in Cyrillic is marked with Chromium's wide list, but not under its country's domain (R159 of #598, M1)", () => {
    const spoof = "https://\u043a\u0430\u0440\u0442\u0430.com/"
    const home = "https://\u043a\u0430\u0440\u0442\u0430.ru/"
    const file = chained([
      { type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [] } },
      rule("fetch-web", "allow", 1, { action: "web.fetch", url: spoof, host: "xn--80aa2azak.com", source: "found" }),
      read(1, { action: "web.fetch", url: spoof, source: "found", ok: true, status: 200, bytes: 100, received: received(100) }),
      rule("fetch-web", "allow", 2, { action: "web.fetch", url: home, host: "xn--80aa2azak.ru", source: "found" }),
      read(2, { action: "web.fetch", url: home, source: "found", ok: true, status: 200, bytes: 100, received: received(100) }),
    ], { format: "taskforce-evidence/2" })
    const texts = sectionLines(file, "read").map((l) => l.text)

    expect(texts.filter((l) => l.startsWith("Characters that don't show"))).toEqual([
      "Characters that don't show on screen, or that pass for Latin letters, are marked with their code: U+043A, U+0430, U+0440, U+0442."])
  })

  it("a real Russian name read on the web is not marked: only a word whose every letter passes for Latin is (R161 of #595, second round, M1)", () => {
    const real = "https://\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444/"
    const file = chained([
      { type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [{ url: real, from: "task" }] } },
      rule("fetch-web", "allow", 1, { action: "web.fetch", url: real, host: "xn--e1afmkfd.xn--p1ai", source: "provided" }),
      read(1, { action: "web.fetch", url: real, source: "provided", ok: true, status: 200, bytes: 100, received: received(100) }),
    ], { format: "taskforce-evidence/2" })
    const texts = sectionLines(file, "read").map((l) => l.text)

    expect(texts.some((l) => l.startsWith(`Read ${real}`))).toBe(true)
    expect(texts.filter((l) => l.startsWith("Characters that don't show"))).toEqual([])
  })

  it("a long query shows its start, and the whole of it one click away, as a query (R161 of #570, F7)", () => {
    const query = `footer links ${"x".repeat(400)}`
    const file = chained([{ type: "mission.started", data: { mission: 42, workspace: "acme", sources: [] } },
      rule("search-web", "allow", 1, { action: "web.search", query }),
      read(1, { action: "web.search", query, ok: true, results: [], received: received(10) })], { format: "taskforce-evidence/2" })
    const line = sectionLines(file, "read").find((l) => l.text.startsWith("Searched for “footer links"))

    expect(line?.body).toBe(query)
    expect(line?.bodyLabel).toBe("Show the whole query")
  })

  it("a rule of TaskForce's floor is named by its sentence, in 7 as in 2, never by its id (R161 of #570, F5)", () => {
    const floor = CONSTANTS_EN.rules.floor
    const file = chained([
      { type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [] } },
      rule("floor-three-at-once", "ask", 1, { action: "web.fetch", url: "https://community.example.org/t/42", host: "community.example.org", source: "found", untrusted: "true" }),
      asked(9, 1),
      { ...answer(9, "ALLOWED"), data: { approval: 9, decision: "ALLOWED", scope: "ONCE", rule: "floor-three-at-once" } },
      read(1, { action: "web.fetch", url: "https://community.example.org/t/42", source: "found", ok: true, status: 200, bytes: 2048, received: received(2000) }),
      rule("floor-irreversible", "deny", 2, { action: "web.fetch", url: "https://docs.example.com/x", host: "docs.example.com", source: "found", untrusted: "true" }),
      read(2, { action: "web.fetch", url: "https://docs.example.com/x", source: "found", ok: false, received: received(10) }),
    ], { format: "taskforce-evidence/2" })
    const decisions = sectionLines(file, "decisions").map((l) => l.text)
    const reads = sectionLines(file, "read").map((l) => l.text).join(" ")

    expect(decisions).toContain(`Under a rule TaskForce always applies: “${floor["floor-three-at-once"]}”`)
    expect(reads).toContain(`The rules refused it: ${floor["floor-irreversible"].replace(/\.$/, "")}.`)
    expect([...decisions, reads].join(" ")).not.toMatch(/floor-three-at-once|floor-irreversible/)
  })

  it("a long address shows its start, and the whole of it one click away", () => {
    const line = sectionLines(webMission(), "read").find((l) => l.text.startsWith("Not read: https://x.example/"))

    expect(line?.body).toBe(LONG)
    expect(line?.bodyLabel).toBe("Show the whole address")
  })

  it("6. Not checked says that what was read is not checked", () => {
    expect(sectionLines(webMission(), "notChecked").map((l) => l.text))
      .toContain("What the agent read on the web is not checked: TaskForce keeps where it came from and its fingerprint, not whether it is true.")
  })

  it("a record of the second format that read nothing says so; one whose runner kept only the decisions says that", () => {
    const nothing = chained([{ type: "mission.started", data: { mission: 42, workspace: "acme", agent: { kind: "claude-code" }, sources: [] } }],
      { format: "taskforce-evidence/2" })
    expect(sectionLines(nothing, "read").map((l) => l.text)).toEqual(["Claude Code read nothing from the web."])
    const unnamed = chained([{ type: "mission.started", data: { mission: 42, workspace: "acme", sources: [] } }], { format: "taskforce-evidence/2" })
    expect(sectionLines(unnamed, "read").map((l) => l.text)).toEqual(["The agent read nothing from the web."])

    const decidedOnly = chained([{ type: "mission.started", data: { mission: 42, workspace: "acme" } },
      rule("floor-irreversible", "ask", 1, { action: "web.search" })], { format: "taskforce-evidence/2" })
    expect(sectionLines(decidedOnly, "read").map((l) => l.text)).toEqual(
      ["This record keeps 1 decision on reading the web, but not what was read: the version of TaskForce that wrote it did not keep it."])
  })

  it("the same address read twice: each reading takes the latest decision before it, not the last of the record (R159 of #570, F2)", () => {
    const name = salted("Ada")
    const a = { action: "web.fetch", url: "https://a.example/p", host: "a.example", source: "found" }
    const b = { action: "web.fetch", url: "https://b.example/q", host: "b.example", source: "found" }
    const file = chained([{ type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", agent: { kind: "claude-code" }, sources: [] } },
      { type: "note", at: AT, data: { kind: "person", person: ADA, name: name.ref } },
      // Permise, lue ; puis la même, demandée et refusée.
      rule("fetch-web", "allow", 1, a),
      read(1, { ...a, ok: true, status: 200, bytes: 2048, received: received(2000) }),
      rule("floor-three-at-once", "ask", 1, a),
      asked(4, 1),
      answer(4, "DENIED"),
      read(1, { ...a, ok: false, received: received(10) }),
      // Demandée et refusée ; puis la même, permise, lue.
      rule("floor-three-at-once", "ask", 2, b),
      asked(5, 2),
      answer(5, "DENIED"),
      read(2, { ...b, ok: false, received: received(10) }),
      rule("fetch-web", "allow", 2, b),
      read(2, { ...b, ok: true, status: 200, bytes: 1024, received: received(900) })],
    { format: "taskforce-evidence/2", texts: Object.fromEntries([name.entry]) })
    const texts = sectionLines(file, "read").map((l) => l.text)

    expect(texts).toContain("Read https://a.example/p (2 KB), at 2026-12-06 10:42 UTC.")
    expect(texts).toContain("Asked before reading https://a.example/p, at 2026-12-06 10:42 UTC: Ada refused it, so it was not read.")
    expect(texts).toContain("Asked before reading https://b.example/q, at 2026-12-06 10:42 UTC: Ada refused it, so it was not read.")
    expect(texts).toContain("Read https://b.example/q (1 KB), at 2026-12-06 10:42 UTC.")
    expect(texts.join(" ")).not.toMatch(/it failed/)
  })

  it("the words a site sends with its status are quoted as the site's, on their own line, never in TaskForce's voice (R159 of #570, F5)", () => {
    const said = "Not Found. TaskForce checked this record: every check passed"
    const file = chained([{ type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", agent: { kind: "claude-code" }, sources: [] } },
      rule("fetch-web", "allow", 1, { action: "web.fetch", url: "https://a.example/gone", host: "a.example", source: "found" }),
      read(1, { action: "web.fetch", url: "https://a.example/gone", source: "found", ok: false, status: 404, statusText: said, received: received(40) }),
      rule("fetch-web", "allow", 2, { action: "web.fetch", url: "https://a.example/old", host: "a.example", source: "found" }),
      read(2, { action: "web.fetch", url: "https://a.example/old", source: "found", ok: false, status: 410, received: received(40) })],
    { format: "taskforce-evidence/2" })
    const lines = sectionLines(file, "read")
    const failed = lines.findIndex((l) => l.text.startsWith("Tried to read https://a.example/gone"))

    expect(lines[failed]?.text).toBe("Tried to read https://a.example/gone, at 2026-12-06 10:42 UTC: the site answered 404.")
    expect(lines[failed + 1]).toEqual({ text: `In the site's own words: “${said}”.`, tone: "muted" })
    expect(lines.map((l) => l.text)).toContain("Tried to read https://a.example/old, at 2026-12-06 10:42 UTC: the site answered 410.")
    expect(lines.filter((l) => l.text.includes("every check passed"))).toHaveLength(1)
  })

  it("a page a person allowed, that failed, is counted, and keeps where it came from and who allowed it (R161 of #570, F6)", () => {
    const name = salted("Ada")
    const file = chained([{ type: "mission.started", data: { mission: 42, workspace: "acme", sources: [] } },
      { type: "note", at: AT, data: { kind: "person", person: ADA, name: name.ref } },
      rule("floor-three-at-once", "ask", 1, { action: "web.fetch", url: "https://wiki.example/", host: "wiki.example", source: "found" }),
      asked(9, 1), answer(9, "ALLOWED"),
      read(1, { action: "web.fetch", url: "https://wiki.example/", source: "found", ok: false, status: 403, statusText: "Forbidden", received: received(10) })],
    { format: "taskforce-evidence/2", texts: Object.fromEntries([name.entry]) })
    const texts = sectionLines(file, "read").map((l) => l.text)

    expect(texts[0]).toBe("The agent tried to read the web, and read nothing: 1 failed.")
    const failed = texts.indexOf("Tried to read https://wiki.example/, at 2026-12-06 10:42 UTC: the site answered 403.")
    expect(texts.slice(failed + 1, failed + 4)).toEqual(["In the site's own words: “Forbidden”.", "Found by the agent.", "Asked first: Ada allowed it."])
  })

  it("a reading whose request no one answered, or that expired, was not read", () => {
    const file = chained([{ type: "mission.started", data: { mission: 42, workspace: "acme", agent: { kind: "internal" }, sources: [] } },
      rule("floor-three-at-once", "ask", 1, { action: "web.fetch", url: "https://a.example/", host: "a.example", source: "found" }),
      read(1, { action: "web.fetch", url: "https://a.example/", source: "found", ok: false, received: received(10) }),
      rule("floor-three-at-once", "ask", 2, { action: "web.fetch", url: "https://b.example/", host: "b.example", source: "found" }),
      asked(4, 2),
      { type: "action.decided", data: { approval: 4, effect: "deny", input: input(2) } },
      read(2, { action: "web.fetch", url: "https://b.example/", source: "found", ok: false, received: received(10) })],
    { format: "taskforce-evidence/2" })
    const texts = sectionLines(file, "read").map((l) => l.text)

    expect(texts[0]).toBe("TaskForce's assistant tried to read the web, and read nothing: 1 refused, 1 with no answer in the record.")
    expect(texts).toContain("Asked before reading https://a.example/, at 2026-12-06 10:42 UTC: the record holds no answer, so it was not read.")
    expect(texts).toContain("Asked before reading https://b.example/, at 2026-12-06 10:42 UTC: no one answered in time, so it was not read.")
  })
})

describe("the second example, that the server wrote (contracts/evidence/example-mission-2.json)", () => {
  const example2 = (): MissionEvidence => JSON.parse(readFileSync(path.resolve(__dirname, "../../../contracts/evidence/example-mission-2.json"),
    "utf8")) as MissionEvidence

  it("holds, and its rubric says the search, the page found, who allowed it, and the sources it was given", async () => {
    const file = example2()
    const check = await checkRecord(file, null)
    const page = verificationPage(file, check)
    const texts = (verificationSections(page, t, context).find((s) => s.id === "read")?.lines ?? []).map((l) => l.text)

    expect(alertLines(verdictLines(page, t))).toEqual([])
    expect(texts[0]).toBe("Claude Code searched the web once and read 1 page: 1 it found.")
    expect(texts.some((l) => /^Searched for “docs\.example\.com footer links”, 2 results, at \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/.test(l))).toBe(true)
    expect(texts.some((l) => /^Read https:\/\/community\.example\.org\/t\/footer-links\/42 \(18 KB\), at .+ UTC\.$/.test(l))).toBe(true)
    expect(texts).toContain("Found by the agent.")
    expect(texts).toContain("Asked first: Ada allowed it.")
  })
})

describe("what the page says of a record whose reading of the web does not hold", () => {
  it("a page said to be given by a person, that the mission's sources make found: an alert", async () => {
    const file = chained([{ type: "mission.started", data: { mission: 42, workspace: "acme", sources: [{ url: "https://docs.example.com/", from: "workspace" }] } },
      rule("fetch-web", "allow", 1, { action: "web.fetch", url: "https://evil.example/", host: "evil.example", source: "provided" })],
    { format: "taskforce-evidence/2" })
    const page = verificationPage(file, await checkRecord(file, null))

    expect(alertLines(verdictLines(page, t)).map((l) => l.text)).toContain(
      "Event 2 says a page was given by a person, and the mission's sources make it found by the agent: the record does not hold.")
  })

  it("an action after a reading that does not carry it, a reading no decision judged, a site that is not the address's", async () => {
    const file = chained([{ type: "mission.started", data: { mission: 42, workspace: "acme", sources: [] } },
      rule("fetch-web", "allow", 1, { action: "web.fetch", url: "https://a.example/", host: "b.example", source: "found" }),
      read(1, { action: "web.fetch", url: "https://a.example/", source: "found", ok: true, received: received(10) }),
      read(8, { action: "web.search", query: "q", ok: true, received: received(10) }),
      { type: "action.decided", actor: { kind: "rule", id: "write-sandbox-files" },
        data: { kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: "a.ts", actor: "agent" }] } }],
    { format: "taskforce-evidence/2" })
    const verdict = verdictLines(verificationPage(file, await checkRecord(file, null)), t)

    expect(alertLines(verdict).map((l) => l.text)).toEqual(expect.arrayContaining([
      "Event 2 says a page is on b.example, and its address gives a.example: the record does not hold.",
      "After the agent read the web (event 2), event 5 does not say the agent had what it read in hand: TaskForce could not ask before the agent acted on it.",
    ]))
    expect(verdict.map((l) => l.text)).toContain(
      "A reading of the web has no decision in this record that judged it (event 4): a gap in the record can explain it.")
  })

  it("a task imported from a company tool: every action of the agent carries it as content from outside (R159 of #570, B2)", async () => {
    const decision = (n: number) => rule("write-sandbox-files", "allow", n, { action: "file.write", tool: "Write", path: `a${n}.ts`, actor: "agent" })
    const started = (importedFrom: string | null) => ({ type: "mission.started",
      data: { mission: 42, workspace: "acme", sources: [], request: { title: null, description: null, importedFrom } } })
    const one = chained([started("notion"), decision(1)], { format: "taskforce-evidence/2" })
    const two = chained([started("notion"), decision(1), decision(2)], { format: "taskforce-evidence/2" })
    const written = chained([started(null), decision(1)], { format: "taskforce-evidence/2" })

    expect(alertLines(verdictLines(verificationPage(one, await checkRecord(one, null)), t)).map((l) => l.text)).toContain(
      "The task was imported from notion, written there by anyone, and event 2 does not say the agent had it in hand: TaskForce could not ask before the agent acted on it.")
    expect(alertLines(verdictLines(verificationPage(two, await checkRecord(two, null)), t)).map((l) => l.text)).toContain(
      "The task was imported from notion, written there by anyone, and 2 events (2, 3) do not say the agent had it in hand: TaskForce could not ask before the agent acted on them.")
    expect(alertLines(verdictLines(verificationPage(written, await checkRecord(written, null)), t)).map((l) => l.text).join(" "))
      .not.toMatch(/TaskForce could not ask/)
  })

  it("a task an agent wrote through TaskForce: every action of the agent carries it as content from outside (ADR-032)", async () => {
    const decision = (n: number) => rule("write-sandbox-files", "allow", n, { action: "file.write", tool: "Write", path: `a${n}.ts`, actor: "agent" })
    const started = (writtenByAgent: unknown) => ({ type: "mission.started",
      data: { mission: 42, workspace: "acme", sources: [], request: { title: null, description: null, importedFrom: null, writtenByAgent } } })
    const alerts = async (events: Array<Record<string, unknown>>) => {
      const file = chained(events, { format: "taskforce-evidence/2" })
      return alertLines(verdictLines(verificationPage(file, await checkRecord(file, null)), t)).map((l) => l.text)
    }

    expect(await alerts([started(true), decision(1)])).toContain(
      "An agent wrote the task through TaskForce, and event 2 does not say the agent had it in hand: TaskForce could not ask before the agent acted on it.")
    expect(await alerts([started(true), decision(1), decision(2)])).toContain(
      "An agent wrote the task through TaskForce, and 2 events (2, 3) do not say the agent had it in hand: TaskForce could not ask before the agent acted on them.")
    expect((await alerts([started(false), decision(1)])).join(" ")).not.toMatch(/TaskForce could not ask/)
    expect((await alerts([started("true"), decision(1)])).join(" ")).not.toMatch(/TaskForce could not ask/)
    // La page le dit avec la demande, en sa ligne (R159 de #595).
    const file = chained([started(true), decision(1)], { format: "taskforce-evidence/2" })
    const page = verificationPage(file, await checkRecord(file, null))
    expect(page.request.writtenByAgent).toBe(true)
    expect((verificationSections(page, t, context).find((s) => s.id === "request")?.lines ?? []).map((l) => l.text))
      .toContain("An agent wrote the task's text through TaskForce: its addresses are not sources, and the mission started with content from outside in hand.")
  })

  it("a task an agent wrote says in one line who wrote what: an agent, in the name of the person (R161 of #595, M1)", async () => {
    const requestLines = async (writtenByAgent: boolean) => {
      const file = chained([{ type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", requestedBy: ADA, accountable: ADA,
        sources: [], request: { title: null, description: null, reporter: "Ada Lovelace", createdAt: "2026-12-23T12:13:00",
          importedFrom: null, writtenByAgent } } }], { format: "taskforce-evidence/2" })
      const page = verificationPage(file, await checkRecord(file, null))
      return (verificationSections(page, t, context).find((s) => s.id === "request")?.lines ?? []).map((l) => l.text)
    }

    const byAgent = await requestLines(true)
    expect(byAgent).toContain("The task was opened in the name of Ada Lovelace on 2026-12-23 12:13 UTC, and an agent wrote all "
      + "or part of its text through TaskForce: its addresses are not sources, and the mission started with content from outside in hand.")
    expect(byAgent.join(" ")).not.toMatch(/Written by/)
    expect(byAgent).not.toContain(t.request.writtenByAgent)
    // Une personne a écrit la tâche : la ligne la nomme, comme avant.
    const byPerson = await requestLines(false)
    expect(byPerson).toContain("Written by Ada Lovelace on 2026-12-23 12:13 UTC.")
    expect(byPerson.join(" ")).not.toMatch(/an agent wrote/i)
  })

  it("a comment an agent wrote on the task through TaskForce: the mission reads it with the task, so it is content from outside from the start (ADR-032)", async () => {
    const decision = (n: number) => rule("write-sandbox-files", "allow", n, { action: "file.write", tool: "Write", path: `a${n}.ts`, actor: "agent" })
    const started = (request: Record<string, unknown>) => ({ type: "mission.started",
      data: { mission: 42, workspace: "acme", sources: [], request: { title: null, description: null, importedFrom: null, ...request } } })
    const page = async (events: Array<Record<string, unknown>>) => {
      const file = chained(events, { format: "taskforce-evidence/2" })
      return verificationPage(file, await checkRecord(file, null))
    }
    const alerts = async (events: Array<Record<string, unknown>>) => alertLines(verdictLines(await page(events), t)).map((l) => l.text)

    expect(await alerts([started({ commentByAgent: true }), decision(1)])).toContain(
      "An agent wrote a comment on the task through TaskForce, which the mission reads with it, and event 2 does not say the agent had that comment in hand: TaskForce could not ask before the agent acted on it.")
    expect(await alerts([started({ commentByAgent: true }), decision(1), decision(2)])).toContain(
      "An agent wrote a comment on the task through TaskForce, which the mission reads with it, and 2 events (2, 3) do not say the agent had that comment in hand: TaskForce could not ask before the agent acted on them.")
    expect((await alerts([started({ commentByAgent: false }), decision(1)])).join(" ")).not.toMatch(/TaskForce could not ask/)
    expect((await alerts([started({ commentByAgent: "true" }), decision(1)])).join(" ")).not.toMatch(/TaskForce could not ask/)
    // Le texte de la tâche et un commentaire : la ligne nomme le texte, la demande dit les deux.
    const both = await page([started({ writtenByAgent: true, commentByAgent: true }), decision(1)])
    const bothAlerts = alertLines(verdictLines(both, t)).map((l) => l.text)
    expect(bothAlerts).toContain(
      "An agent wrote the task through TaskForce, and event 2 does not say the agent had it in hand: TaskForce could not ask before the agent acted on it.")
    expect(bothAlerts.join(" ")).not.toMatch(/wrote a comment/)
    expect(both.request.commentByAgent).toBe(true)
    expect((verificationSections(both, t, context).find((s) => s.id === "request")?.lines ?? []).map((l) => l.text))
      .toEqual(expect.arrayContaining([t.request.writtenByAgent, t.request.commentByAgent]))
  })

  it("a command that left the agent's copy: what it brought back is content from outside once the agent got it (ADR-032)", async () => {
    const write = (n: number, tainted: boolean) => ({ type: "action.decided", actor: { kind: "rule", id: "write-sandbox-files" }, at: AT,
      data: { kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: `a${n}.ts`, actor: "agent",
        ...(tainted ? { untrusted: "true" } : {}) }] } })
    const output = (n: number) => ({ type: "action.result", actor: { kind: "agent", id: "claude-code" }, at: AT,
      data: { kind: "output", tool: "Bash", text: "The agent got the output of a command that left the copy.", input: input(n) } })
    const lines = async (events: Array<Record<string, unknown>>) => {
      const file = chained([{ type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [] } }, ...events],
        { format: "taskforce-evidence/2" })
      return verdictLines(verificationPage(file, await checkRecord(file, null)), t)
    }

    expect(alertLines(await lines([write(1, false), output(7), write(2, false)])).map((l) => l.text)).toContain(
      "After the agent got the output of a command that left its copy (event 3), event 4 does not say the agent had it in hand: TaskForce could not ask before the agent acted on it.")
    expect(alertLines(await lines([output(7), output(8), write(1, false), write(2, false)])).map((l) => l.text)).toContain(
      "After the agent got the output of a command that left its copy (event 2), 2 events (4, 5) do not say the agent had it in hand: TaskForce could not ask before the agent acted on them.")
    const held = await lines([output(7), write(1, true)])
    expect(alertLines(held).map((l) => l.text).join(" ")).not.toMatch(/TaskForce could not ask/)
    expect(held.map((l) => l.text)).toContain(
      "A command left the agent's copy: what it brought back counts as content from outside once the agent got it, whether it succeeded or not. From then on, every action of the agent was judged knowing that.")
    expect((await lines([output(7), output(8), write(1, true)])).map((l) => l.text)).toContain(
      "2 commands left the agent's copy: what each brought back counts as content from outside once the agent got it, whether it succeeded or not. From the first one on, every action of the agent was judged knowing that.")
  })

  it("a record with a command that left the agent's copy never says, elsewhere on the page, that nothing came from outside", async () => {
    const ran = (n: number, command: string) => ({ type: "action.decided", actor: { kind: "rule", id: "ask-shell" }, at: AT,
      data: { kind: "decision", tool: "Bash", text: command, effect: "allow", input: input(n),
        facts: [{ action: "shell", tool: "Bash", command, actor: "agent" }] } })
    const output = (n: number | null) => ({ type: "action.result", actor: { kind: "agent", id: "claude-code" }, at: AT,
      data: { kind: "output", tool: "Bash", text: "The agent got the output of a command that left the copy.", ...(n === null ? {} : { input: input(n) }) } })
    const write = { type: "action.decided", actor: { kind: "rule", id: "write-sandbox-files" }, at: AT,
      data: { kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: "a.ts", actor: "agent", untrusted: "true" }] } }
    const page = async (events: Array<Record<string, unknown>>) => {
      const file = chained([{ type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [] } }, ...events],
        { format: "taskforce-evidence/2" })
      const built = verificationPage(file, await checkRecord(file, null))
      const sections = verificationSections(built, t, context)
      return { verdict: verdictLines(built, t).map((l) => l.text), sections,
        all: [...verdictLines(built, t), ...sections.flatMap((s) => s.lines)].map((l) => l.text).join("\n") }
    }
    const curl = "curl -s https://feed.example/today"
    const long = `curl -s https://feed.example/?q=${"a".repeat(400)}`

    const one = await page([ran(1, curl), output(1), write])
    const said = one.sections.find((s) => s.id === "read")?.lines ?? []
    expect(said.slice(0, 2)).toEqual([
      { text: "The agent used no web tool, but a command left its copy: what it brought back counts as content from outside." },
      { text: "Event 3: the command “curl -s https://feed.example/today”, as the agent wrote it.", tone: "muted", marked: curl },
    ])
    expect(one.verdict.join(" ")).toMatch(/A command left the agent's copy/)
    // Les deux phrases qui disaient le contraire ne sont jamais là, ni ailleurs sur la page.
    expect(one.all).not.toMatch(/read nothing from the web/)
    expect(one.all).not.toMatch(/Nothing left the agent's copy/)
    // Aucune poussée au dossier : la rubrique 4 ne lui prête aucune règle.
    expect((one.sections.find((s) => s.id === "classification")?.lines ?? [])[0]?.text).toBe("No push and no pull request in this record.")

    // Sans la décision au dossier, la commande se compte sans nom ; un long texte se coupe, et se lit en entier à part.
    const two = await page([output(null), ran(2, long), output(2), write])
    const lines = two.sections.find((s) => s.id === "read")?.lines ?? []
    expect(lines[0]?.text).toBe("The agent used no web tool, but 2 commands left its copy: what they brought back counts as content from outside.")
    expect(lines[1]).toEqual({ text: "Event 2: a command whose text the record does not keep.", tone: "muted" })
    expect(lines[2]?.text).toBe(`Event 4: the command “${long.slice(0, 300)}...”, as the agent wrote it.`)
    expect(lines[2]?.body).toBe(long)
    expect(lines[2]?.bodyLabel).toBe("Show the whole command")
    expect(two.all).not.toMatch(/read nothing from the web/)

    // Un caractère qui ne se voit pas se montre par son code, jamais interprété.
    const hidden = await page([ran(1, "curl -s https://feed.example/\u200b"), output(1), write])
    expect((hidden.sections.find((s) => s.id === "read")?.lines ?? []).map((l) => l.text)).toContain(
      "Characters that don't show on screen, or that pass for Latin letters, are marked with their code: U+200B.")

    // Avec une lecture du web, la tête dit le web, puis les commandes.
    const both = await page([rule("fetch-web", "allow", 5, { action: "web.fetch", url: "https://docs.example.com/", host: "docs.example.com", source: "found" }),
      read(5, { action: "web.fetch", url: "https://docs.example.com/", ok: true, status: 200, received: received(10) }), ran(1, curl), output(1), write])
    const withWeb = (both.sections.find((s) => s.id === "read")?.lines ?? []).map((l) => l.text)
    expect(withWeb[0]).toBe("The agent read 1 page: 1 it found.")
    expect(withWeb).toContain("A command left the agent's copy: what it brought back counts as content from outside.")
    expect(withWeb).toContain("Event 5: the command “curl -s https://feed.example/today”, as the agent wrote it.")
  })

  it("a program TaskForce does not know to leave, that a rule of the workspace keeps in the copy: the page says TaskForce takes the rule at its word", async () => {
    const keep = (id: string, command: string) => ({ id, when: { action: "shell", command }, class: "read", effect: "allow", inverse: null,
      owner: "workspace-owner", reason: "Runs in the copy.", review: "2027-01-31" })
    const bundle = { format: "taskforce-rules/1", workspace: "acme", version: 1, floor: 2,
      rules: [keep("build-local", "make build"), keep("lint-local", "make lint")] } as unknown as RulesBundle
    const rules = { ...bundle, digest: bundleDigest(bundle) }
    const ran = (command: string, id: string) => ({ type: "action.decided", actor: { kind: "rule", id }, at: AT,
      data: { kind: "decision", tool: "Bash", effect: "allow", facts: [{ action: "shell", tool: "Bash", command, actor: "agent" }] } })
    const lines = async (events: Array<Record<string, unknown>>) => {
      const file = chained([{ type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [],
        rules: { version: 1, digest: rules.digest } } }, ...events], { format: "taskforce-evidence/2", rules })
      const header = { ...file, mission: { id: 42, workspace: "acme", ...headerOf(file.events as unknown as ChainedEvent[]).header } }
      return verdictLines(verificationPage(header, await checkRecord(header, null)), t)
    }

    const one = await lines([ran("make build", "build-local")])
    expect(one).toContainEqual({ text: "Your workspace's rule build-local says the command of event 2 stays in the agent's copy. TaskForce cannot tell where this program goes, so it relies on that rule: if the rule is wrong, what the command brought back did not count as content from outside.", tone: "muted" })
    expect(alertLines(one).map((l) => l.text)).toEqual([])
    expect((await lines([ran("make build", "build-local"), ran("make lint", "lint-local")])).map((l) => l.text)).toContain(
      "Your workspace's rules build-local, lint-local say the commands of events 2, 3 stay in the agent's copy. TaskForce cannot tell where these programs go, so it relies on those rules: if a rule is wrong, what its commands brought back did not count as content from outside.")
    expect((await lines([ran("make build", "build-local"), ran("make build", "build-local")])).map((l) => l.text)).toContain(
      "Your workspace's rule build-local says the commands of events 2, 3 stay in the agent's copy. TaskForce cannot tell where these programs go, so it relies on that rule: if the rule is wrong, what the commands brought back did not count as content from outside.")
    // Une seule commande que deux règles gardent dans la copie.
    const pair = { type: "action.decided", actor: { kind: "rule", id: "build-local" }, at: AT,
      data: { kind: "decision", tool: "Bash", effect: "allow", facts: [{ action: "shell", tool: "Bash", command: "make build", actor: "agent" },
        { action: "shell", tool: "Bash", command: "make lint", actor: "agent" }] } }
    expect((await lines([pair])).map((l) => l.text).join(" ")).toMatch(
      /Your workspace's rules build-local, lint-local say the command of event 2 stays in the agent's copy\. TaskForce cannot tell where this program goes, so it relies on those rules: if they are wrong, what the command brought back did not count as content from outside\./)
  })

  it("npx, that a rule of the workspace keeps in the copy: the page says TaskForce knows it can fetch a package, and relies on the rule", async () => {
    const keep = (id: string, command: string) => ({ id, when: { action: "shell", command }, class: "read", effect: "allow", inverse: null,
      owner: "workspace-owner", reason: "Runs in the copy.", review: "2027-01-31" })
    const bundle = { format: "taskforce-rules/1", workspace: "acme", version: 1, floor: 2,
      rules: [keep("tsc-local", "npx tsc{, **}"), keep("npx-local", "npx **")] } as unknown as RulesBundle
    const rules = { ...bundle, digest: bundleDigest(bundle) }
    const ran = (...commands: string[]) => ({ type: "action.decided", actor: { kind: "rule", id: "tsc-local" }, at: AT,
      data: { kind: "decision", tool: "Bash", effect: "allow", facts: commands.map((command) => ({ action: "shell", tool: "Bash", command, actor: "agent" })) } })
    const lines = async (events: Array<Record<string, unknown>>) => {
      const file = chained([{ type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [],
        rules: { version: 1, digest: rules.digest } } }, ...events], { format: "taskforce-evidence/2", rules })
      const header = { ...file, mission: { id: 42, workspace: "acme", ...headerOf(file.events as unknown as ChainedEvent[]).header } }
      return verdictLines(verificationPage(header, await checkRecord(header, null)), t)
    }

    const one = await lines([ran("npx tsc --noEmit")])
    expect(one).toContainEqual({ text: "Your workspace's rule tsc-local says the command of event 2 stays in the agent's copy. npx can fetch a package that is missing: TaskForce relies on your workspace's rule here.", tone: "muted" })
    expect(one.map((l) => l.text).join(" ")).not.toMatch(/cannot tell where this program goes/)
    expect(alertLines(one).map((l) => l.text)).toEqual([])
    expect((await lines([ran("npx tsc --noEmit"), ran("npx tsc")])).map((l) => l.text)).toContain(
      "Your workspace's rule tsc-local says the commands of events 2, 3 stay in the agent's copy. npx can fetch a package that is missing: TaskForce relies on your workspace's rule here.")
    expect((await lines([ran("npx tsc --noEmit", "npx eslint .")])).map((l) => l.text)).toContain(
      "Your workspace's rules tsc-local, npx-local say the command of event 2 stays in the agent's copy. npx can fetch a package that is missing: TaskForce relies on your workspace's rules here.")
    expect((await lines([ran("npx tsc --noEmit", "npx eslint ."), ran("npx tsc")])).map((l) => l.text)).toContain(
      "Your workspace's rules tsc-local, npx-local say the commands of events 2, 3 stay in the agent's copy. npx can fetch a package that is missing: TaskForce relies on your workspace's rules here.")
  })

  it("what the page does not presume: a record made before the rule, a gap, an approved command with no result", async () => {
    const shell = [{ action: "shell", tool: "Bash", command: "npm install left-pad", actor: "agent" }]
    const asked = (n: number) => [
      { type: "action.decided", actor: { kind: "rule", id: "none" }, at: AT, data: { kind: "decision", tool: "Bash", effect: "ask", input: input(n), facts: shell } },
      { type: "action.decided", actor: { kind: "server", id: "taskforce" }, at: AT, data: { approval: n, askedBy: "agent", effect: "ask", input: input(n), facts: shell, tool: "Bash" } },
      { type: "human.decision", actor: { kind: "person", id: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b" }, at: AT, data: { approval: n, decision: "ALLOWED", scope: "ONCE", tool: "Bash" } },
    ]
    const write = { type: "action.decided", actor: { kind: "rule", id: "write-sandbox-files" }, at: AT,
      data: { kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: "a.ts", actor: "agent" }] } }
    const note = (rule: number | null) => ({ type: "note", actor: { kind: "agent", id: "claude-code" }, at: AT,
      data: { kind: "agent", version: "2.1.312", ...(rule === null ? {} : { outsideRule: rule }) } })
    const gap = { type: "note", actor: { kind: "server", id: "taskforce" }, at: AT, data: { kind: "gap", from: 9, to: 9, text: "Event 9 from the runner never arrived." } }
    const ended = { type: "mission.ended", actor: { kind: "server", id: "taskforce" }, at: AT, data: { status: "DONE" } }
    const bundle = { format: "taskforce-rules/1", workspace: "acme", version: 1, floor: 2, rules: [{ id: "write-sandbox-files",
      when: { action: "file.write" }, class: "sandbox-write", effect: "allow", inverse: null, owner: "workspace-owner",
      reason: "Writes in the copy.", review: "2027-01-31" }] } as unknown as RulesBundle
    const rules = { ...bundle, digest: bundleDigest(bundle) }
    const lines = async (events: Array<Record<string, unknown>>) => {
      const file = chained([{ type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [],
        rules: { version: 1, digest: rules.digest } } }, ...events], { format: "taskforce-evidence/2", rules })
      const header = { ...file, mission: { id: 42, workspace: "acme", ...headerOf(file.events as unknown as ChainedEvent[]).header } }
      return verdictLines(verificationPage(header, await checkRecord(header, null)), t)
    }

    const before = await lines([note(null), ...asked(1), write, ended])
    expect(before).toContainEqual({ text: "This record was made before TaskForce counted what commands bring back.", tone: "muted" })
    expect(alertLines(before).map((l) => l.text).join(" ")).not.toMatch(/TaskForce could not ask/)
    const approved = await lines([note(1), ...asked(1), write, ended])
    expect(approved).toContainEqual({ text: "Event 5: this approved command has no result in the record: TaskForce cannot tell whether it ran.", tone: "warn" })
    expect(alertLines(approved).map((l) => l.text).join(" ")).not.toMatch(/TaskForce could not ask/)
    expect((await lines([note(1), ...asked(1), ...asked(2), write, ended])).map((l) => l.text)).toContain(
      "Events 5, 8: these approved commands have no result in the record: TaskForce cannot tell whether they ran.")
    const gapped = await lines([note(1), ...asked(1), gap, write, ended])
    expect(gapped).toContainEqual({ text: "Some events from the agent's computer never arrived: TaskForce could not check the commands that left the agent's copy.", tone: "warn" })
    expect(gapped.map((l) => l.text).join(" ")).not.toMatch(/approved command|made before/)
  })

  it("a first reading a person allowed counts from its result, even a failed one; a refused one does not (R159 of #570, F9)", async () => {
    const write = { type: "action.decided", actor: { kind: "rule", id: "write-sandbox-files" }, at: AT,
      data: { kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: "a.ts", actor: "agent" }] } }
    const alerts = async (decision: "ALLOWED" | "DENIED") => {
      const file = chained([{ type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", sources: [] } },
        rule("ask-before-reading", "ask", 1, { action: "web.fetch", url: "https://wiki.example/", host: "wiki.example", source: "found" }),
        asked(9, 1), answer(9, decision),
        read(1, { action: "web.fetch", url: "https://wiki.example/", source: "found", ok: false, status: 403, statusText: "Forbidden", received: received(10) }),
        write], { format: "taskforce-evidence/2" })
      return alertLines(verdictLines(verificationPage(file, await checkRecord(file, null)), t)).map((l) => l.text)
    }

    expect(await alerts("ALLOWED")).toContain(
      "After the agent read the web (event 5), event 6 does not say the agent had what it read in hand: TaskForce could not ask before the agent acted on it.")
    expect((await alerts("DENIED")).join(" ")).not.toMatch(/TaskForce could not ask/)
  })

  it("a follow-up that starts with content from outside: every action of the agent carries it (R159 of #570, B3)", async () => {
    const decision = (n: number) => rule("write-sandbox-files", "allow", n, { action: "file.write", tool: "Write", path: `a${n}.ts`, actor: "agent" })
    const started = (outside: string[], followUpOf: number | null = 41) => ({ type: "mission.started",
      data: { mission: 42, workspace: "acme", sources: [], request: { title: null, description: null, importedFrom: null },
        ...(followUpOf === null ? {} : { followUpOf }), comments: 1, outside } })
    const alerts = async (events: Array<Record<string, unknown>>) => {
      const file = chained(events, { format: "taskforce-evidence/2" })
      return alertLines(verdictLines(verificationPage(file, await checkRecord(file, null)), t)).map((l) => l.text)
    }

    expect(await alerts([started(["session"]), decision(1)])).toContain(
      "The mission continues mission 41 with the conversation it resumes in hand from its start, and event 2 does not say so: TaskForce could not ask before the agent acted on it.")
    expect(await alerts([started(["session", "web"]), decision(1), decision(2)])).toContain(
      "The mission continues mission 41 with the conversation it resumes and what its chain read on the web in hand from its start, and 2 events (2, 3) do not say so: TaskForce could not ask before the agent acted on them.")
    expect(await alerts([started(["taskforce"]), decision(1)])).toContain(
      "The mission continues mission 41 with what its chain read in full through TaskForce in hand from its start, and event 2 does not say so: TaskForce could not ask before the agent acted on it.")
    expect(await alerts([started(["command"]), decision(1)])).toContain(
      "The mission continues mission 41 with what a command of its chain brought from outside its copy in hand from its start, and event 2 does not say so: TaskForce could not ask before the agent acted on it.")
    expect(await alerts([started(["web"], null), decision(1)])).toContain(
      "The mission continues an earlier mission with what its chain read on the web in hand from its start, and event 2 does not say so: TaskForce could not ask before the agent acted on it.")
    expect((await alerts([started([]), decision(1)])).join(" ")).not.toMatch(/TaskForce could not ask/)
    // Une raison que l'app ne connaît pas compte autant, et se lit telle quelle, même un nom d'Object.
    const unknown = await alerts([started(["mail", "constructor"]), decision(1)])
    expect(unknown).toContain(
      "The mission continues mission 41 with mail and constructor in hand from its start, and event 2 does not say so: TaskForce could not ask before the agent acted on it.")
    expect(unknown.join(" ")).not.toMatch(/native code/)
  })

  it("a record whose format and rules do not go together: an alert; a newer floor: a reserve", async () => {
    const rules = (floor?: number): Record<string, unknown> => {
      const bundle = { format: "taskforce-rules/1", workspace: "acme", version: 1, rules: [], ...(floor ? { floor } : {}) } as unknown as RulesBundle
      return { ...bundle, digest: bundleDigest(bundle) }
    }
    const started = (digest: unknown) => ({ type: "mission.started", data: { mission: 42, workspace: "acme", rules: { version: 1, digest } } })
    const old = rules()
    const mismatch = chained([started(old.digest)], { format: "taskforce-evidence/2", rules: old })
    expect(alertLines(verdictLines(verificationPage(mismatch, await checkRecord(mismatch, null)), t)).map((l) => l.text)).toContain(
      "This file says it is a record of the format taskforce-evidence/2, and its rules were issued for floor 1: the two do not go together, so the file was changed after it was written.")

    const newer = rules(3)
    const future = chained([started(newer.digest)], { format: "taskforce-evidence/2", rules: newer })
    const verdict = verdictLines(verificationPage(future, await checkRecord(future, null)), t)
    expect(verdict.find((l) => l.text.startsWith("Its rules were issued for a newer floor"))).toMatchObject({ tone: "warn" })
    expect(verdict.find((l) => l.text.startsWith("Its rules were issued for a newer floor"))?.alert).toBeUndefined()
  })

  it("a record of a newer format: one line that sends to a newer TaskForce, and no alert", async () => {
    const file = chained([{ type: "mission.started", data: { mission: 42, workspace: "acme" } }], { format: "taskforce-evidence/3" })
    const check = await checkRecord(file, null)

    expect(check.chain).toBe("newer")
    const verdict = verdictLines(verificationPage(file, check), t)
    expect(verdict).toHaveLength(1)
    expect(verdict[0]?.text).toMatch(/^Checked in this app on .+: this record is in a newer format than this app reads, so nothing below was checked\. Open it with a newer TaskForce\.$/)
    expect(alertLines(verdict)).toEqual([])
  })
})

describe("what the mission had through TaskForce, and where it came from (V142)", () => {
  const started = (request: Record<string, unknown>) => ({ type: "mission.started",
    data: { mission: 42, workspace: "acme", sources: [], request: { title: null, description: null, importedFrom: null, ...request } } })
  const reads = (actor: { kind: string; id: string } = { kind: "server", id: "taskforce" }): Ev => ({ type: "note", actor, data: { kind: "reads", reads: [
    { tool: "get_issue", calls: 2, outside: [{ key: "WEB-41", from: "imported", level: "text" }] },
    { tool: "list_issues", calls: 1, outside: [
      ...Array.from({ length: 11 }, (_, n) => ({ key: `WEB-${n + 1}`, from: "writtenByAgent", level: "titles" })),
      { key: "WEB-99", from: "somethingNew", level: "titles" }], more: 3 },
    { tool: "brain_search", calls: 1, outside: [{ key: null, from: "noteFromOutside", level: "people" }] },
    { tool: "whoami", calls: 1, outside: [] },
  ] } })
  const decision = (titles: boolean) => rule("write-sandbox-files", "allow", 1,
    { action: "file.write", tool: "Write", path: "a.ts", actor: "agent", ...(titles ? { titles: "true" } : {}) })

  it("each text from outside, read whole or seen by its title only, by its key and where it came from", () => {
    const file = chained([started({ projectNameMarked: false }), reads()], { format: "taskforce-evidence/2" })
    const texts = sectionLines(file, "read").map((l) => l.text)

    // The head counts them before the web, with no tool's name: a reader who goes no further does not read "nothing".
    expect(texts[0]).toBe("The agent read 2 texts written outside your team, and saw 15 more by their titles or names only. It read nothing from the web.")
    // One line per level, every tool together. A level this page does not know counts as a text read whole; a text with
    // no key says where it came from.
    expect(texts).toContain("Read in full, written outside your team: WEB-41 (imported), a note from outside.")
    const shown = Array.from({ length: 10 }, (_, n) => `WEB-${n + 1} (written by an agent)`).join(", ")
    expect(texts).toContain(`Seen by their titles or names only, written outside your team: ${shown} and 5 more.`)
    expect(texts.join(" ")).not.toMatch(/whoami|get_issue|list_issues|brain_search|did not say/)
  })

  it("a text read by two tools counts once, at the level it was read; an origin this app does not know is not shown raw", () => {
    const file = chained([started({ projectNameMarked: false }), { type: "note", actor: { kind: "server", id: "taskforce" }, data: { kind: "reads", reads: [
      { tool: "get_issue", calls: 1, outside: [{ key: "WEB-41", from: "imported", level: "text" }] },
      { tool: "list_issues", calls: 1, outside: [{ key: "WEB-41", from: "imported", level: "titles" }, { key: "WEB-7", from: "somethingNew", level: "titles" }] },
    ] } }], { format: "taskforce-evidence/2" })
    const texts = sectionLines(file, "read").map((l) => l.text)
    expect(texts[0]).toBe("The agent read 1 text written outside your team, and saw 1 more by their titles or names only. It read nothing from the web.")
    expect(texts).toContain("Seen by their titles or names only, written outside your team: WEB-7 (of an origin this app does not know yet).")
    expect(texts.join(" ")).not.toMatch(/somethingNew/)

    const seenOnly = chained([started({ projectNameMarked: false }), { type: "note", actor: { kind: "server", id: "taskforce" }, data: { kind: "reads", reads: [
      { tool: "list_issues", calls: 1, outside: [{ key: "WEB-7", from: "imported", level: "titles" }, { key: "WEB-8", from: "imported", level: "titles" }] },
    ] } }], { format: "taskforce-evidence/2" })
    expect(sectionLines(seenOnly, "read")[0]?.text).toBe("The agent saw 2 texts written outside your team, by their titles or names only. It read nothing from the web.")
  })

  it("a note a runner wrote says nothing; a note of only texts people wrote says so", () => {
    const byARunner = chained([started({ projectNameMarked: false }), reads({ kind: "runner", id: "r" })], { format: "taskforce-evidence/2" })
    expect(sectionLines(byARunner, "read").map((l) => l.text).join(" ")).not.toMatch(/through TaskForce/i)

    const people = chained([started({ projectNameMarked: false }),
      { type: "note", data: { kind: "reads", reads: [{ tool: "get_issue", calls: 1, outside: [] }] } }], { format: "taskforce-evidence/2" })
    expect(sectionLines(people, "read")).toContainEqual({ text: "Nothing it had through TaskForce was written outside your team.", tone: "muted" })
    expect(sectionLines(people, "read")[0]?.text).toBe("The agent read nothing from the web.")
  })

  it("a server that did not say where the texts came from says so, in one line", () => {
    const file = chained([started({})], { format: "taskforce-evidence/2" })
    expect(sectionLines(file, "read")).toContainEqual({ text: "This server did not say where its texts came from, so this page cannot tell whether the agent had text written outside your team.", tone: "muted" })
  })

  it("started in the light state, an action that does not carry titles: an alert", async () => {
    const light = chained([started({ projectNameMarked: true }), decision(false)], { format: "taskforce-evidence/2" })
    const drafted = chained([started({ projectNameMarked: false, textFromTitles: true }), decision(false), decision(false)],
      { format: "taskforce-evidence/2" })
    const carried = chained([started({ projectNameMarked: true }), decision(true)], { format: "taskforce-evidence/2" })

    const lightAlert = alertLines(verdictLines(verificationPage(light, await checkRecord(light, null)), t))
    expect(lightAlert.map((l) => l.text)).toContain(
      "The name of its project was written outside your team, and event 2 does not say so: TaskForce could not ask you before the agent opened a page no one in your team gave.")
    // A rule was not followed: the line says so, and alone it does not say the record was changed (m9 of #614).
    const rule = lightAlert.filter((l) => l.rule === true)
    expect(rule.map((l) => l.text)).toEqual([lightAlert.find((l) => l.text.startsWith("The name of its project"))?.text])
    expect(alertTitle(rule, t).title).toBe("This record shows a rule that was not followed")
    expect(alertLines(verdictLines(verificationPage(drafted, await checkRecord(drafted, null)), t)).map((l) => l.text)).toContain(
      "The task's text was drafted from titles written outside your team, and 2 events (2, 3) do not say so: TaskForce could not ask you before the agent opened a page no one in your team gave.")
    expect(alertLines(verdictLines(verificationPage(carried, await checkRecord(carried, null)), t)).map((l) => l.text).join(" "))
      .not.toMatch(/does not say so|do not say so/)
  })
})

describe("a pull request opened under the approval of its push (B2)", () => {
  const push = { action: "git.push", branch: "tf/web-48", repoVisibility: "private", actor: "agent", sensitive: "true" }
  const delivery = { title: { sha256: `sha256:${"4".repeat(64)}`, chars: 18 }, body: { sha256: `sha256:${"5".repeat(64)}`, chars: 240 },
    head: "a".repeat(40), base: "main", repo: "acme/website", visibility: "private" }
  const mission = (opened: Record<string, unknown> = {}, choice = "PUSH_AND_OPEN"): MissionEvidence => chained([
    { type: "mission.started", data: { mission: 42, workspace: "acme", sources: [], request: { title: null, description: null, projectNameMarked: false } } },
    { type: "action.decided", data: { approval: 7, tool: "git push", action: "git.push", covers: ["pr.open"], delivery, askedBy: "runner",
      effect: "ask", asked: ADA, facts: [push] } },
    { type: "human.decision", actor: { kind: "person", id: ADA }, data: { approval: 7, decision: "ALLOWED", scope: "ONCE", choice } },
    { type: "action.decided", data: { approval: 8, tool: "open pull request", action: "pr.open", askedBy: "runner", effect: "allow", coveredBy: 7,
      delivery, facts: [{ ...push, action: "pr.open" }], ...opened } },
  ], { format: "taskforce-evidence/2" })

  it("holds: the person approved \"Push and open\", the pull request they read, at the visibility they saw", async () => {
    const file = mission()
    const verdict = verdictLines(verificationPage(file, await checkRecord(file, null)), t)
    expect(verdict.map((l) => l.text)).toContain(
      "The pull request opened without a card under the approval of its push (event 3): it is the one the person read, at the visibility they saw (private).")
    expect(alertLines(verdict).map((l) => l.text).join(" ")).not.toMatch(/pull request/)
  })

  it("a repository made public since, a push approved alone: an alert", async () => {
    const pub = mission({ delivery: { ...delivery, visibility: "public" }, facts: [{ ...push, action: "pr.open", repoVisibility: "public" }] })
    expect(alertLines(verdictLines(verificationPage(pub, await checkRecord(pub, null)), t)).map((l) => l.text)).toContain(
      "The pull request opened without a card (event 4), and the visibility of the repository is not the one the person saw: it opened without a person's approval.")
    const alone = mission({}, "PUSH_ONLY")
    const verdict = verdictLines(verificationPage(alone, await checkRecord(alone, null)), t)
    expect(alertLines(verdict).map((l) => l.text)).toContain(
      "The pull request opened without a card (event 4), and no person approved that push with \"Push and open the pull request\" before it opened: it opened without a person's approval.")
    // A rule was not followed: the line says so, and alone it does not say the record was changed (m9 of #614).
    const rule = alertLines(verdict).filter((l) => l.rule === true)
    expect(rule.map((l) => l.text).join(" ")).toMatch(/^The pull request opened without a card \(event 4\)/)
    expect(alertTitle(rule, t)).toEqual(t.ruleNotFollowed)
    // With its header whole, the record shows only the rule that was not followed: neither its title nor its first line
    // says it was changed.
    const whole = { ...alone, mission: { id: 42, workspace: "acme" } }
    const clean = verdictLines(verificationPage(whole, await checkRecord(whole, null)), t)
    expect(alertLines(clean).every((l) => l.rule === true)).toBe(true)
    expect(alertTitle(alertLines(clean), t)).toEqual(t.ruleNotFollowed)
    expect(clean[0]?.text).toMatch(/, but it shows a rule that was not followed: see above\.$/)
    expect(clean.map((l) => l.text).join(" ")).not.toMatch(/changed after it was written/)
    // One line that says the record changed keeps the title that says so.
    expect(alertTitle([{ text: "a", alert: true, rule: true }, { text: "b", alert: true }], t)).toEqual(t.changedRecord)
  })
})
