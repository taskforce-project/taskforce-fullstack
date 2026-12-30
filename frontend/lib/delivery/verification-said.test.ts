import { describe, expect, it } from "vitest"

import type { MissionEvidence } from "@/lib/api/delivery-service"
import { CONSTANTS_EN } from "@/lib/constants_en"
import { CHANGES_UNREAD, TEST_SETTING } from "@/lib/evidence/verifier/dossier"
import { chained } from "./__tests__/records"
import { PROJECT_TESTS, verificationPage } from "./verification"
import { verificationHtml } from "./verification-html"
import { summarySentence, verificationSections, type Line } from "./verification-words"

/**
 * La page dit ce qui s'est passé, tel que le dossier le garde : qui demandait (l'agent, ou TaskForce lui-même), ce que le
 * runner a fait d'un oui aux tests, l'action la plus lourde quand c'est TaskForce qui pousse, les fichiers que l'agent a lus,
 * et ce que le runner n'a pas pu lire.
 */

const t = CONSTANTS_EN.verification
const context = { runId: 42, desktop: false }
const ADA = "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b"
const AT = "2026-12-30T04:45:00.000Z"

type Ev = { type: string; data: Record<string, unknown>; actor?: { kind: string; id: string }; at?: string }

const RUNNER = { kind: "runner", id: "tf-runner" }
const start: Ev = { type: "mission.started", at: AT, data: { mission: 42, workspace: "acme", issue: "WEB-48", accountable: ADA, agent: { kind: "claude-code" } } }
const end: Ev = { type: "mission.ended", at: AT, data: { status: "DONE", commits: 1 } }

const testsAsk = (approval: number): Ev => ({
  type: "action.decided", at: AT,
  data: { approval, askedBy: "runner", effect: "ask", summary: "`npm test` in acme/web, on your computer", tool: PROJECT_TESTS },
})
const testsYes = (approval: number): Ev => ({
  type: "human.decision", actor: { kind: "person", id: ADA }, at: AT,
  data: { approval, decision: "ALLOWED", scope: "ONCE", summary: "`npm test` in acme/web, on your computer", tool: PROJECT_TESTS },
})
const testResult = (extra: Record<string, unknown> = {}): Ev => ({
  type: "test.result", actor: RUNNER, at: AT,
  data: { kind: "test", command: "npm test", tool: "npm test", ran: true, passed: true, configured: true, passedCount: 2, total: 2, ...extra },
})
const fileRead = (rule: string, effect: string, path: string, extra: Record<string, unknown> = {}, facts: Record<string, unknown>[] = []): Ev => ({
  type: "action.decided", actor: { kind: "rule", id: rule }, at: AT,
  data: { kind: "decision", tool: "Read", effect, text: path, ...extra,
    facts: [{ action: "file.read", actor: "agent", path, sensitive: "true", tool: "Read" }, ...facts] },
})

const record = (events: Ev[], extra: Partial<MissionEvidence> = {}): MissionEvidence =>
  chained([start, ...events, end], { format: "taskforce-evidence/2", ...extra })
const sections = (file: MissionEvidence) => verificationSections(verificationPage(file), t, context)
const linesOf = (file: MissionEvidence, id: string): Line[] => sections(file).find((s) => s.id === id)?.lines ?? []
const textsOf = (file: MissionEvidence, id: string): string[] => linesOf(file, id).map((l) => l.text)

describe("qui demandait : une demande de TaskForce ne se lit jamais comme un texte de l'agent", () => {
  it("le oui aux tests dit la demande de TaskForce, sans « as the agent wrote it »", () => {
    const decisions = textsOf(record([testsAsk(1), testsYes(1), testResult()]), "decisions")
    const said = decisions.find((line) => line.includes("allowed"))
    expect(said).toContain("allowed TaskForce's own request “`npm test` in acme/web, on your computer”")
    expect(decisions.join(" ")).not.toContain("as the agent wrote it")
  })

  it("une demande de TaskForce sans texte se dit comme telle", () => {
    const ask: Ev = { type: "action.decided", at: AT, data: { approval: 1, askedBy: "runner", effect: "ask", tool: "git push" } }
    const yes: Ev = { type: "human.decision", actor: { kind: "person", id: ADA }, at: AT, data: { approval: 1, decision: "ALLOWED", scope: "ONCE" } }
    expect(textsOf(record([ask, yes]), "decisions").join(" ")).toContain("allowed a request of TaskForce itself")
  })

  it("une demande de l'agent reste citée comme la sienne", () => {
    const ask: Ev = { type: "action.decided", at: AT, data: { approval: 1, askedBy: "agent", effect: "ask", tool: "Bash", summary: "rm -rf dist" } }
    const yes: Ev = { type: "human.decision", actor: { kind: "person", id: ADA }, at: AT, data: { approval: 1, decision: "ALLOWED", scope: "ONCE" } }
    const decisions = textsOf(record([ask, yes]), "decisions")
    expect(decisions.join(" ")).toContain("the command “rm -rf dist”, as the agent wrote it")
    expect(decisions).toContain(t.decisions.scope.ONCE)
  })
})

