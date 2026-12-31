import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, within } from "@testing-library/react"

const nav = vi.hoisted(() => ({ push: vi.fn() }))
const saved = vi.hoisted(() => ({ saveBlob: vi.fn() }))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push }),
  useParams: () => ({ workspace: "acme" }),
}))
vi.mock("sonner", () => ({ toast: toasts }))
vi.mock("@/lib/api/project-service", () => ({ saveBlob: saved.saveBlob }))

import { VerificationView } from "./verification-view"
import type { MissionEvidence } from "@/lib/api/delivery-service"
import { CONSTANTS_EN } from "@/lib/constants_en"
import { brokenChain, chained, example, exampleKey, large, manyFiles, running, tamperedTitle } from "@/lib/delivery/__tests__/records"
import { useDeliveryStore } from "@/lib/store/delivery-store"

/**
 * La page de vérification à l'écran (R212) : remplie depuis le dossier seul, vérifiée dans l'app avant d'en rien dire
 * (R161 B1), une phrase d'abord et le détail à un clic (R161 M1), et elle s'exporte. Les essais partent des captures de la
 * revue des écrans de #552 (R161) et des sondes de la relecture du code (R159).
 */
const t = CONSTANTS_EN.verification

describe("VerificationView", () => {
  const fetchEvidence = vi.fn<(slug: string, runId: number) => Promise<MissionEvidence | null>>()
  const fetchEvidenceKeys = vi.fn<(slug: string) => Promise<string[] | null>>()
  const downloadEvidence = vi.fn<(slug: string, runId: number, format: "json" | "md") => Promise<boolean>>()

  function show(file: MissionEvidence | null | undefined, keys: string[] | null = [exampleKey()]) {
    fetchEvidence.mockResolvedValue(file ?? null)
    fetchEvidenceKeys.mockResolvedValue(keys)
    useDeliveryStore.setState({
      evidence: file === undefined ? {} : { 42: file }, evidenceKeys: { acme: keys }, fetchEvidence, fetchEvidenceKeys, downloadEvidence,
    })
    return render(<VerificationView runId={42} />)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    downloadEvidence.mockResolvedValue(true)
    useDeliveryStore.setState({ evidenceLegacy: {} })
  })

  it("R161 B1 : lit le dossier et les clés de l'instance, dit qu'elle vérifie, puis ce qu'elle a vérifié, où et quand", async () => {
    show(example())

    expect(fetchEvidence).toHaveBeenCalledWith("acme", 42)
    expect(fetchEvidenceKeys).toHaveBeenCalledWith("acme")
    expect(screen.getByText(t.checking)).toBeInTheDocument()
    expect(await screen.findByText(/^Checked in this app on .+: every digest of the chain holds \(25 events\)/)).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Verification of WEB-48: Fix the footer links" })).toBeInTheDocument()
    // Hors de l'app de bureau, la garde `same-machine` ne dit que « peut-être » (R161 N8).
    expect(screen.getByText(t.verdict.trustedMaybeSameMachine)).toBeInTheDocument()
    expect(screen.getByText(t.verdict.runnerFacts)).toBeInTheDocument()
    expect(screen.queryByText(t.checking)).not.toBeInTheDocument()
  })

  it("R159 de #552, second tour, V4 : rien du dossier avant la fin de sa vérification, pas même le titre de la demande", async () => {
    show(tamperedTitle().file)

    // La vue observée avant la fin de sa vérification : le titre de la page, « Checking », et rien d'autre du dossier.
    expect(screen.getByRole("heading", { name: t.title })).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent(t.checking)
    expect(document.body.textContent).not.toContain("Fix the header links")
    expect(document.body.textContent).not.toContain("WEB-48")
    expect(screen.queryByRole("region", { name: t.sections.request })).not.toBeInTheDocument()
    expect(await screen.findByText(t.verdict.textsOne)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain("Fix the header links")
  })

  it("R161 N1 : une chaîne cassée se dit dans une alerte à part, et la phrase vient après « What the changed record says: »", async () => {
    show(brokenChain().file)

    const alert = await screen.findByRole("alert")
    expect(within(alert).getByText(t.changedRecord.title)).toBeInTheDocument()
    // Sa ligne ne redit pas son titre (R161 O4 du troisième tour de #552).
    expect(within(alert).getByText(/^Checked in this app on .*: its chain breaks at event \d+/)).toBeInTheDocument()
    expect(within(alert).getAllByText(/this record was changed after it was written/i)).toHaveLength(1)
    const says = screen.getByText(t.changedRecord.says)
    const sentence = screen.getByText(/^Ada asked for “Fix the footer links”/)
    expect(says.compareDocumentPosition(sentence) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(alert.compareDocumentPosition(says) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("un arbre du travail qui se contredit a son propre titre, sur la page et sur la page téléchargée", async () => {
    const at = (type: string, data: Record<string, unknown>) => ({ type, data })
    show({ ...chained([at("mission.started", { mission: 42, workspace: "acme" }), at("action.decided", { kind: "decision", tool: "Read", agent: 7 }),
      at("mission.ended", { status: "DONE" })], { format: "taskforce-evidence/2" }), mission: { id: 42, workspace: "acme" } } as never)

    const alert = await screen.findByRole("alert")
    expect(within(alert).getByText(t.contradictsItself.title)).toBeInTheDocument()
    expect(within(alert).getByText(/^Event 2: it names sub-agent 7/)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(t.changedRecord.title)
    expect(document.body.textContent).not.toContain(t.changedRecord.says)
  })

  it("un dossier sain n'a pas d'alerte, même avec ses réserves ordinaires", async () => {
    show(example())
    await screen.findByText(/^Checked in this app on/)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByText(t.changedRecord.says)).not.toBeInTheDocument()
  })

  it("une chaîne cassée se dit en tête ; un texte changé n'est pas montré comme la demande", async () => {
    const { unmount } = show(brokenChain().file)
    expect(await screen.findByText(/^Checked in this app on .*: its chain breaks at event \d+/)).toBeInTheDocument()
    unmount()

    show(tamperedTitle().file)
    expect(await screen.findByText(t.verdict.textsOne)).toBeInTheDocument()
    expect(screen.getByText(/^The request's title was changed after the record was written/)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain("Fix the header links")
  })

  it("R161 de #595, F2 : l'adresse lue marque la lettre qui passe pour latine, par la puce de la carte et de la liste", async () => {
    const lookalike = "https://g\u0456thub.com/acme/app/"
    show(chained([
      { type: "mission.started", data: { mission: 42, workspace: "acme", sources: [{ url: lookalike, from: "task" }] } },
      { type: "action.decided", actor: { kind: "rule", id: "fetch-web" }, data: { kind: "decision", tool: "WebFetch", effect: "allow",
        facts: [{ tool: "WebFetch", actor: "agent", action: "web.fetch", url: lookalike, host: "xn--gthub-n2e.com", source: "provided" }] } },
      { type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: { kind: "read", tool: "WebFetch", text: lookalike,
        action: "web.fetch", url: lookalike, source: "provided", ok: true, status: 200, bytes: 100 } },
    ], { format: "taskforce-evidence/2" }), null)
    await screen.findByText(/^Checked in this app on/)

    const read = screen.getByRole("region", { name: t.sections.read })
    fireEvent.click(within(read).getByRole("button", { name: `Show the details of ${t.sections.read}` }))
    const chip = within(read).getByText("U+0456")
    expect(chip).toHaveClass("whitespace-nowrap", "text-ink-yellow")
    expect(chip.parentElement).toHaveTextContent("Read https://gU+0456thub.com/acme/app/")
    expect(within(read).getByText(/are marked with their code: U\+0456\.$/)).toBeInTheDocument()
  })

  it("les fichiers que l'agent a lus : repliés, chaque nom seul sur sa ligne, marqué comme le sien", async () => {
    const readFile = (path: string) => ({ type: "action.decided", actor: { kind: "rule", id: "read-files" }, data: { kind: "decision",
      tool: "Read", effect: "allow", text: path, facts: [{ tool: "Read", actor: "agent", action: "file.read", path }] } })
    show(chained([
      { type: "mission.started", data: { mission: 42, workspace: "acme", agent: { kind: "claude-code" } } },
      readFile("src/results.js"),
      readFile("src/a\u202e.js"),
    ], { format: "taskforce-evidence/2" }), null)
    await screen.findByText(/^Checked in this app on/)

    const read = screen.getByRole("region", { name: t.sections.read })
    fireEvent.click(within(read).getByRole("button", { name: `Show the details of ${t.sections.read}` }))
    expect(within(read).getByText(/^Claude Code opened 2 files of its copy of the repository with its file-reading tool\./)).toBeInTheDocument()
    // Repliée : le bouton d'abord, la liste cachée après lui, jamais une liste vide.
    const button = within(read).getByRole("button", { name: "Show the 2 files it opened" })
    const list = document.getElementById(button.getAttribute("aria-controls") ?? "")
    expect(list?.tagName).toBe("UL")
    expect(list).not.toBeVisible()
    expect(button.compareDocumentPosition(list as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(button.parentElement?.querySelectorAll("ul:empty")).toHaveLength(0)
    expect(within(read).getByText("src/results.js")).not.toBeVisible()
    fireEvent.click(button)
    expect(within(read).getByText("src/results.js")).toBeVisible()
    // Le bouton reste à sa place, son focus avec lui, et dit ce qu'il fait : la liste, qui ne montrait aucun nom, se replie toute.
    expect(button).toHaveTextContent(t.hideFiles)
    expect(button).toHaveAttribute("aria-expanded", "true")
    expect(button).toHaveClass("focus-visible:ring-2")
    const name = within(read).getByText("src/results.js").closest("li")
    expect(name).toHaveAttribute("data-agent", "true")
    // Un long nom passe à la ligne, jamais hors de la page.
    expect(name).toHaveClass("font-mono", "max-w-full", "[overflow-wrap:anywhere]")
    expect(within(read).getByText("U+202E")).toHaveClass("text-ink-yellow")
  })

  it("une action refusée se nomme sous le compte : le texte de l'agent marqué, la raison de TaskForce à part ; au-delà de cinq, repliées", async () => {
    const refused = (i: number) => ({ type: "action.decided", actor: { kind: "rule", id: "no-agent-gh" }, data: { kind: "decision",
      tool: "Bash", effect: "deny", text: `gh issue view ${i} --repo acme/${"web".repeat(60)}`, facts: [{ action: "shell", actor: "agent", command: "gh" }] } })
    show(chained([
      { type: "mission.started", data: { mission: 42, workspace: "acme", agent: { kind: "claude-code" } } },
      ...[1, 2, 3, 4, 5, 6].map(refused),
    ], { format: "taskforce-evidence/2", rules: { rules: [{ id: "no-agent-gh", class: "irreversible", reason: "The GitHub CLI acts outside the copy." }] } }), null)
    await screen.findByText(/^Checked in this app on/)

    const section = screen.getByRole("region", { name: t.sections.classification })
    fireEvent.click(within(section).getByRole("button", { name: `Show the details of ${t.sections.classification}` }))
    const button = within(section).getByRole("button", { name: "Show the 6 refused actions" })
    fireEvent.click(button)
    expect(button).toHaveTextContent("Hide the refused actions")
    const chip = within(section).getByText(/^gh issue view 1 --repo/).closest("[data-agent='true']")
    expect(chip).toHaveClass("max-w-full", "[overflow-wrap:anywhere]")
    expect(chip?.parentElement?.lastElementChild).toHaveTextContent("event 2, refused by the rule “The GitHub CLI acts outside the copy”")
    expect(chip?.parentElement?.lastElementChild).not.toHaveAttribute("data-agent")
    // Un lecteur d'écran lit la commande, une pause, puis la note : jamais d'un trait.
    const pause = chip?.nextElementSibling
    expect(pause).toHaveClass("sr-only")
    expect(pause?.textContent).toBe(". ")
    expect(chip?.parentElement?.textContent).toMatch(/acme\/(web)+\. event 2, refused by the rule/)
  })

  it("le bouton d'une liste dit ce qu'il fait : moins de noms quand dix restent, tout cacher sinon, au singulier pour un seul", async () => {
    show(chained([
      { type: "mission.started", data: { mission: 42, workspace: "acme" } },
      { type: "action.decided", actor: { kind: "rule", id: "read-files" }, data: { kind: "decision", tool: "Read", effect: "allow",
        facts: [{ tool: "Read", actor: "agent", action: "file.read", path: "src/only.ts" }] } },
    ], { format: "taskforce-evidence/2" }), null)
    await screen.findByText(/^Checked in this app on/)

    const read = screen.getByRole("region", { name: t.sections.read })
    fireEvent.click(within(read).getByRole("button", { name: `Show the details of ${t.sections.read}` }))
    const button = within(read).getByRole("button", { name: "Show the file it opened" })
    fireEvent.click(button)
    expect(button).toHaveTextContent(t.hideFile)
    expect(t.hideFile).toBe("Hide the file")
    expect(t.showFewerFiles).toBe("Show fewer files")
  })

  it("R159 de #598, M1 : un nom tout en cyrillique, de la liste large, se marque lettre par lettre sous .com", async () => {
    const spoof = "https://\u043e\u0440\u0435\u043f\u0430\u0456.com/"
    show(chained([
      { type: "mission.started", data: { mission: 42, workspace: "acme", sources: [{ url: spoof, from: "task" }] } },
      { type: "action.decided", actor: { kind: "rule", id: "fetch-web" }, data: { kind: "decision", tool: "WebFetch", effect: "allow",
        facts: [{ tool: "WebFetch", actor: "agent", action: "web.fetch", url: spoof, host: "xn--80aj0afd9k.com", source: "provided" }] } },
      { type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: { kind: "read", tool: "WebFetch", text: spoof,
        action: "web.fetch", url: spoof, source: "provided", ok: true, status: 200, bytes: 100 } },
    ], { format: "taskforce-evidence/2" }), null)
    await screen.findByText(/^Checked in this app on/)

    const read = screen.getByRole("region", { name: t.sections.read })
    fireEvent.click(within(read).getByRole("button", { name: `Show the details of ${t.sections.read}` }))
    expect(within(read).getByText("U+043F").parentElement).toHaveTextContent("Read https://U+043EU+0440U+0435U+043FU+0430U+0456.com/")
    expect(within(read).getByText(/are marked with their code: U\+043E, U\+0440, U\+0435, U\+043F, U\+0430, U\+0456\.$/)).toBeInTheDocument()
  })

  it("R159 de #598, second tour, N1 : un point que le navigateur lit comme un point coupe le nom lu, et se marque", async () => {
    const spoof = "https://\u043e\u0440\u0435\u043f\u0430\u0456\uff61com/"
    show(chained([
      { type: "mission.started", data: { mission: 42, workspace: "acme", sources: [{ url: spoof, from: "task" }] } },
      { type: "action.decided", actor: { kind: "rule", id: "fetch-web" }, data: { kind: "decision", tool: "WebFetch", effect: "allow",
        facts: [{ tool: "WebFetch", actor: "agent", action: "web.fetch", url: spoof, host: "xn--80aj0afd9k.com", source: "provided" }] } },
      { type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: { kind: "read", tool: "WebFetch", text: spoof,
        action: "web.fetch", url: spoof, source: "provided", ok: true, status: 200, bytes: 100 } },
    ], { format: "taskforce-evidence/2" }), null)
    await screen.findByText(/^Checked in this app on/)

    const read = screen.getByRole("region", { name: t.sections.read })
    fireEvent.click(within(read).getByRole("button", { name: `Show the details of ${t.sections.read}` }))
    expect(within(read).getByText("U+FF61").parentElement).toHaveTextContent("Read https://U+043EU+0440U+0435U+043FU+0430U+0456U+FF61com/")
    expect(within(read).getByText(/are marked with their code: U\+043E, U\+0440, U\+0435, U\+043F, U\+0430, U\+0456, U\+FF61\.$/))
      .toBeInTheDocument()
  })

  it("R159 de #602 : une étiquette dont les écritures ne vont pas ensemble se marque lettre par lettre dans l'adresse lue", async () => {
    const mixed = "https://\u0440\u0430\u0443\u0440\u0430\u4e28.com/"
    show(chained([
      { type: "mission.started", data: { mission: 42, workspace: "acme", sources: [{ url: mixed, from: "task" }] } },
      { type: "action.decided", actor: { kind: "rule", id: "fetch-web" }, data: { kind: "decision", tool: "WebFetch", effect: "allow",
        facts: [{ tool: "WebFetch", actor: "agent", action: "web.fetch", url: mixed, host: "xn--80aa0cbo8164i.com", source: "provided" }] } },
      { type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: { kind: "read", tool: "WebFetch", text: mixed,
        action: "web.fetch", url: mixed, source: "provided", ok: true, status: 200, bytes: 100 } },
    ], { format: "taskforce-evidence/2" }), null)
    await screen.findByText(/^Checked in this app on/)

    const read = screen.getByRole("region", { name: t.sections.read })
    fireEvent.click(within(read).getByRole("button", { name: `Show the details of ${t.sections.read}` }))
    expect(within(read).getByText("U+4E28").parentElement).toHaveTextContent("Read https://U+0440U+0430U+0443U+0440U+0430U+4E28.com/")
    expect(within(read).getByText(/are marked with their code: U\+0440, U\+0430, U\+0443, U\+4E28\.$/)).toBeInTheDocument()
  })

  it("R159 de #603 : un sosie entier suivi d'un signe se marque dans l'adresse lue, le signe avec lui", async () => {
    const apple = "https://\u0430\u0440\u0440\u04cf\u0435\u02bc.com/"
    show(chained([
      { type: "mission.started", data: { mission: 42, workspace: "acme", sources: [{ url: apple, from: "task" }] } },
      { type: "action.decided", actor: { kind: "rule", id: "fetch-web" }, data: { kind: "decision", tool: "WebFetch", effect: "allow",
        facts: [{ tool: "WebFetch", actor: "agent", action: "web.fetch", url: apple, host: "xn--mqa75epa7ba27f.com", source: "provided" }] } },
      { type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: { kind: "read", tool: "WebFetch", text: apple,
        action: "web.fetch", url: apple, source: "provided", ok: true, status: 200, bytes: 100 } },
    ], { format: "taskforce-evidence/2" }), null)
    await screen.findByText(/^Checked in this app on/)

    const read = screen.getByRole("region", { name: t.sections.read })
    fireEvent.click(within(read).getByRole("button", { name: `Show the details of ${t.sections.read}` }))
    expect(within(read).getByText("U+02BC").parentElement).toHaveTextContent("Read https://U+0430U+0440U+0440U+04CFU+0435U+02BC.com/")
    expect(within(read).getByText(/are marked with their code: U\+0430, U\+0440, U\+04CF, U\+0435, U\+02BC\.$/)).toBeInTheDocument()
  })

  it("R161 de #595, second tour, M1 : un vrai nom russe lu sur le web se montre tel quel, sans puce", async () => {
    const real = "https://\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444/"
    show(chained([
      { type: "mission.started", data: { mission: 42, workspace: "acme", sources: [{ url: real, from: "task" }] } },
      { type: "action.decided", actor: { kind: "rule", id: "fetch-web" }, data: { kind: "decision", tool: "WebFetch", effect: "allow",
        facts: [{ tool: "WebFetch", actor: "agent", action: "web.fetch", url: real, host: "xn--e1afmkfd.xn--p1ai", source: "provided" }] } },
      { type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: { kind: "read", tool: "WebFetch", text: real,
        action: "web.fetch", url: real, source: "provided", ok: true, status: 200, bytes: 100 } },
    ], { format: "taskforce-evidence/2" }), null)
    await screen.findByText(/^Checked in this app on/)

    const read = screen.getByRole("region", { name: t.sections.read })
    fireEvent.click(within(read).getByRole("button", { name: `Show the details of ${t.sections.read}` }))
    expect(within(read).getByText(real).parentElement).toHaveTextContent(`Read ${real}`)
    expect(within(read).queryByText(/^U\+/)).toBeNull()
  })

  it("R161 M1 : une phrase d'abord ; chaque rubrique montre sa première ligne, le détail à un clic", async () => {
    show(example())
    await screen.findByText(/^Checked in this app on/)

    expect(screen.getByText(/^Ada asked for “Fix the footer links”\. 1 file changed, in a pull request\./)).toBeInTheDocument()
    for (const title of Object.values(t.sections)) expect(screen.getByRole("heading", { name: title })).toBeInTheDocument()
    const request = screen.getByRole("region", { name: t.sections.request })
    expect(within(request).getByText("Requested: Fix the footer links")).toBeInTheDocument()
    expect(within(request).queryByText(/^Written by Grace/)).not.toBeVisible()

    const details = within(request).getByRole("button", { name: `Show the details of ${t.sections.request}` })
    expect(details).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(details)
    expect(details).toHaveAttribute("aria-expanded", "true")
    expect(within(request).getByText(/^Written by Grace on /)).toBeInTheDocument()
    expect(within(request).getByText("The footer still links to the old documentation site. Point the three links to docs.example.com.")).toBeInTheDocument()
    fireEvent.click(within(request).getByRole("button", { name: `Hide the details of ${t.sections.request}` }))
    expect(within(request).queryByText(/^Written by Grace/)).not.toBeVisible()
  })

  it("R161 M2 et R159 P7 : le résumé de l'agent marqué comme le sien, sans Markdown brut ; un lien vers GitHub seulement", async () => {
    show(example())
    await screen.findByText(/^Checked in this app on/)

    const changed = screen.getByRole("region", { name: t.sections.changed })
    fireEvent.click(within(changed).getByRole("button", { name: `Show the details of ${t.sections.changed}` }))
    // Le résumé de l'agent, et le nom du fichier qu'il a changé, chacun marqué comme le sien.
    const agent = [...document.querySelectorAll("[data-agent='true']")].map((node) => node.textContent ?? "")
    expect(agent).toHaveLength(2)
    expect(agent[0]).toBe("src/components/footer.tsx")
    expect(agent[1]).toContain("What I did")
    expect(agent[1]).not.toMatch(/##|`/)
    expect(within(changed).getByRole("link", { name: "https://github.com/acme/website/pull/212" }))
      .toHaveAttribute("href", "https://github.com/acme/website/pull/212")
    expect(document.body.textContent).not.toMatch(/complian|conforme|Checked off|Class of the change/i)
  })

  it("R161 M1 et M2 : douze fichiers et un long résumé se replient, avec leur nombre, au clavier", async () => {
    show(large(), [])
    await screen.findByText(/^Checked in this app on/)

    const changed = screen.getByRole("region", { name: t.sections.changed })
    expect(within(changed).getByText("src/file-9.ts", { exact: false })).toBeVisible()
    expect(within(changed).getByText("src/file-11.ts", { exact: false })).not.toBeVisible()
    const files = within(changed).getByRole("button", { name: "Show all 12 files" })
    fireEvent.click(files)
    expect(within(changed).getByText("src/file-11.ts", { exact: false })).toBeVisible()
    expect(within(changed).getByRole("button", { name: t.showFewerFiles })).toHaveAttribute("aria-expanded", "true")

    fireEvent.click(within(changed).getByRole("button", { name: `Show the details of ${t.sections.changed}` }))
    expect(within(changed).queryByText("Step 8")).not.toBeInTheDocument()
    fireEvent.click(within(changed).getByRole("button", { name: t.showMore }))
    expect(within(changed).getByText("Step 8")).toBeInTheDocument()
    fireEvent.click(within(changed).getByRole("button", { name: t.showLess }))
    expect(within(changed).queryByText("Step 8")).not.toBeInTheDocument()
  })

  it("R161 N9 du second tour : chaque dépliant nomme sa rubrique, et ce qu'il commande est dans la page, caché", async () => {
    show(example())
    await screen.findByText(/^Checked in this app on/)

    // Un nom par rubrique : un lecteur d'écran ne liste plus huit boutons pareils.
    const buttons = screen.getAllByRole("button", { name: /^Show the details/ })
    expect(buttons.length).toBeGreaterThan(1)
    expect(new Set(buttons.map((b) => b.getAttribute("aria-label"))).size).toBe(buttons.length)
    expect(screen.getByRole("button", { name: `Show the details of ${t.sections.classification}` })).toHaveTextContent(t.showDetails)
    // Replié, le détail reste dans la page, caché : `aria-controls` le trouve.
    for (const button of buttons) {
      const controlled = document.getElementById(button.getAttribute("aria-controls") ?? "")
      expect(controlled).not.toBeNull()
      expect(controlled).not.toBeVisible()
    }
    // Les dépliants imbriqués nomment leur texte : la description, le brief.
    const request = screen.getByRole("region", { name: t.sections.request })
    fireEvent.click(within(request).getByRole("button", { name: `Show the details of ${t.sections.request}` }))
    expect(within(request).getByText(t.showDescription)).toBeVisible()
    expect(within(request).getByText(t.showBrief)).toBeVisible()
    expect(within(request).queryByText(t.showDetails)).toBeNull()
  })

  it("R161 N7 du second tour : 345 fichiers dont 300 listés, le bouton compte les 300, et les 45 autres se lisent sans déplier", async () => {
    show(manyFiles(300, 45), [])
    await screen.findByText(/^Checked in this app on/)

    const changed = screen.getByRole("region", { name: t.sections.changed })
    expect(within(changed).getByText("345 files changed: 345 lines added, 0 removed. The record names 300 of them, as the agent wrote them, "
      + "and counts the other 45 without their names:")).toBeInTheDocument()
    fireEvent.click(within(changed).getByRole("button", { name: "Show the 300 listed files" }))
    expect(within(changed).getByText("src/file-299.ts", { exact: false })).toBeInTheDocument()
    expect(within(changed).queryByRole("button", { name: /Show all/ })).toBeNull()
  })

  it("R161 B3 : une mission en cours le dit, avec l'heure de lecture, et se relit", async () => {
    show(running(), [])
    await screen.findByText(t.verdict.notSealedRunning)

    expect(screen.getByText(/^The mission is still running: this page shows its record as it was at \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: t.refresh }))
    expect(fetchEvidence).toHaveBeenCalledTimes(2)
  })

  it("v-d du second tour de #552 : une relecture qui échoue ne change pas l'heure affichée", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date("2026-11-24T09:00:00.000Z"))
      show(running(), [])
      await screen.findByText(t.verdict.notSealedRunning)
      expect(screen.getByText(/as it was at 2026-11-24 09:00 UTC\./)).toBeInTheDocument()

      vi.setSystemTime(new Date("2026-11-24T11:00:00.000Z"))
      let answer: (file: MissionEvidence | null) => void = () => undefined
      fetchEvidence.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      fireEvent.click(screen.getByRole("button", { name: t.refresh }))
      expect(fetchEvidence).toHaveBeenCalledTimes(2)
      // La relecture échoue, et React a rendu ce qu'elle change.
      await act(async () => {
        answer(null)
        await Promise.resolve()
      })

      expect(screen.getByText(/as it was at 2026-11-24 09:00 UTC\./)).toBeInTheDocument()
      expect(screen.queryByText(/as it was at 2026-11-24 11:00 UTC\./)).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("R159 P2 et R161 M3 : un 403 ou un 404, un seul message neutre, un titre et le retour à la mission", () => {
    show(null)

    expect(screen.getByRole("heading", { name: t.title })).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent(t.denied)
    expect(screen.getByText(t.deniedHint)).toBeInTheDocument()
    fireEvent.click(screen.getByRole("link", { name: t.back }))
    expect(nav.push).toHaveBeenCalledWith("/acme/missions/42", { scroll: false })
  })

  it("N4 du second tour de #551 : un dossier d'avant la 1.18 qu'on ne peut pas ouvrir en JSON le dit, et offre son export Markdown", async () => {
    useDeliveryStore.setState({ evidenceLegacy: { 42: true } })
    show(null)

    expect(screen.getByRole("heading", { name: t.title })).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent(t.legacyDenied)
    expect(screen.queryByText(t.denied)).not.toBeInTheDocument()
    expect(screen.getByText(t.legacyDeniedHint)).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: t.downloadMarkdown }))
    expect(downloadEvidence).toHaveBeenCalledWith("acme", 42, "md")
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith(t.markdownDownloaded))
    expect(screen.getByRole("link", { name: t.back })).toBeInTheDocument()
  })

  it("R161 M3 : une lecture qui échoue le dit, avec un titre, et propose de réessayer", async () => {
    show(undefined)

    expect(await screen.findByText(t.failed)).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: t.title })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: t.back })).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: t.tryAgain }))
    expect(fetchEvidence).toHaveBeenCalledTimes(2)
  })

  it("attend le dossier sans rien affirmer", () => {
    fetchEvidence.mockReturnValue(new Promise(() => {}))
    fetchEvidenceKeys.mockResolvedValue([])
    useDeliveryStore.setState({ evidence: {}, evidenceKeys: {}, fetchEvidence, fetchEvidenceKeys, downloadEvidence })
    render(<VerificationView runId={42} />)

    expect(screen.getByRole("status")).toHaveTextContent(t.loading)
  })

  it("R161 B1, M6 et F5 : la page ne s'exporte qu'une fois vérifiée, en un fichier qui dit ce qui a été vérifié, et porte son dossier", async () => {
    show(example())
    // Rien du dossier, ni son export, avant la fin de la vérification (V4).
    expect(screen.queryByRole("button", { name: t.record.download })).not.toBeInTheDocument()
    await screen.findByText(/^Checked in this app on/)
    const download = screen.getByRole("button", { name: t.record.download })
    expect(download).toBeEnabled()

    fireEvent.click(download)

    expect(saved.saveBlob).toHaveBeenCalledWith(expect.any(Blob), "verification-run-42.html")
    const html = await (saved.saveBlob.mock.calls[0]?.[0] as Blob).text()
    expect(html).toContain("<details class=\"section\" id=\"request\" open>")
    expect(html).toContain("id=\"taskforce-evidence\"")
    expect(html).toContain("Content-Security-Policy")
    expect(html).toMatch(/Assembled by TaskForce .+ \(.*\) on \d{4}-\d\d-\d\d \d\d:\d\d UTC, from the record of mission 42 of the workspace acme\./)
    expect(html).toContain("npm run verify -- evidence-run-42.json")
    expect(toasts.success).toHaveBeenCalledWith(t.record.downloaded)
  })

  it("dit quand l'export échoue", async () => {
    saved.saveBlob.mockImplementationOnce(() => {
      throw new Error("no disk")
    })
    show(example())
    await screen.findByText(/^Checked in this app on/)

    fireEvent.click(screen.getByRole("button", { name: t.record.download }))

    expect(toasts.error).toHaveBeenCalledWith(t.record.downloadFailed)
  })

  it("R161 M6 : offre le dossier lui-même, en JSON, à côté de la page", async () => {
    show(example())
    await screen.findByText(/^Checked in this app on/)

    fireEvent.click(screen.getByRole("button", { name: t.record.downloadRecord }))
    expect(downloadEvidence).toHaveBeenCalledWith("acme", 42, "json")
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith(t.record.recordDownloaded))

    downloadEvidence.mockResolvedValueOnce(false)
    fireEvent.click(screen.getByRole("button", { name: t.record.downloadRecord }))
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith(t.record.recordDownloadFailed))
  })
})
