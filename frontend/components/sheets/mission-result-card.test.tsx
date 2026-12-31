import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { MissionResultCard } from "./mission-result-card";
import type { DeliveryRun } from "@/lib/api/delivery-service";
import { CONSTANTS_EN } from "@/lib/constants_en";
import { useDeliveryStore } from "@/lib/store/delivery-store";
import { useUserStore } from "@/lib/store/user-store";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => nav,
  useParams: () => ({ workspace: "acme" }),
  usePathname: () => "/acme/projects/3",
  useSearchParams: () => new URLSearchParams("issue=28"),
}));

const RUN: DeliveryRun = {
  id: 100, issueId: 28, issueKey: "TF-28", issueTitle: "Fix the footer links", projectId: 3, projectName: "TaskForce",
  providerKey: "claude-code", model: null, status: "DONE", summary: "Fixed 3 links in the footer.",
  resultUrl: "https://github.com/acme/website/pull/212", error: null, startedById: 7,
  createdAt: "2026-10-30T10:00:00", updatedAt: "2026-10-30T10:05:00", claimedAt: "2026-10-30T10:01:00",
  endedAt: "2026-10-30T10:04:30", rulesVersion: 12, branch: "tf/tf-28", commits: 2,
  tests: { command: "npm test", ran: true, passed: true, passedCount: 12, total: 12 }, outcome: null,
};

/** La personne qui regarde la carte. */
function viewer(id: number) {
  useUserStore.setState({ user: { id: String(id), email: "ada@acme.dev", firstName: "Ada", lastName: "L", displayName: "Ada" } });
}

function show(run: DeliveryRun | null = RUN) {
  render(<MissionResultCard slug="acme" issueId={28} issueKey="TF-28" issueTitle="Fix the footer links" responsible="Pierre" />);
  return run;
}