describe("un oui aux tests : sa vraie portée, telle que le runner la rapporte", () => {
  it("gardé sur le poste : la page le dit, jamais « pour cette action seulement »", () => {
    const decisions = linesOf(record([testsAsk(1), testsYes(1), testResult({ kept: true })]), "decisions")
    expect(decisions.map((l) => l.text)).toContain(t.decisions.testsKept)
    expect(decisions.map((l) => l.text)).not.toContain(t.decisions.scope.ONCE)
    expect(t.decisions.testsKept).toContain("for this command and this repository")
    // D'où vient ce qu'elle dit : la phrase de tête le dit une fois pour toutes.
    expect(t.verdict.runnerFacts).toContain("the yes kept for them")
  })

  it("pas gardé : la question reviendra, et la page ne l'a pas promis", () => {
    const decisions = linesOf(record([testsAsk(1), testsYes(1), testResult({ kept: false })]), "decisions")
    const line = decisions.find((l) => l.text === t.decisions.testsNotKept)
    expect(line?.tone).toBe("warn")
    expect(decisions.map((l) => l.text)).not.toContain(t.decisions.testsKept)
  })

  it("un dossier d'avant ne dit rien de sa portée, plutôt que de se tromper", () => {
    const decisions = textsOf(record([testsAsk(1), testsYes(1), testResult()]), "decisions")
    expect(decisions).not.toContain(t.decisions.scope.ONCE)
    expect(decisions).not.toContain(t.decisions.testsKept)
    expect(decisions).not.toContain(t.decisions.testsNotKept)
  })

  it("le oui gardé parle de l'accord qui précède les tests, pas d'un autre", () => {
    const page = verificationPage(record([testsAsk(1), testsYes(1), testResult({ kept: true })]))
    expect(page.testsYes).toEqual({ decisionSeq: 3, kept: true, earlier: null, disagrees: null })
    // Sans accord de cette mission, `kept` ne vaut pour aucun : la page n'en dit rien.
    expect(verificationPage(record([testResult({ kept: true })])).testsYes).toBeNull()
  })

  it("sous un oui donné plus tôt : la mission, la tâche et la date, tels que TaskForce les rapporte, et où lire qui l'a donné", () => {
    const file = record([testResult({ allowedEarlier: { run: 7, issue: "WEB-12", at: "2026-12-20T09:30:00.000Z" } })])
    const decisions = textsOf(file, "decisions")
    expect(decisions).toContain("The tests ran without a question in this mission, under a yes given earlier on the agent's computer for this command "
      + "and this repository: in mission 7 of WEB-12, 2026-12-20 09:30 UTC. That mission's record says who gave it.")
  })

  it.each([
    [{ run: 7 }, `${fillOrigin("in mission 7")} ${t.decisions.earlierWho}`],
    [{ issue: "WEB-12" }, fillOrigin("for WEB-12")],
    [{ at: "2026-12-20T09:30:00Z" }, fillOrigin("2026-12-20 09:30 UTC")],
  ])("une origine en partie connue dit ce qu'elle sait, et renvoie au dossier d'une mission seulement quand elle la nomme : %o", (earlier, line) => {
    expect(textsOf(record([testResult({ allowedEarlier: earlier })]), "decisions")).toContain(line)
  })

  it("un oui plus ancien que le dossier contredit se dit : cette mission a aussi demandé les tests, ou ce oui viendrait d'elle", () => {
    const asked = linesOf(record([testsAsk(1), testsYes(1), testResult({ allowedEarlier: { run: 7 } })]), "decisions")
    expect(asked).toContainEqual({ text: "This record doesn't agree: this mission also asked a person to run the tests (event 2).", tone: "warn" })
    const same = linesOf(record([testResult({ allowedEarlier: { run: 42 } })]), "decisions")
    expect(same).toContainEqual({ text: t.decisions.earlierSame, tone: "warn" })
    const agreed = textsOf(record([testResult({ allowedEarlier: { run: 7 } })]), "decisions")
    expect(agreed.join(" ")).not.toContain("doesn't agree")
  })

  it("un oui gardé avant qu'il n'ait d'origine : la page dit seulement qu'il vient de ce poste, sans rien inventer", () => {
    expect(textsOf(record([testResult({ allowedEarlier: {} })]), "decisions")).toContain(t.decisions.testsEarlierUnknown)
    // Une origine qui n'a pas la forme d'une clé de tâche ou d'une date ne se montre pas.
    expect(textsOf(record([testResult({ allowedEarlier: { issue: "The secret plan", at: "yesterday", run: "7" } })]), "decisions"))
      .toContain(t.decisions.testsEarlierUnknown)
  })
})

function fillOrigin(origin: string): string {
  return t.decisions.testsEarlier.replace("{origin}", origin)
}

