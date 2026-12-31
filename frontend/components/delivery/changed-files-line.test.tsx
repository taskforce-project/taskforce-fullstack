import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useParams: () => ({ workspace: "acme" }) }))
vi.mock("@/lib/hooks/use-pane-navigation", () => ({ usePaneNavigation: () => ({ openMission: vi.fn() }) }))

import { ChangedFilesLine } from "./changed-files-line"
import type { MissionChanges, MissionFileChange } from "@/lib/api/delivery-service"
import { useDeliveryStore } from "@/lib/store/delivery-store"

const file = (over: Partial<MissionFileChange> = {}): MissionFileChange => ({
  path: "src/footer.tsx", status: "modified", added: 2, removed: 21, binary: false, truncated: false, withheld: false,
  revision: "r1", reverting: false, error: null, updatedAt: null, ...over,
})
const changes = (over: Partial<MissionChanges> = {}): MissionChanges => ({
  mode: "repo", live: false, added: 2, removed: 61, more: 0,
  files: [file(), file({ path: "src/analytics.ts", status: "deleted", added: 0, removed: 40 })],
  canRevert: true, canComment: true, canCorrect: false, blockedReason: null, correction: null, ...over,
})

const fetchMissionChanges = vi.fn().mockResolvedValue(null)
const fetchFileDiff = vi.fn().mockResolvedValue(null)

function show(value: MissionChanges | undefined, { failed = false, ...props }: { failed?: boolean; nothingToApply?: boolean; pullRequest?: boolean; canRetry?: boolean } = {}) {
  useDeliveryStore.setState({
    missionChanges: value ? { 100: value } : {}, missionChangesFailed: failed ? { 100: true } : {}, fileDiffs: {}, changeErrors: {},
    fetchMissionChanges, fetchFileDiff,
  })
  return render(<ChangedFilesLine slug="acme" run={{ id: 100, issueId: 28 }} nothingToApply={false} pullRequest canRetry {...props} />)
}

describe("ChangedFilesLine: what a mission changed, before anyone applies it", () => {
  const initial = useDeliveryStore.getState()
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    useDeliveryStore.setState(initial, true)
  })

  it("says how many files and lines, and opens the list in place, each file with its changes", () => {
    show(changes())

    const line = screen.getByText(/^2 files changed/).closest("summary") as HTMLElement
    expect(line).toHaveTextContent("2 files changed, +2 −61")
    expect(within(line).getByRole("img", { name: "2 added, 61 removed" })).toBeInTheDocument()
    expect(line.closest("details")).not.toHaveAttribute("open")

    const list = screen.getByRole("list", { name: "Files changed" })
    expect(line.closest("details")).toContainElement(list)
    expect(within(list).getAllByRole("listitem")).toHaveLength(2)
    fireEvent.click(within(list).getByRole("button", { name: "Open the changes of src/footer.tsx" }))
    expect(fetchFileDiff).toHaveBeenCalledWith("acme", 100, "src/footer.tsx")
    // On lit ici ; remettre un fichier se fait dans le bloc des changements.
    expect(within(list).queryByRole("button", { name: /Put this file back/ })).toBeNull()
  })

  it("counts the files past the limit, and names a single one", () => {
    show(changes({ more: 3 }))
    expect(screen.getByText(/^5 files changed/)).toBeInTheDocument()
    expect(screen.getByText("and 3 more files")).toBeInTheDocument()
    cleanup()
    show(changes({ files: [file()] }))
    expect(screen.getByText(/^1 file changed/)).toBeInTheDocument()
  })

  it("has no line count for the files of a temporary folder", () => {
    show(changes({ mode: "scratch", files: [file({ status: "written", removed: null })] }))
    expect(screen.getByText("1 file changed").closest("summary")?.textContent).toBe("1 file changed")
  })

  it.each([["not read yet", undefined], ["read while the agent was still at work", changes({ live: true })]])("%s: it says it is reading", (_label, value) => {
    show(value)
    expect(screen.getByRole("status")).toHaveTextContent("Reading which files changed…")
    expect(screen.queryByText(/^\d+ files? changed/)).toBeNull()
  })

  it("says it couldn't read them, even with an older list, and reads them again", () => {
    show(changes(), { failed: true })
    expect(screen.getByRole("alert")).toHaveTextContent("TaskForce couldn't read which files changed.")
    expect(screen.queryByText(/^2 files changed/)).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Read them again" }))
    expect(fetchMissionChanges).toHaveBeenCalledWith("acme", 100)
  })

  it("leaves the retry to the card when it already offers to read the whole mission again", () => {
    show(changes(), { failed: true, canRetry: false })
    expect(screen.getByText("TaskForce couldn't read which files changed.")).toBeInTheDocument()
    // Une seule alerte à la fois : celle de la carte.
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.queryByRole("button", { name: "Read them again" })).toBeNull()
  })

  // Une liste vide pour un résultat qui s'applique ne veut pas dire que rien n'a changé.
  it.each([["an older runner", null], ["a list that never came", "repo" as const]])("%s: it says it has no list, and where to read the files", (_label, mode) => {
    const none = changes({ mode, files: [], added: 0, removed: 0 })
    show(none)
    expect(screen.getByText("TaskForce has no list of the files this mission changed. Read them on the pull request before you apply.")).toBeInTheDocument()
    cleanup()
    show(none, { pullRequest: false })
    expect(screen.getByText("TaskForce has no list of the files this mission changed.")).toBeInTheDocument()
  })

  it("a mission with nothing to apply and no file doesn't need the line; with files, it shows them", () => {
    expect(show(changes({ files: [], added: 0, removed: 0 }), { nothingToApply: true }).container).toBeEmptyDOMElement()
    cleanup()
    show(changes(), { nothingToApply: true })
    expect(screen.getByText(/^2 files changed/)).toBeInTheDocument()
  })
})