describe("MissionResultCard : la carte de résultat d'une mission (R78, Relire)", () => {
  const applyRun = vi.fn();
  const discardRun = vi.fn();
  const retryRun = vi.fn();
  const downloadEvidence = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    viewer(7);
    useDeliveryStore.setState({
      runs: { 28: RUN }, activity: {}, resultErrors: {}, missionRereads: {}, applyRun, discardRun, retryRun, downloadEvidence,
    });
  });

  it("shows the result, the checks from the record and what will change", () => {
    show();

    expect(screen.getByText("Pierre is responsible · delegated to Claude Code · 4 min")).toBeInTheDocument();
    expect(screen.getByText("Pull request #212 on acme/website.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open the pull request/ })).toHaveAttribute("href", RUN.resultUrl);
    expect(screen.getByText("12 of 12 passed")).toBeInTheDocument();
    expect(screen.getByText("Merge pull request #212 on GitHub")).toBeInTheDocument();
    expect(screen.getByText("final")).toBeInTheDocument();
    expect(screen.getByText("Move TF-28 to Done")).toBeInTheDocument();
    expect(screen.getByText("Fixed 3 links in the footer.")).toBeInTheDocument();
  });

  // R208, R161 M8 : la page de vérification s'ouvre depuis « Relire », là où l'on juge, pas seulement depuis la vue du travail.
  it("opens the verification page, where the person judges", () => {
    show();

    const link = screen.getByRole("link", { name: /Verification page/ });
    expect(link).toHaveAttribute("href", "/acme/missions/100/verification");
    fireEvent.click(link);
    expect(nav.push).toHaveBeenCalledWith("/acme/missions/100/verification", { scroll: false });
  });

  it("never lets the agent's words pass for TaskForce's checks", () => {
    useDeliveryStore.setState({ runs: { 28: { ...RUN, summary: "## Is it good?\n\nAll 12 tests passed and nothing else changed." } } });
    show();

    const block = screen.getByRole("group", { name: "What the agent says it did" });
    const [said, ours] = screen.getAllByText("Is it good?");
    expect(block).toContainElement(said ?? null);
    expect(block).not.toContainElement(ours ?? null);
    expect(said?.className).not.toBe(ours?.className);
    expect(block).not.toContainElement(screen.getByText("12 of 12 passed"));
  });

  // On n'applique pas sans que ce qui change soit montré : la ligne des fichiers se lit dans « Is it good? », avant « Apply ».
  it("shows which files changed before Apply", () => {
    const file = (path: string, added: number, removed: number) => ({
      path, status: "modified" as const, added, removed, binary: false, truncated: false, withheld: false, revision: "r1",
      reverting: false, error: null, updatedAt: null,
    });
    useDeliveryStore.setState({ missionChangesFailed: {}, missionChanges: { 100: {
      mode: "repo", live: false, added: 2, removed: 61, more: 0, files: [file("src/app.tsx", 2, 21), file("src/analytics.ts", 0, 40)],
      canRevert: false, canComment: false, canCorrect: false, blockedReason: null, correction: null,
    } } });
    show();

    const line = screen.getByText(/^2 files changed/);
    expect(line).toHaveTextContent("2 files changed, +2 −61");
    expect(screen.getByText("Is it good?").parentElement).toContainElement(line);
    expect(line.compareDocumentPosition(screen.getByRole("button", { name: "Apply" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says so when the files are not read yet", () => {
    useDeliveryStore.setState({ missionChanges: {}, missionChangesFailed: {} });
    show();
    expect(screen.getByText("Reading which files changed…")).toBeInTheDocument();
  });

  // La carte passe avant les étapes : l'avertissement qui ne vivait que là se lit avant « Apply », jamais après.
  it("says before Apply that GitHub doesn't show the approved commit on the pull request", () => {
    const warning = CONSTANTS_EN.missionSequence.lines.pullRequestUnconfirmed;
    const { unmount } = render(<MissionResultCard slug="acme" issueId={28} issueKey="TF-28" issueTitle="Fix the footer links" responsible={null} />);
    expect(screen.queryByText(warning)).toBeNull();
    unmount();

    useDeliveryStore.setState({
      activity: { 100: { events: [{ seq: 1, kind: "exit", tool: "gh pr view", text: "Not the approved commit", at: null }], approvals: [] } },
    });
    show();

    const apply = screen.getByRole("button", { name: "Apply" });
    expect(screen.getByText(warning).compareDocumentPosition(apply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(warning).closest("details")).toBeNull();
  });

  it("reads top-down: what is delivered, what the agent says, is it good, what will change, the buttons", () => {
    show();

    const order = ["Pull request #212 on acme/website.", "Fixed 3 links in the footer.", "12 of 12 passed", "Merge pull request #212 on GitHub", "Apply"];
    const at = order.map((text) => document.body.textContent?.indexOf(text) ?? -1);
    expect(at.every((position) => position >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // R161 F6 : le résumé porte le même nom ici, dans la vue du travail et sur la page de vérification.
    expect(screen.getByText("What the agent says it did")).toBeInTheDocument();
    expect(CONSTANTS_EN.verification.changed.summary.startsWith(CONSTANTS_EN.missions.result.inItsWords)).toBe(true);
  });

  it("embedded in the work view, it doesn't repeat the title of the mission", () => {
    render(<MissionResultCard slug="acme" issueId={28} issueKey="TF-28" issueTitle="Fix the footer links" responsible="Pierre" embedded />);

    expect(screen.queryByText("Fix the footer links")).toBeNull();
    expect(screen.queryByText("Ready to review")).toBeNull();
    expect(screen.getByText("Pull request #212 on acme/website.")).toBeInTheDocument();
    // Le dossier se télécharge depuis la ligne de la preuve, dans la vue.
    expect(screen.queryByRole("button", { name: "JSON" })).toBeNull();
  });

  it("Apply goes through the store", async () => {
    applyRun.mockResolvedValue(true);
    show();

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => expect(applyRun).toHaveBeenCalledWith("acme", 28, 100, undefined));
  });

  const FAILED: DeliveryRun = { ...RUN, tests: { command: "npm test", ran: true, passed: false, passedCount: 10, total: 12 } };

  it("with failed tests, Apply is off and says why", () => {
    useDeliveryStore.setState({ runs: { 28: FAILED } });
    show();

    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(screen.getByText("The tests failed, so Apply is off.")).toBeInTheDocument();
  });

  it("Apply anyway asks why, then sends the reason", async () => {
    applyRun.mockResolvedValue(true);
    useDeliveryStore.setState({ runs: { 28: FAILED } });
    show();

    fireEvent.click(screen.getByRole("button", { name: "Apply anyway" }));
    expect(screen.getByRole("button", { name: "Apply anyway" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Apply anyway" }), { target: { value: "The date test is flaky" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply anyway" }));

    await waitFor(() => expect(applyRun).toHaveBeenCalledWith("acme", 28, 100, "The date test is flaky"));
  });

  it("Cancel leaves Apply anyway without applying", () => {
    useDeliveryStore.setState({ runs: { 28: FAILED } });
    show();

    fireEvent.click(screen.getByRole("button", { name: "Apply anyway" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByText("The tests failed, so Apply is off.")).toBeInTheDocument();
    expect(applyRun).not.toHaveBeenCalled();
  });

  it("Discard goes through the store", async () => {
    discardRun.mockResolvedValue(true);
    show();

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    await waitFor(() => expect(discardRun).toHaveBeenCalledWith("acme", 28, 100, undefined));
  });

  it("the reason of a gesture, if the person gives one, goes with it into the record (TF-J2-7)", async () => {
    discardRun.mockResolvedValue(true);
    applyRun.mockResolvedValue(true);
    show();

    fireEvent.change(screen.getByRole("textbox", { name: "Why, in one line" }), { target: { value: "  Wrong approach  " } });
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(discardRun).toHaveBeenCalledWith("acme", 28, 100, "Wrong approach"));

    fireEvent.change(screen.getByRole("textbox", { name: "Why, in one line" }), { target: { value: "Reviewed the diff" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(applyRun).toHaveBeenCalledWith("acme", 28, 100, "Reviewed the diff"));
  });

  it("Try again asks for a note, then sends it", async () => {
    retryRun.mockResolvedValue({ ...RUN, id: 101, status: "QUEUED" });
    show();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Try again" }), { target: { value: "Keep the Privacy link" } });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(retryRun).toHaveBeenCalledWith("acme", 28, 100, "Keep the Privacy link"));
  });

  it("Cancel closes the note without retrying", () => {
    show();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
    expect(retryRun).not.toHaveBeenCalled();
  });

  it("a teammate sees the result, not the gestures", () => {
    viewer(8);
    show();

    expect(screen.getByText("12 of 12 passed")).toBeInTheDocument();
    expect(screen.getByText("Only the person who delegated this task can apply, discard or try again.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
  });

  it("renders the agent's words as Markdown, not as raw marks", () => {
    const summary = "## What changed\n- **Footer**: fixed 3 links\n- Kept the `Privacy` link\n\nSee [the issue](https://github.com/acme/website/issues/9).";
    useDeliveryStore.setState({ runs: { 28: { ...RUN, summary } } });
    show();

    expect(screen.getByText("What changed")).toBeInTheDocument();
    expect(screen.getByText("Footer").tagName).toBe("STRONG");
    expect(screen.getByText("Privacy").tagName).toBe("CODE");
    // Un lien de l'agent montre son adresse : son texte seul ne dit pas où il mène.
    expect(screen.getByRole("link", { name: "https://github.com/acme/website/issues/9" })).toHaveAttribute("href", "https://github.com/acme/website/issues/9");
    expect(document.body.textContent).not.toMatch(/##|\*\*/);
  });

  it("shows why the server refused", () => {
    useDeliveryStore.setState({ resultErrors: { 100: "GitHub can't merge pull request #212 on acme/website right now." } });
    show();

    expect(screen.getByText(/GitHub can't merge pull request #212/)).toBeInTheDocument();
  });

  it("after a file is put back, the tests aren't said to pass and Apply waits until the mission is read again", () => {
    useDeliveryStore.setState({ missionRereads: { 100: "reading" } });
    const { rerender } = render(<MissionResultCard slug="acme" issueId={28} issueKey="TF-28" issueTitle="Fix the footer links" responsible="Pierre" />);

    expect(screen.queryByText("12 of 12 passed")).not.toBeInTheDocument();
    expect(screen.getByText("Reading the mission again after your change")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();

    useDeliveryStore.setState({ missionRereads: {} });
    rerender(<MissionResultCard slug="acme" issueId={28} issueKey="TF-28" issueTitle="Fix the footer links" responsible="Pierre" />);
    expect(screen.getByText("12 of 12 passed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
  });

  it("a mission that couldn't be read again: the card says so, offers to read it again, and Apply stays off", () => {
    const rereadMission = vi.fn().mockResolvedValue(true);
    useDeliveryStore.setState({ missionRereads: { 100: "unread" }, rereadMission });
    show();

    expect(screen.getByRole("alert")).toHaveTextContent("TaskForce couldn't read this mission again after your change, so this card may be out of date.");
    expect(screen.queryByText("12 of 12 passed")).not.toBeInTheDocument();
    expect(screen.getByText("The tests may be out of date")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Read it again" }));
    expect(rereadMission).toHaveBeenCalledWith("acme", 28, 100);
  });

  it("TaskForce pushed nothing because the branch changed while the tests ran: the card says so plainly, and what to do", () => {
    useDeliveryStore.setState({
      runs: { 28: { ...RUN, resultUrl: null } },
      activity: { 100: { events: [{ seq: 9, kind: "exit", tool: "git push", text: "the branch changed while the tests ran, so TaskForce pushed nothing", at: null }], approvals: [] } },
    });
    show();

    expect(screen.getByText("TaskForce pushed nothing: the branch changed while the tests ran. If the project's test command makes commits, change "
      + "it in the project's settings, under “Tests after an agent's work”, then try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  });

  it("can't apply a result without a pull request", () => {
    useDeliveryStore.setState({ runs: { 28: { ...RUN, resultUrl: null } } });
    show();

    expect(screen.getByText("2 commits on the branch tf/tf-28, without a pull request.")).toBeInTheDocument();
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
  });

  describe("a mission that changed nothing (replay of 1.8.0, TESTTA-2)", () => {
    const NO_CHANGE: DeliveryRun = { ...RUN, resultUrl: null, commits: 0, summary: "The footer links were already fixed." };

    it("offers Mark as done instead of a greyed Apply, and says what it will change", () => {
      useDeliveryStore.setState({ runs: { 28: NO_CHANGE } });
      show();

      expect(screen.getByText("No code change was needed.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
      expect(screen.getByRole("button", { name: "Mark as done" })).toBeEnabled();
      expect(screen.getByText("What will change if you mark it done")).toBeInTheDocument();
      expect(screen.getByText("Move TF-28 to Done")).toBeInTheDocument();
      // Discard et Try again restent.
      expect(screen.getByRole("button", { name: "Discard" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    });

    it("doesn't headline a mission that delivered comments with No code change was needed (s08)", () => {
      const COMMENT = { seq: 1, kind: "tool" as const, tool: "taskforce: add_comment", text: "{}", at: null };
      useDeliveryStore.setState({
        runs: { 28: { ...NO_CHANGE, summary: "No code change was needed.\n\nDeliverable posted." } },
        activity: { 100: { events: [COMMENT, { ...COMMENT, seq: 2 }, { ...COMMENT, seq: 3 }, { ...COMMENT, seq: 4 }], approvals: [] } },
      });
      show();

      expect(screen.getByText("Delivered 4 comments on TF-28.")).toBeInTheDocument();
      expect(screen.getByText("Deliverable posted.")).toBeInTheDocument();
      expect(document.body.textContent).not.toContain("No code change was needed");
    });

    it("Mark as done goes through the store, and says it is done", async () => {
      const markRunDone = vi.fn().mockResolvedValue(true);
      useDeliveryStore.setState({ runs: { 28: NO_CHANGE }, markRunDone });
      show();

      fireEvent.change(screen.getByRole("textbox", { name: "Why, in one line" }), { target: { value: "Already fixed by #210" } });
      fireEvent.click(screen.getByRole("button", { name: "Mark as done" }));

      await waitFor(() => expect(markRunDone).toHaveBeenCalledWith("acme", 28, 100, "Already fixed by #210"));
      const { toast } = await import("sonner");
      expect(toast.success).toHaveBeenCalledWith("Marked as done");
    });

    it("an older runner that says nothing about the branch counts as no change", () => {
      useDeliveryStore.setState({ runs: { 28: { ...RUN, resultUrl: null, branch: null, commits: null } } });
      show();

      expect(screen.getByRole("button", { name: "Mark as done" })).toBeInTheDocument();
    });
  });

  it("downloads the record from How it was done", async () => {
    show();

    fireEvent.click(screen.getByText("How it was done"));
    fireEvent.click(screen.getByRole("button", { name: "Markdown" }));

    await waitFor(() => expect(downloadEvidence).toHaveBeenCalledWith("acme", 100, "md"));
    expect(screen.getByText("Rules v12 · 0 actions · 0 requests, 0 answered")).toBeInTheDocument();
  });

  it.each([
    ["a mission still running", { ...RUN, status: "RUNNING" as const }],
    ["a result already applied", { ...RUN, outcome: "APPLIED" as const }],
    ["an issue already marked done", { ...RUN, resultUrl: null, commits: 0, outcome: "MARKED_DONE" as const }],
  ])("shows nothing for %s", (_label, run) => {
    useDeliveryStore.setState({ runs: { 28: run } });
    const { container } = render(<MissionResultCard slug="acme" issueId={28} issueKey="TF-28" issueTitle="x" responsible={null} />);

    expect(container).toBeEmptyDOMElement();
  });
});