describe("l'action la plus lourde : une poussée de TaskForce se dit par ce qu'elle est", () => {
  const rules = { rules: [
    { id: "start-mission", class: "sandbox-write", text: "A mission starts in its own copy." },
    { id: "push-agent-branch-private", class: "reversible-exit", text: "The agent's branch can be deleted." },
  ] }
  const startRule: Ev = { type: "action.decided", actor: { kind: "rule", id: "start-mission" }, at: AT,
    data: { kind: "decision", tool: "mission.start", effect: "allow", text: "allowed by the rule start-mission" } }
  const pushed: Ev = { type: "exit.result", actor: RUNNER, at: AT,
    data: { kind: "exit", effect: "allow", rule: "push-agent-branch-private", tool: "git push", text: "allowed by the rule push-agent-branch-private" } }

  it("la poussée, décrite par son outil, jamais « an action the record does not describe »", () => {
    const lines = textsOf(record([startRule, pushed], { rules }), "classification")
    expect(lines).toContain("Heaviest action of the mission: pushing the branch, under the rule “The agent's branch can be deleted.” "
      + "(push-agent-branch-private): left the copy, and can be undone.")
    expect(lines.join(" ")).not.toContain(t.decisions.actions.unknown)
  })

  it("le départ de la mission se dit comme tel : le texte de sa décision n'est pas une demande de l'agent", () => {
    const lines = textsOf(record([startRule], { rules }), "classification")
    expect(lines).toContain("Heaviest action of the mission: starting the mission, under the rule “A mission starts in its own copy.” "
      + "(start-mission): changes in the agent's own copy.")
  })

  it("une sortie sous une règle du socle, accordée par une personne : la page dit qu'elle est sortie, et qu'elle a attendu", () => {
    const ask: Ev = { type: "action.decided", at: AT, data: { approval: 2, askedBy: "runner", effect: "ask", action: "git.push",
      covers: ["pr.open"], rule: "floor-three-at-once", tool: "git push", summary: "Push the branch tf/web-48 to acme/web (private) and open a pull request" } }
    const yes: Ev = { type: "human.decision", actor: { kind: "person", id: ADA }, at: AT,
      data: { approval: 2, choice: "PUSH_AND_OPEN", decision: "ALLOWED", rule: "floor-three-at-once", scope: "ONCE", tool: "git push" } }
    const floorExit = (tool: string): Ev => ({ type: "exit.result", actor: RUNNER, at: AT,
      data: { kind: "exit", effect: "allow", rule: "floor-three-at-once", tool, text: "allowed in TaskForce (the rule floor-three-at-once asks)" } })
    const file = record([startRule, ask, yes, floorExit("git push"), floorExit("gh pr create")], { rules })
    const lines = textsOf(file, "classification")
    const floor = t.decisions.floor["floor-three-at-once"].replace(/\.$/, "")
    // La poussée et la pull request sur une ligne, la règle citée une fois.
    expect(lines[0]).toBe(`The branch was pushed and the pull request was opened, with a person's yes, under a rule TaskForce always applies: “${floor}”.`)
    expect(lines.filter((line) => line.includes(floor))).toHaveLength(1)
    expect(lines).toContain("Heaviest action of the mission: pushing the branch.")
    expect(lines).not.toContain(t.classification.noExit)
    expect(lines).toContain("3 actions judged by the rules before they ran, the pushes included: 1 waited for a person, 0 refused by the rules.")
    // Le oui couvrait la poussée et la pull request qu'elle ouvre.
    const decisions = textsOf(file, "decisions")
    expect(decisions).toContain(t.decisions.pushAndOpen)
    expect(decisions).not.toContain(t.decisions.scope.ONCE)
  })

  it("une sortie classée plus lourde reste l'action la plus lourde, même avec une sortie du socle", () => {
    const floorExit: Ev = { type: "exit.result", actor: RUNNER, at: AT,
      data: { kind: "exit", effect: "allow", rule: "floor-three-at-once", tool: "gh pr create" } }
    const lines = textsOf(record([pushed, floorExit], { rules }), "classification")
    expect(lines.some((line) => line.startsWith("Heaviest action of the mission: pushing the branch, under the rule"))).toBe(true)
    expect(lines.filter((line) => line.startsWith("Heaviest action"))).toHaveLength(1)
  })
})

