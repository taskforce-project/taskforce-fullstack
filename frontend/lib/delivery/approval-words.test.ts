import { describe, expect, it } from "vitest";

import { CONSTANTS_EN } from "@/lib/constants_en";
import { approvalOutcome, approvalWords, deadlineText, decidersOf, isOrdinary, namesText, visibilityUnknown } from "./approval-words";

const t = CONSTANTS_EN.missions;

describe("approvalWords", () => {
  it("a command says where it starts, never that it stays in the mission's copy (R159 on #567, B1)", () => {
    const words = approvalWords({ tool: "Bash", askedBy: "agent", action: "shell", reason: null }, t);
    expect(words.will).not.toBe("Run this command on this computer, in the mission's copy of the project.");
    expect(words.will).toBe("Run this command on this computer. It starts in the mission's copy of the project, and can act beyond it.");
  });

  it("a file outside the mission's copy is never said to be in it (R159 on #567, M5)", () => {
    const write = (summary: string) => approvalWords({ tool: "Write", askedBy: "agent", action: "file.write", reason: null, summary }, t).will;
    expect(write("src/app.ts")).toBe("Write this file in the mission's copy of the project.");
    for (const outside of ["/home/pierre/.claude/settings.json", "C:\\Users\\pierre\\.claude\\settings.json", "\\\\server\\share\\x.txt"]) {
      expect(write(outside)).toBe("Write this file outside the mission's copy of the project, at the path shown.");
    }
    expect(approvalWords({ tool: "Bash", askedBy: "agent", action: "file.delete", reason: null, summary: "D:/clients/x.txt" }, t).will)
      .toBe("Delete this file outside the mission's copy of the project, at the path shown.");
  });

  it("names an action the rules don't know in words, when it has them", () => {
    expect(approvalWords({ tool: "taskforce: delete_issue", askedBy: "agent", action: null, reason: null }, t, "delete an issue").title)
      .toBe("Claude Code wants to delete an issue");
    expect(approvalWords({ tool: "WebFetch", askedBy: "agent", action: "web.fetch", reason: null }, t, "open nodejs.org").title)
      .toBe("Claude Code wants to open a web page");
  });

  it("says what the agent wants, from the action the rules judged, with the rule's reason", () => {
    const words = approvalWords({
      tool: "WebSearch", askedBy: "agent", action: "web.search",
      reason: "A web search sends its query out of the machine, where it cannot be taken back.",
    }, t);

    expect(words).toEqual({
      title: "Claude Code wants to search the web",
      will: t.actions["web.search"].will,
      why: "A web search sends its query out of the machine, where it cannot be taken back.",
      ifRefused: "It continues without this search.",
    });
  });

  it("says that TaskForce itself asks, before an exit", () => {
    expect(approvalWords({ tool: "git push", askedBy: "runner", action: "git.push", reason: null }, t).title)
      .toBe("TaskForce wants to send the branch to the repository");
  });

  it("names a push with the words of the mission's sequence: the chat and the workflow say it the same way (R161, M3)", () => {
    expect(t.actions["git.push"].want).toBe(CONSTANTS_EN.missionSequence.gestures.pushed.want);
  });

  it.each([
    ["an older runner, with no action", null],
    ["an action it has no words for", "payment"],
    ["the fallback's own key", "other"],
  ])("keeps the tool for %s", (_label, action) => {
    const words = approvalWords({ tool: "WebFetch", askedBy: "agent", action, reason: undefined }, t);

    expect(words.title).toBe("Claude Code wants to use WebFetch");
    expect(words.ifRefused).toBe(t.actions.other.ifRefused);
  });

  it.each([
    ["issue.update", "Claude Code wants to change this issue"],
    ["issue.create", "Claude Code wants to create an issue"],
    ["comment.create", "Claude Code wants to comment on this issue"],
  ])("says the agent's %s in TaskForce in its own words, past the cap of changes", (action, title) => {
    const words = approvalWords({
      tool: "mcp__taskforce__update_issue", askedBy: "agent", action,
      reason: "Claude Code has already made 30 changes to TaskForce in this mission. Past 30, it asks before each one.",
    }, t);

    expect(words.title).toBe(title);
    expect(words.will).not.toBe(t.actions.other.will);
  });

  it("says that no rule covers an action without one", () => {
    expect(approvalWords({ tool: "Bash", askedBy: "agent", action: "shell", reason: "  " }, t).why).toBe(t.noRule);
  });
});

