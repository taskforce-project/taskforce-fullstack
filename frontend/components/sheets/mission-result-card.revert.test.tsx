import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

import { MissionResultCard } from "./mission-result-card";
import * as svc from "@/lib/api/delivery-service";
import type { DeliveryRun, MissionChanges, MissionEvidence } from "@/lib/api/delivery-service";
import { REVERT_POLL_MS, useDeliveryStore } from "@/lib/store/delivery-store";
import { useUserStore } from "@/lib/store/user-store";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ workspace: "acme" }),
  usePathname: () => "/acme/projects/3",
  useSearchParams: () => new URLSearchParams("issue=28"),
}));
vi.mock("@/lib/api/delivery-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/delivery-service")>()),
  getMissionChanges: vi.fn(),
  revertMissionFile: vi.fn(),
  getIssueRun: vi.fn(),
  getEvidence: vi.fn(),
}));

/**
 * Remettre un fichier se fait en deux temps : le serveur enregistre l'ordre et rend la main, le runner le fait ensuite. La
 * carte de résultat attend le runner, que le bloc des fichiers soit monté ou non, puis se relit une fois.
 */

const RUN: DeliveryRun = {
  id: 100, issueId: 28, issueKey: "TF-28", issueTitle: "Fix the footer links", projectId: 3, projectName: "TaskForce",
  providerKey: "claude-code", model: null, status: "DONE", summary: "Fixed 3 links in the footer.",
  resultUrl: "https://github.com/acme/website/pull/212", error: null, startedById: 7,
  createdAt: "2026-10-30T10:00:00", updatedAt: "2026-10-30T10:05:00", claimedAt: "2026-10-30T10:01:00",
  endedAt: "2026-10-30T10:04:30", rulesVersion: 12, branch: "tf/tf-28", commits: 2,
  tests: { command: "npm test", ran: true, passed: true, passedCount: 12, total: 12 }, outcome: null,
};

const file = (reverting: boolean) => ({
  path: "src/footer.tsx", status: "modified" as const, added: 1, removed: 0, binary: false, truncated: false, withheld: false,
  revision: "r1", reverting, error: null, updatedAt: null,
});
const listed = (...files: ReturnType<typeof file>[]): MissionChanges => ({
  mode: "repo", live: false, added: 1, removed: 0, more: 0, files, canRevert: true, canComment: true, canCorrect: false,
  blockedReason: null, correction: null,
});

/** Le faux serveur : chaque lecture des fichiers rend la suivante, puis la dernière. */
function server(...reads: MissionChanges[]) {
  let n = 0;
  vi.mocked(svc.getMissionChanges).mockImplementation(async () => reads[Math.min(n++, reads.length - 1)] as MissionChanges);
}

const show = () => render(<MissionResultCard slug="acme" issueId={28} issueKey="TF-28" issueTitle="Fix the footer links" responsible="Pierre" />);
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("MissionResultCard : un fichier remis, que le runner remet après la réponse du serveur", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    useUserStore.setState({ user: { id: "7", email: "ada@acme.dev", firstName: "Ada", lastName: "L", displayName: "Ada" } });
    useDeliveryStore.setState({ runs: { 28: RUN }, workspaceRuns: [RUN], activity: {}, resultErrors: {}, missionRereads: {}, missionChanges: {}, evidence: {} });
    vi.mocked(svc.revertMissionFile).mockResolvedValue(undefined);
    vi.mocked(svc.getIssueRun).mockResolvedValue({ ...RUN, tests: { ...RUN.tests!, stale: true } });
    vi.mocked(svc.getEvidence).mockResolvedValue({ events: [] } as unknown as MissionEvidence);
  });
  afterEach(() => { vi.useRealTimers(); });

  it("the card stays held while the runner puts the file back, then reads the mission once: never the old green", async () => {
    server(listed(file(false)), listed(file(true)), listed(file(true)), listed())
    show();
    await advance(0);
    expect(screen.getByText("12 of 12 passed")).toBeInTheDocument();

    // L'ordre vient du bloc des fichiers, qui n'est pas monté ici : la carte le sait par le magasin.
    let done: Promise<boolean> = Promise.resolve(false);
    act(() => { done = useDeliveryStore.getState().revertFile("acme", 28, 100, "src/footer.tsx"); });
    await advance(0);
    expect(screen.getByText("Putting a file back…")).toBeInTheDocument();
    expect(screen.queryByText("12 of 12 passed")).not.toBeInTheDocument();
    expect(screen.queryByText("Reading the mission again after your change")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(svc.getIssueRun).not.toHaveBeenCalled();

    await advance(REVERT_POLL_MS);
    expect(screen.getByText("Putting a file back…")).toBeInTheDocument();
    await advance(REVERT_POLL_MS);
    await act(async () => { await done; });

    expect(svc.getIssueRun).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Putting a file back…")).not.toBeInTheDocument();
    expect(screen.queryByText("12 of 12 passed")).not.toBeInTheDocument();
    expect(screen.getByText("The tests ran before you put a file back")).toBeInTheDocument();
  });

  it("a card shown while a file is being put back (another page, the mission opened again) holds Apply until it is done", async () => {
    server(listed(file(true)), listed(file(true)), listed());
    show();
    await advance(0);
    expect(screen.getByText("Putting a file back…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();

    await advance(REVERT_POLL_MS * 2);
    expect(screen.queryByText("Putting a file back…")).not.toBeInTheDocument();
    expect(screen.getByText("The tests ran before you put a file back")).toBeInTheDocument();
  });
});