describe("ce que l'agent a lu dans sa copie : combien, leurs noms à part, chaque refus nommé", () => {
  const reads = [
    fileRead("read-files", "allow", "src/results.js"),
    fileRead("read-files", "allow", "src/decimal.js"),
    fileRead("read-files", "allow", "src/results.js"),
    fileRead("floor-no-agent-rules", "deny", ".taskforce/rules.json"),
    fileRead("read-outside", "allow", "../notes.md", {}, [{ tool: "Read", actor: "agent", path: "../notes.md" }]),
    fileRead("ask-read", "ask", "secrets/plan.md", { approval: 4 }),
    { type: "human.decision", actor: { kind: "person", id: ADA }, at: AT, data: { approval: 4, decision: "DENIED", scope: "ONCE" } },
    fileRead("floor-no-secret", "deny", "[TaskForce withheld this text: it carries a secret]"),
    fileRead("cap:fact-length", "deny", `docs/${"a".repeat(400)}.md`),
  ]

  it("compte les fichiers ouverts une fois chacun, leurs noms seuls sur leur ligne, repliés", () => {
    const lines = linesOf(record(reads), "read")
    const head = lines.find((l) => l.text.startsWith("Claude Code opened 2 files"))
    expect(head?.text).toBe("Claude Code opened 2 files of its copy of the repository with its file-reading tool. The names are as the agent "
      + "wrote them; files it searched, or read through a command, are not counted.")
    expect(head?.list?.fold).toBe(0)
    expect(head?.list?.show).toBe("Show the 2 files it opened")
    expect(head?.list?.lines).toEqual([
      { text: "src/results.js", tone: "agent", marked: "src/results.js" },
      { text: "src/decimal.js", tone: "agent", marked: "src/decimal.js" },
    ])
  })

  it("chaque refus, chaque lecture refusée par une personne et chaque fichier hors de la copie se nomment à part", () => {
    const lines = linesOf(record(reads), "read")
    const named = (start: string) => lines.find((l) => l.text.startsWith(start))
    const rule = named("Event 5:")
    expect(rule?.text).toBe(`Event 5: reading this file was refused: ${t.decisions.floor["floor-no-agent-rules"].replace(/\.$/, "")}.`)
    expect(rule?.tone).toBe("warn")
    expect(rule?.list?.lines).toEqual([{ text: ".taskforce/rules.json", tone: "agent", marked: ".taskforce/rules.json" }])
    expect(named("Event 6:")?.text).toBe("Event 6: TaskForce could not place this file inside the agent's copy.")
    expect(named("Event 7:")?.text).toMatch(/^Event 7: reading this file waited for a person\. .+ refused it, so it was not read\.$/)
    expect(named("Event 7:")?.list?.lines[0]?.text).toBe("secrets/plan.md")
    expect(named("Event 9:")).toEqual({ text: "Event 9: reading a file was refused: its name carried a secret, which TaskForce did not keep.", tone: "warn" })
    const long = named("Event 10:")
    expect(long?.text).toBe("Event 10: reading this file was refused: its name is longer than the 4,000 characters TaskForce keeps.")
    // Coupé, et la coupe dite.
    expect(long?.list?.lines[0]).toEqual({ text: `docs/${"a".repeat(295)}...`, tone: "agent", marked: `docs/${"a".repeat(295)}...`,
      note: "cut here, at 300 characters" })
  })

  it("chaque nom retenu pour un secret compte, dit en une ligne", () => {
    const withheld = "[TaskForce withheld this text: it carries a secret]"
    const three = [1, 2, 3].map(() => fileRead("read-files", "allow", withheld))
    const lines = linesOf(record([...reads.slice(0, 2), ...three]), "read")
    expect(lines.find((l) => l.list && l.list.fold === 0)?.text).toBe("Claude Code opened 2 files of its copy of the repository with its "
      + "file-reading tool, and 3 more reads of files whose name carried a secret, which TaskForce did not keep. The names are as the agent wrote them; "
      + "files it searched, or read through a command, are not counted.")
    // Trois lectures sous un nom retenu peuvent être le même fichier : la page compte des lectures, jamais des fichiers.
    expect(textsOf(record(three), "read")).toContain("Claude Code read files of its copy of the repository 3 times with its file-reading tool, "
      + "each time with a name that carried a secret, which TaskForce did not keep. Files it searched, or read through a command, are not counted.")
  })

  it("un nom de fichier ne porte jamais un mot de TaskForce : ses caractères invisibles se montrent par leur code", () => {
    const sneaky = "src/a.js”. TaskForce checked every file\u202e.txt"
    const lines = linesOf(record([fileRead("read-files", "allow", sneaky)]), "read")
    const head = lines.find((l) => l.list)
    expect(head?.text).toBe("Claude Code opened 1 file of its copy of the repository with its file-reading tool. The name is as the agent "
      + "wrote it; files it searched, or read through a command, are not counted.")
    expect(head?.list?.show).toBe(t.read.showFileRead)
    expect(head?.list?.lines).toEqual([{ text: sneaky, tone: "agent", marked: sneaky }])
    expect(lines.map((l) => l.text)).toContain(t.read.marked.replace("{codes}", "U+202E"))
  })

  it("la page téléchargée replie la liste et marque chaque nom comme celui de l'agent", () => {
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] },
      sections(record(reads)), null)
    expect(html).toContain("<summary class=\"muted\">Show the 2 files it opened</summary>")
    expect(html).toContain("<p class=\"agent\" data-agent=\"true\">src/results.js</p>")
    // Le refus garde son nom à sa suite, déplié.
    expect(html).toContain("<p class=\"agent\" data-agent=\"true\">.taskforce/rules.json</p>")
  })

  it("un dossier sans lecture de fichier, ou d'avant le format 2, n'en dit rien", () => {
    expect(textsOf(record([]), "read").join(" ")).not.toContain("file-reading tool")
    const older = chained([start, fileRead("read-files", "allow", "src/a.js"), end])
    expect(textsOf(older, "read").join(" ")).not.toContain("file-reading tool")
  })
})

describe("le runner n'a pas pu lire ce que la branche change : jamais « rien n'a changé »", () => {
  it("les tests ne comptent pas comme une vérification, et la page dit pourquoi", () => {
    const file = record([testResult({ definitionChanged: [CHANGES_UNREAD], definitions: ["package.json"] })])
    const page = verificationPage(file)
    expect(page.checks.some((c) => c.what === "tests")).toBe(false)
    expect(textsOf(file, "notChecked")).toContain(t.notChecked.testsChangesUnread)
    expect(summarySentence(page, t)).toContain(t.summary.testsUnread)
    expect(textsOf(file, "notChecked").join(" ")).not.toContain("taskforce:")
    // À côté de « 2 files changed », la phrase ne dit pas que les fichiers changés ne se lisent pas : elle dit ce qui manque.
    expect(summarySentence(page, t)).toContain("TaskForce couldn't tell whether the branch changed how its tests run, so the tests don't count as a check.")
    expect(textsOf(file, "notChecked")).toContain("TaskForce couldn't tell whether the branch changed how its tests run, so the tests don't count as a check.")
  })

  it("avec la commande de test changée aussi, la page dit les deux", () => {
    const file = record([testResult({ definitionChanged: [CHANGES_UNREAD, TEST_SETTING] })])
    expect(textsOf(file, "notChecked")).toContain(t.notChecked.testsChangesUnreadAndCommand)
    expect(t.notChecked.testsChangesUnreadAndCommand).toBe("TaskForce couldn't tell whether the branch changed how its tests run, and the project's "
      + "test command changed during the mission, so the tests don't count as a check.")
  })
})