describe("visibilityUnknown", () => {
  const delivery = { title: "X", body: "", head: "a".repeat(40), base: "main", repo: "acme/web" };
  it("se lit sur la pull request montrée, sinon sur la demande du runner, et seulement pour une poussée (a256b2e sur #609)", () => {
    const push = { action: "git.push", askedBy: "runner" as const, summary: "Push the branch tf/X to acme/web (visibility unknown)" };
    expect(visibilityUnknown({ ...push, delivery: null })).toBe(true);
    expect(visibilityUnknown({ ...push, summary: "Push the branch tf/X to acme/web (private)", delivery: null })).toBe(false);
    expect(visibilityUnknown({ ...push, delivery: { ...delivery, visibility: null } })).toBe(true);
    expect(visibilityUnknown({ ...push, delivery: { ...delivery, visibility: "public" } })).toBe(false);
    // Ce que l'agent écrit ne compte pas : seule la demande du runner dit la visibilité.
    expect(visibilityUnknown({ ...push, askedBy: "agent", delivery: null })).toBe(false);
    expect(visibilityUnknown({ ...push, action: "pr.open", delivery: { ...delivery, visibility: null } })).toBe(false);
  });
});

describe("deadlineText", () => {
  it.each([
    [9, "No answer in 9 min means no. You will see that it was refused."],
    [1, t.noAnswerSoon],
    [0, t.noAnswerSoon],
  ])("%s minutes left", (minutes, text) => {
    expect(deadlineText(minutes, t)).toBe(text);
  });
});

describe("approvalOutcome", () => {
  it.each([
    [{ status: "ALLOWED" as const, scope: "MISSION" as const, decidedBy: "Ada" }, "Allowed for this mission by Ada"],
    [{ status: "ALLOWED" as const, scope: "ONCE" as const, decidedBy: "Ada" }, "Allowed by Ada"],
    [{ status: "DENIED" as const, scope: "ONCE" as const, decidedBy: null }, "Refused by someone TaskForce no longer knows"],
    [{ status: "ALLOWED" as const, scope: "ONCE" as const, decidedBy: "Marcus Webb", signatures: 2, signedBy: ["Sarah Chen", "Marcus Webb"] },
      "Allowed by Sarah Chen and Marcus Webb"],
    [{ status: "EXPIRED" as const, scope: null, decidedBy: null }, "No answer in time: refused"],
    [{ status: "PENDING" as const, scope: null, decidedBy: null }, null],
  ])("tells what became of the request: %o", (approval, line) => {
    expect(approvalOutcome(approval, t)).toBe(line);
  });
});

describe("who decided a request (R98)", () => {
  const words = { you: "you", someone: t.someone };
  // A rule of the workspace names Sarah Chen, and she answered; Ada delegated and reads.
  const bySarah = {
    status: "ALLOWED" as const, decidedBy: "Sarah Chen", waitingFor: [["Sarah Chen"]], signatures: 1, separate: false, signedBy: ["Sarah Chen"],
  };

  it.each([
    ["no rule names anyone", {}, true],
    ["a rule names Sarah Chen", { waitingFor: [["Sarah Chen"]] }, false],
    ["a rule asks two signatures", { signatures: 2 }, false],
    ["a rule keeps the person who delegated out", { separate: true }, false],
  ])("a request is ordinary when %s", (_label, obligations, ordinary) => {
    expect(isOrdinary(obligations)).toBe(ordinary);
  });

  it("names the person a rule names, never the reader who delegated in her place", () => {
    expect(decidersOf(bySarah, words, true)).toEqual(["Sarah Chen"]);
    expect(decidersOf({ ...bySarah, status: "DENIED", signedBy: [] }, words, true)).toEqual(["Sarah Chen"]);
  });

  it("says you only for an ordinary request read by the person who delegated, the only one who answers it", () => {
    const ordinary = { status: "ALLOWED" as const, decidedBy: "Ada" };
    expect(decidersOf(ordinary, words, true)).toEqual(["you"]);
    expect(decidersOf(ordinary, words, false)).toEqual(["Ada"]);
    expect(decidersOf(ordinary, { someone: t.someone }, true)).toEqual(["Ada"]);
  });

  it("names every person who signed, once, and someone TaskForce no longer knows by those words", () => {
    expect(decidersOf({ ...bySarah, signatures: 3, signedBy: ["Sarah Chen", "Marcus Webb", "Sarah Chen"] }, words)).toEqual(["Sarah Chen", "Marcus Webb"]);
    expect(decidersOf({ ...bySarah, signedBy: [null as unknown as string, " "] }, words)).toEqual([t.someone]);
    expect(decidersOf({ status: "DENIED" as const, decidedBy: null }, words, true)).toEqual(["you"]);
    expect(decidersOf({ status: "DENIED" as const, decidedBy: null }, words, false)).toEqual([t.someone]);
  });

  it("names nobody while the request waits or after it expired", () => {
    expect(decidersOf({ status: "PENDING" as const, decidedBy: null }, words, true)).toEqual([]);
    expect(decidersOf({ status: "EXPIRED" as const, decidedBy: null }, words, true)).toEqual([]);
  });

  it.each([
    [[], ""],
    [["Sarah Chen"], "Sarah Chen"],
    [["you", "Sarah Chen"], "you and Sarah Chen"],
    [["you", "Sarah Chen", "Marcus Webb"], "you, Sarah Chen and Marcus Webb"],
  ])("puts names in a row: %o", (names, text) => {
    expect(namesText(names, t.and)).toBe(text);
  });
});