describe("un nom de fichier se présente partout comme en rubrique 2 : seul, marqué comme celui de l'agent, ses invisibles par leur code", () => {
  const SNEAKY = "src/a\u202esj.exe"
  const changes: Ev = { type: "note", actor: RUNNER, at: AT,
    data: { kind: "changes", files: [{ path: SNEAKY, status: "added", added: 2, removed: 0 }], added: 2, removed: 0, more: 0, mode: "repo" } }
  const html = (file: MissionEvidence) =>
    verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] }, sections(file), null)
  const codes = t.read.marked.replace("{codes}", "U+202E")

  it("3. ce qui a changé : le nom seul, ce que TaskForce en dit à part, après lui", () => {
    const lines = linesOf(record([changes]), "changed")
    expect(lines[0]?.list?.lines).toEqual([{ text: SNEAKY, tone: "agent", marked: SNEAKY, note: "added, +2 −0" }])
    expect(lines.map((l) => l.text)).toContain(codes)
    expect(lines.map((l) => l.text).join(" ")).not.toContain(SNEAKY)
  })

  it("5. ce qui définit les tests, et 6. ce que la branche y a changé : une phrase sans nom, puis chaque nom seul", () => {
    const listed = linesOf(record([testResult({ definitions: ["package.json", SNEAKY] })]), "checks")
    const definitions = listed.find((l) => l.text === t.checks.definitions)
    expect(definitions?.list?.lines[1]).toEqual({ text: SNEAKY, tone: "agent", marked: SNEAKY })
    expect(listed.map((l) => l.text)).toContain(codes)
    const own = linesOf(record([testResult({ definitionChanged: [SNEAKY] })]), "notChecked")
    const line = own.find((l) => l.text === t.notChecked.testsOwnDefinition)
    expect(line?.tone).toBe("warn")
    expect(line?.list?.lines).toEqual([{ text: SNEAKY, tone: "agent", marked: SNEAKY }])
    expect(own.map((l) => l.text)).toContain(codes)
    const both = linesOf(record([testResult({ definitionChanged: [TEST_SETTING, SNEAKY] })]), "notChecked")
    expect(both.find((l) => l.text === t.notChecked.testsOwnDefinitionAndCommand)?.list?.lines.map((l) => l.text)).toEqual([SNEAKY])
  })

  it("la page téléchargée montre ces noms de même : marqués, leurs invisibles par leur code, les mots de TaskForce à part", () => {
    const out = html(record([changes, testResult({ definitions: [SNEAKY] })]))
    // Entre le nom et la note, une pause que seul un lecteur d'écran lit.
    expect(out).toContain("<p><span class=\"agent\" data-agent=\"true\"><bdi>src/a<span class=\"mark\">U+202E</span>sj.exe</bdi></span>"
      + "<span class=\"sr\">. </span> <span class=\"muted\">added, +2 −0</span></p>")
    expect(out).toContain("<p class=\"agent\" data-agent=\"true\">src/a<span class=\"mark\">U+202E</span>sj.exe</p>")
    expect(out).not.toContain(SNEAKY)
  })
})

describe("5. des tests qui ne comptent pas comme une vérification disent quand même leur résultat", () => {
  it("ils sont passés, ou non, et la rubrique ne les compte pas", () => {
    const passed = record([testResult({ definitionChanged: [CHANGES_UNREAD] })])
    expect(textsOf(passed, "checks")[0]).toBe("Tests (npm test): passed. They don't count as a check: section 6 says why.")
    expect(verificationPage(passed).checks.some((c) => c.what === "tests")).toBe(false)
    const failed = linesOf(record([testResult({ definitionChanged: ["package.json"], passed: false })]), "checks")[0]
    expect(failed).toEqual({ text: "Tests (npm test): failed. They don't count as a check: section 6 says why.", tone: "warn" })
  })
})

describe("la branche a bougé pendant les tests : la page dit sur quoi ils ont tourné, jamais la copie testée", () => {
  const moved: Ev = { type: "exit.result", actor: RUNNER, at: AT,
    data: { kind: "exit", effect: "deny", tool: "git push", text: "the branch changed while the tests ran, so TaskForce pushed nothing" } }

  it("rubrique 5 : les tests ont tourné sur le travail de l'agent, ce que la copie porte ensuite ne l'a pas été", () => {
    const checks = textsOf(record([testResult(), moved]), "checks")
    expect(checks[0]).toBe("Tests (npm test): passed.")
    expect(checks).toContain("These tests ran on the agent's work. The branch changed while they ran, so what the mission's copy holds now was not "
      + "tested, and TaskForce pushed nothing (event 3).")
    expect(textsOf(record([testResult()]), "checks").join(" ")).not.toContain("The branch changed")
  })

  it("rubrique 4 : le refus de TaskForce se nomme à part, et aucune règle ne l'a jugé", () => {
    const file = record([testResult(), moved])
    const lines = textsOf(file, "classification")
    expect(lines).toContain(t.classification.noDecision)
    expect(lines).toContain(t.classification.refusalsOurs)
    expect(lines).not.toContain(t.classification.refusals)
  })
})

describe("4. une action refusée se nomme : ce que l'agent voulait faire, dans ses mots, puis pourquoi", () => {
  const rules = { rules: [{ id: "no-agent-gh", class: "irreversible", effect: "deny", reason: "The GitHub CLI acts outside the copy." }] }
  const refused = (text: string, rule = "no-agent-gh", extra: Record<string, unknown> = {}): Ev => ({
    type: "action.decided", actor: { kind: "rule", id: rule }, at: AT,
    data: { kind: "decision", effect: "deny", tool: "Bash", text, facts: [{ action: "shell", actor: "agent", command: text, tool: "Bash" }], ...extra },
  })
  const refusalsOf = (file: MissionEvidence) => linesOf(file, "classification").find((l) => l.text === t.classification.refusals)
  const oursOf = (file: MissionEvidence) => linesOf(file, "classification").find((l) => l.text === t.classification.refusalsOurs)

  it("sous le compte, chaque refus seul sur sa ligne, marqué comme celui de l'agent, la raison de la règle à part", () => {
    const file = record([refused("gh issue view 1 --repo acme/web")], { rules })
    const lines = textsOf(file, "classification")
    const count = lines.findIndex((l) => l.endsWith("0 waited for a person, 1 refused by the rules."))
    expect(lines[count + 1]).toBe(t.classification.refusals)
    expect(refusalsOf(file)?.list).toEqual({ lines: [{ text: "gh issue view 1 --repo acme/web", tone: "agent", marked: "gh issue view 1 --repo acme/web",
      note: "event 2, refused by the rule “The GitHub CLI acts outside the copy”" }], fold: 1, show: "" })
  })

  it("refusé par une personne, par TaskForce lui-même, ou sous un plafond : chaque raison dite par TaskForce", () => {
    const ask: Ev = { type: "action.decided", actor: { kind: "rule", id: "ask-shell" }, at: AT,
      data: { kind: "decision", effect: "ask", tool: "Bash", text: "rm -rf build", approval: 9, facts: [{ action: "shell", actor: "agent", command: "rm -rf build" }] } }
    const no: Ev = { type: "human.decision", actor: { kind: "person", id: ADA }, at: AT, data: { approval: 9, decision: "DENIED", scope: "ONCE" } }
    const pushRefused: Ev = { type: "exit.result", actor: RUNNER, at: AT, data: { kind: "exit", effect: "deny", rule: "no-agent-gh", tool: "git push" } }
    const file = record([ask, no, refused("git config core.hooksPath x", "cap:git-settings"), refused("psql", "cap:fact-length"), pushRefused], { rules })
    const items = refusalsOf(file)?.list?.lines ?? []
    expect(items[0]).toMatchObject({ text: "rm -rf build", tone: "agent", note: expect.stringMatching(/^event 2, refused by .+$/) })
    expect(items[0]?.note).not.toContain("rule")
    expect(items[1]).toMatchObject({ text: "git config core.hooksPath x", note: "event 4, refused by TaskForce: an agent doesn't change git's settings" })
    expect(items[2]).toMatchObject({ text: "psql", note: "event 5, refused by TaskForce: too long to have it approved" })
    // Une action de TaskForce lui-même se dit par ce qu'elle est, hors des mots de l'agent, sous son propre titre.
    expect(items).toHaveLength(3)
    expect(oursOf(file)?.list?.lines).toEqual([{ text: "Pushing the branch: event 6, refused by the rule “The GitHub CLI acts outside the copy”.", tone: "muted" }])
    // Le compte dit ceux des règles, et ceux d'une personne à part : la liste les nomme tous.
    const lines = textsOf(file, "classification")
    expect(lines).toContain("4 actions judged by the rules before they ran, the pushes included: 1 waited for a person, 3 refused by the rules.")
    expect(lines).toContain("Of those that waited, 1 was refused by the person who answered.")
  })

  it("une sortie que TaskForce n'a pas faite, sans règle : sa raison, dans ses mots, jamais une règle inconnue", () => {
    const moved: Ev = { type: "exit.result", actor: RUNNER, at: AT,
      data: { kind: "exit", effect: "deny", tool: "git push", text: "the branch changed while the tests ran, so TaskForce pushed nothing" } }
    const silent: Ev = { type: "exit.result", actor: RUNNER, at: AT, data: { kind: "exit", effect: "deny", tool: "gh pr create", text: "x\u202Ey" } }
    const bare: Ev = { type: "exit.result", actor: RUNNER, at: AT, data: { kind: "exit", effect: "deny", tool: "git push" } }
    const file = record([moved, silent, bare], { rules })
    expect(refusalsOf(file)).toBeUndefined()
    const items = oursOf(file)?.list?.lines ?? []
    expect(items[0]).toEqual({ text: "Pushing the branch: event 2, refused by TaskForce: “the branch changed while the tests ran, so TaskForce pushed nothing”.",
      tone: "muted" })
    expect(items[1]?.text).toBe("Opening the pull request: event 3, refused by TaskForce: “x[U+202E]y”.")
    expect(items[2]?.text).toBe("Pushing the branch: event 4, refused by TaskForce.")
    expect(items.map((item) => item.text).join(" ")).not.toContain("rule")
  })

  it("au-delà de cinq, la liste se replie, avec son nombre", () => {
    const six = Array.from({ length: 6 }, (_, i) => refused(`gh pr list --limit ${i}`))
    expect(refusalsOf(record(six.slice(0, 5), { rules }))?.list?.fold).toBe(5)
    const list = refusalsOf(record(six, { rules }))?.list
    expect(list?.fold).toBe(0)
    expect(list?.show).toBe("Show the 6 refused actions")
    expect(list?.hide).toBe("Hide the refused actions")
    expect(list?.lines).toHaveLength(6)
  })

  it("mêmes protections qu'un nom de fichier : invisibles par leur code, texte long coupé et dit comme tel, secret retenu", () => {
    const long = `gh api ${"x".repeat(400)}`
    const file = record([refused("gh\u2066 auth token"), refused(long), refused("[TaskForce withheld this text: it carries a secret]")], { rules })
    const items = refusalsOf(file)?.list?.lines ?? []
    expect(items[0]).toMatchObject({ text: "gh\u2066 auth token", marked: "gh\u2066 auth token" })
    expect(textsOf(file, "classification")).toContain(t.read.marked.replace("{codes}", "U+2066"))
    expect(items[1]?.text).toBe(`${long.slice(0, 300)}...`)
    expect(items[1]?.note).toBe("event 3, refused by the rule “The GitHub CLI acts outside the copy”; cut here, at 300 characters")
    expect(items[2]).toEqual({ text: "A text that carried a secret, which TaskForce did not keep: event 4, refused by the rule “The GitHub CLI acts outside the copy”.",
      tone: "muted" })
  })

  it("une lecture de fichier ou du web refusée, déjà nommée en rubrique 2, ne se répète pas", () => {
    const file = record([fileRead("floor-no-agent-rules", "deny", ".taskforce/rules.json"), refused("gh repo view")], { rules })
    expect(refusalsOf(file)?.list?.lines.map((l) => l.text)).toEqual(["gh repo view"])
  })

  it("la page téléchargée dit les mêmes refus, de même", () => {
    const out = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] },
      sections(record([refused("gh issue view 1 --repo acme/web")], { rules })), null)
    expect(out).toContain("<p><span class=\"agent\" data-agent=\"true\"><bdi>gh issue view 1 --repo acme/web</bdi></span>"
      + "<span class=\"sr\">. </span> <span class=\"muted\">event 2, refused by the rule “The GitHub CLI acts outside the copy”</span></p>")
  })

  it("sans refus, la rubrique n'a pas de liste", () => {
    expect(refusalsOf(record([], { rules }))).toBeUndefined()
  })
})

describe("4, première ligne : ce que le dossier porte de la sortie du changement, sans cause qu'il n'a pas", () => {
  const RULE_SAID = "The change was not pushed, and no pull request was opened, under a rule the record names."
  const BY_PERSON = "The change was not pushed, and no pull request was opened: a person refused it, as said below."
  const BY_TASKFORCE = "The change was not pushed, and no pull request was opened: TaskForce refused to push it, as said below."
  const NONE = "No push and no pull request in this record."
  const rules = { rules: [
    { id: "no-agent-gh", class: "irreversible", effect: "deny", reason: "The GitHub CLI acts outside the copy." },
    { id: "push-ask", class: "reversible-exit", effect: "ask", text: "A person allows each push." },
    { id: "push-agent-branch-private", class: "reversible-exit", text: "The agent's branch can be deleted." },
    { id: "no-pr", class: "irreversible", effect: "deny", text: "No pull request from this project." },
  ] }
  const exit = (tool: string, effect: string, extra: Record<string, unknown> = {}): Ev => ({ type: "exit.result", actor: RUNNER, at: AT,
    data: { kind: "exit", effect, tool, ...extra } })
  const pushAsk = (approval: number, extra: Record<string, unknown> = {}): Ev => ({ type: "action.decided", at: AT,
    data: { approval, askedBy: "runner", effect: "ask", action: "git.push", tool: "git push", summary: "Push the branch tf/web-48", ...extra } })
  const answer = (approval: number, decision: string): Ev => ({ type: "human.decision", actor: { kind: "person", id: ADA }, at: AT,
    data: { approval, decision, scope: "ONCE", tool: "git push" } })
  const pushed = exit("git push", "allow", { rule: "push-agent-branch-private", text: "allowed by the rule push-agent-branch-private" })
  const head = { title: "x", assembled: "", verdict: [], proves: "", notes: [], howTo: [] }
  /** La rubrique, la page téléchargée et le résumé en tête de page. */
  const said = (events: Ev[], extra: Partial<MissionEvidence> = { rules }) => {
    const file = record(events, extra)
    const page = verificationPage(file)
    const lines = textsOf(file, "classification")
    const sentence = summarySentence(page, t)
    return { lines, sentence, html: verificationHtml({ ...head, sentence }, sections(file), null), ours: linesOf(file, "classification")
      .find((l) => l.text === t.classification.refusalsOurs)?.list?.lines.map((l) => l.text) ?? [] }
  }

  it("refusée par une règle : la phrase de la règle, seulement quand un refus au dossier la porte, sans demande avant", () => {
    const { lines, html, ours } = said([exit("git push", "deny", { rule: "no-agent-gh", text: "refused by the rule no-agent-gh: x" })])
    expect(lines[0]).toBe(RULE_SAID)
    expect(html).toContain(RULE_SAID)
    expect(ours).toEqual(["Pushing the branch: event 2, refused by the rule “The GitHub CLI acts outside the copy”."])
    expect(lines).toContain("1 action judged by the rules before it ran, the pushes included: 0 waited for a person, 1 refused by the rules.")
  })

  it("refusée par une personne : elle se dit, jamais une règle, ni dans la liste ni dans le compte", () => {
    for (const refusal of [
      exit("git push", "deny", { rule: "push-ask", text: "not allowed in TaskForce (the rule push-ask asks)" }),
      exit("git push", "deny", { text: "not allowed in TaskForce (no rule covers it)" }),
    ]) {
      const { lines, html, sentence, ours } = said([pushAsk(5, { rule: "push-ask" }), answer(5, "DENIED"), refusal])
      expect(lines[0]).toBe(BY_PERSON)
      expect(lines).not.toContain(RULE_SAID)
      expect(html).toContain(BY_PERSON)
      expect(html).not.toContain(RULE_SAID)
      expect(ours).toHaveLength(1)
      expect(ours[0]).toMatch(/^Pushing the branch: event 4, refused by .+\.$/)
      expect(ours[0]).not.toContain("rule")
      expect(lines).toContain("1 action judged by the rules before it ran, the pushes included: 1 waited for a person, 0 refused by the rules.")
      expect(lines).toContain("Of those that waited, 1 was refused by the person who answered.")
      expect(sentence).not.toMatch(/push|pull request/)
    }
  })

  it("refusée par TaskForce : la branche bougée, une adresse ou un réglage de git, une demande expirée ou refusée d'office, un arrêt après l'accord", () => {
    const cases: Ev[][] = [
      [exit("git push", "deny", { text: "the branch changed while the tests ran, so TaskForce pushed nothing" })],
      [exit("git push", "deny", { text: "the branch changed after TaskForce read it, so TaskForce pushed nothing" })],
      [exit("git push", "deny", { text: "the worktree's origin changed while TaskForce read it" })],
      [exit("git push", "deny", { text: "a git setting of the mission's copy sends the branch elsewhere" })],
      [pushAsk(5, { rule: "push-ask" }), { type: "action.decided", at: AT, data: { approval: 5, effect: "deny", askedBy: "runner", tool: "git push" } },
        exit("git push", "deny", { rule: "push-ask", text: "not allowed in TaskForce (the rule push-ask asks)" })],
      [pushAsk(5, { rule: "cap:approval-length", effect: "deny" }),
        exit("git push", "deny", { rule: "push-ask", text: "not allowed in TaskForce (the rule push-ask asks)" })],
      [pushed, exit("git push", "deny", { text: "the worktree's origin changed while TaskForce read it" })],
    ]
    for (const events of cases) {
      const { lines, html, sentence, ours } = said(events)
      expect(lines[0]).toBe(BY_TASKFORCE)
      expect(lines).not.toContain(RULE_SAID)
      expect(html).toContain(BY_TASKFORCE)
      expect(html).not.toContain(RULE_SAID)
      // Accordée puis arrêtée avant de partir : elle n'est jamais dite sortie.
      expect(lines.join(" ")).not.toMatch(/Left the agent's copy|The branch was pushed/)
      expect(ours.at(-1)).toMatch(/^Pushing the branch: event \d+, refused by TaskForce: “.+”\.$/)
      expect(ours.join(" ")).not.toContain("rule “")
      expect(sentence).not.toMatch(/push|pull request/)
    }
  })

  it("aucune tentative au dossier (rien à changer, poussée désactivée, mission échouée ou arrêtée avant) : aucune cause inventée", () => {
    const ended = (data: Record<string, unknown>): MissionEvidence => chained([start, testResult(), { type: "mission.ended", at: AT, data }],
      { format: "taskforce-evidence/2", rules })
    for (const file of [record([], { rules }), ended({ status: "DONE", commits: 0 }), ended({ status: "FAILED", commits: 2 }),
      ended({ status: "STOPPED", commits: 1 })]) {
      const lines = textsOf(file, "classification")
      expect(lines[0]).toBe(NONE)
      expect(lines.join(" ")).not.toMatch(/under a rule the record names|refused it|refused to push/)
      const html = verificationHtml({ ...head, sentence: summarySentence(verificationPage(file), t) }, sections(file), null)
      expect(html).toContain(NONE)
      expect(html).not.toContain(RULE_SAID)
    }
  })

  it("poussée partie, pull request refusée : la page dit la branche poussée, jamais une pull request ouverte", () => {
    const prAsk: Ev = { type: "action.decided", at: AT,
      data: { approval: 6, askedBy: "runner", effect: "ask", action: "pr.open", tool: "gh pr create", rule: "push-ask" } }
    for (const [events, by] of [
      [[pushed, exit("gh pr create", "deny", { rule: "no-pr", text: "refused by the rule no-pr: x" })], "refused by the rule “No pull request from this project”."],
      [[pushed, prAsk, answer(6, "DENIED"), exit("gh pr create", "deny", { rule: "push-ask", text: "not allowed in TaskForce (the rule push-ask asks)" })],
        "refused by"],
    ] as const) {
      const { lines, html, sentence, ours } = said([...events])
      expect(lines[0]).toBe("Left the agent's copy under the rule “The agent's branch can be deleted.”: it can be undone.")
      expect(lines.some((line) => line.startsWith("The branch was pushed under the rule “The agent's branch can be deleted.”"))).toBe(true)
      expect(lines.join(" ")).not.toContain("The pull request was opened")
      expect(lines.join(" ")).not.toMatch(/was not pushed|No push/)
      expect(html).not.toContain("The pull request was opened")
      expect(ours.at(-1)).toContain(`Opening the pull request: event ${events.at(-1) === events[1] ? 3 : 5}, ${by}`)
      expect(sentence).not.toContain("in a pull request")
    }
  })

  it("partie sans règle que le dossier porte : elle se dit partie, jamais « not pushed »", () => {
    const yes = [pushAsk(5), answer(5, "ALLOWED"), exit("git push", "allow", { text: "allowed in TaskForce (no rule covers it)" })]
    expect(said(yes).lines[0]).toBe("The branch was pushed, under no rule this record carries.")
    const unknown = said([exit("git push", "allow", { rule: "push-agent-branch-private" }), exit("gh pr create", "allow", { rule: "push-agent-branch-private" })], {})
    expect(unknown.lines[0]).toBe("The branch was pushed and the pull request was opened, under no rule this record carries.")
    expect(unknown.lines.join(" ")).not.toMatch(/was not pushed|No push/)
  })
})
