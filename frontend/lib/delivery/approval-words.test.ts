import { describe, expect, it } from "vitest";

import { CONSTANTS_EN } from "@/lib/constants_en";
import {
  againLine, approvalOutcome, approvalWords, deadlineText, decidersOf, isOrdinary, leavesLine, namesText, unshownLine, visibilityAgainLine,
  visibilityUnknown,
} from "./approval-words";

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

  it("the project's tests say what runs, where, on which code, and what a no does", () => {
    const asked = { tool: "Run the project's tests", askedBy: "runner" as const, action: null, reason: undefined };
    const words = approvalWords({ ...asked, summary: "`npm test` in acme/web, on your computer: it runs the code of this branch, the agent's included" }, t, "run the project's tests");

    expect(words.title).toBe("TaskForce wants to run the project's tests");
    expect(words.will).toMatch(/^Run npm test on this computer, with the code of this branch, the agent's included\./);
    expect(words.why).toBe("This computer hasn't run this command for this repository yet.");
    expect(words.ifRefused).toBe("The tests don't run, and the result says so. The mission goes on.");
    expect(words.openCommand).toBe(false);
    // L'agent qui donnerait ce nom à un outil n'emprunte pas les mots de TaskForce.
    expect(approvalWords({ ...asked, askedBy: "agent", summary: "x" }, t).will).toBe(t.actions.other.will);
  });

  /** La demande telle que le runner l'écrit (`runProjectTests`). */
  const testRequest = (command: string) => `\`${command}\` in acme/web, on your computer: it runs the code of this branch, the agent's included`;
  const testWords = (summary: string) => approvalWords({ tool: "Run the project's tests", askedBy: "runner", action: null, reason: undefined, summary }, t);

  it.each([
    "npm test",
    "npx vitest run --reporter=json,html, --coverage",
    "npm test in acme/web, on your computer",
    "a".repeat(80),
  ])("the project's tests name the whole command: %s", (command) => {
    const words = testWords(testRequest(command));
    expect(words.will.startsWith(`Run ${command} on this computer, with the code of this branch, the agent's included.`)).toBe(true);
    expect(words.openCommand).toBe(false);
  });

  it.each([
    ["holds a backquote", testRequest("npm test `cat list`, then more")],
    ["repeats the form of the request", testRequest(`${testRequest("npm test")}; then more`)],
    ["ends the request early", testRequest("npm test` in acme/web, on your computer; then more")],
    ["is long", testRequest(`npm test -- ${"x".repeat(488)}`)],
    ["is one character too long", testRequest("a".repeat(81))],
    ["has several lines", testRequest("npm test\nthen more")],
    ["holds a character that doesn't show", testRequest("npm test \u202Eerom")],
    ["holds a run of spaces, which a sentence would shorten", testRequest("npm test  then more")],
    ["is empty", testRequest(" ")],
    ["comes in a request of another form", "`npm test` in acme/web"],
    ["comes in a request with something after its end", `${testRequest("npm test")}, and more`],
    ["comes in a request with something before it", `Run ${testRequest("npm test")}`],
    ["is missing", "something else"],
  ])("the project's tests name no command, and open its box, when it %s", (_, summary) => {
    const words = testWords(summary);
    expect(words.will).toMatch(/^Run the project's test command on this computer, with the code of this branch/);
    expect(words.openCommand).toBe(true);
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

  it.each(["echo $$", "npm test -- $&", "npm run $'a'", "npm test {command}", "npm test $$ $& $' {repo}"])(
    "the project's tests name the command as it is written: %s", (command) => {
      const words = approvalWords({ tool: "Run the project's tests", askedBy: "runner", action: null, reason: undefined,
        summary: `\`${command}\` in acme/web, on your computer: it runs the code of this branch, the agent's included` }, t);
      expect(words.will.startsWith(`Run ${command} on this computer, with the code of this branch`)).toBe(true);
      expect(words.openCommand).toBe(false);
    });

  it("says that no rule covers an action without one", () => {
    expect(approvalWords({ tool: "Bash", askedBy: "agent", action: "shell", reason: "  " }, t).why).toBe(t.noRule);
  });
});

describe("visibilityUnknown", () => {
  const delivery = { title: "X", body: "", head: "a".repeat(40), base: "main", repo: "acme/web" };
  it("se lit sur la pull request montrée, sinon sur la demande du runner, et seulement pour une poussée", () => {
    const push = { action: "git.push", askedBy: "runner" as const, summary: "Push the branch tf/X to acme/web (visibility unknown)" };
    expect(visibilityUnknown({ ...push, delivery: null })).toBe(true);
    expect(visibilityUnknown({ ...push, summary: "Push the branch tf/X to acme/web (private)", delivery: null })).toBe(false);
    expect(visibilityUnknown({ ...push, delivery: { ...delivery, visibility: null } })).toBe(true);
    expect(visibilityUnknown({ ...push, delivery: { ...delivery, visibility: "public" } })).toBe(false);
    // Ce que l'agent écrit ne compte pas : seule la demande du runner dit la visibilité.
    expect(visibilityUnknown({ ...push, askedBy: "agent", delivery: null })).toBe(false);
    expect(visibilityUnknown({ ...push, action: "pr.open", delivery: { ...delivery, visibility: null } })).toBe(false);
    // Une carte redemandée dit après la visibilité ce qui a changé depuis l'accord.
    expect(visibilityUnknown({ ...push, delivery: null,
      summary: "Push the branch tf/X to acme/web (visibility unknown): the repository was private when you approved, it is of unknown visibility now" })).toBe(true);
    expect(visibilityUnknown({ ...push, delivery: null,
      summary: "Push the branch tf/X to acme/web (public): the repository was private when you approved, it is public now" })).toBe(false);
  });
});

describe("the first lines of a delivery card (R161 of #614)", () => {
  const delivery = { title: "X", body: "", head: "a".repeat(40), base: "main", repo: "acme/web", visibility: "private" };
  it("says what leaves: the commits, the files when the runner says them, where, and who can read it", () => {
    const commit = { sha: "b".repeat(40), message: "X" };
    expect(leavesLine({ ...delivery, commits: [commit], files: 3 }, t)).toBe("1 commit, 3 files, into main on acme/web, private");
    expect(leavesLine({ ...delivery, commits: Array.from({ length: 1200 }, () => commit), files: 1, visibility: "public" }, t))
      .toBe("1,200 commits, 1 file, into main on acme/web, public");
    // A runner that says neither its commits nor its files.
    expect(leavesLine({ ...delivery, visibility: null }, t)).toBe("into main on acme/web, visibility unknown");
    // The branch the push sends, when the server says it: the pull request asks to merge it into the base.
    expect(leavesLine({ ...delivery, repo: "acme/website", branch: "tf/web-28", files: 5, commits: Array.from({ length: 7 }, () => commit) }, t))
      .toBe("7 commits, 5 files, from tf/web-28 into main on acme/website, private");
    // A pull request asked on its own after a push whose commits did not fit: it says how many leave, without the list.
    expect(leavesLine({ ...delivery, commits: [], branch: "tf/web-28" }, t, 140)).toBe("140 commits, from tf/web-28 into main on acme/web, private");
    expect(leavesLine({ ...delivery, commits: [commit] }, t, 140)).toBe("1 commit, into main on acme/web, private");
    expect(leavesLine({ ...delivery, commits: [] }, t, null)).toBe("into main on acme/web, private");
  });

  it("names each branch and the repository as they are, whatever their characters", () => {
    expect(leavesLine({ ...delivery, branch: "tf/$&-{base}", base: "main{repo}" }, t)).toBe("from tf/$&-{base} into main{repo} on acme/web, private");
    expect(leavesLine({ ...delivery, base: "main{repo}" }, t)).toBe("into main{repo} on acme/web, private");
  });

  it("commits that don't fit: too many past 100, too long below", () => {
    expect(unshownLine(101, t)).toBe("101 commits: too many to show here. TaskForce asks for the pull request on its own after the push.");
    expect(unshownLine(100, t)).toBe("100 commits: too long to show here. TaskForce asks for the pull request on its own after the push.");
    expect(unshownLine(1, t)).toBe("1 commit: too long to show here. TaskForce asks for the pull request on its own after the push.");
  });

  it("a pull request asked again says why in one sentence, for each reason, never by its code", () => {
    const again = (reason: string, allowedVisibility: string | null = "private", allowedAt: string | null = "2026-12-29T09:46:00") =>
      againLine({ reason, allowedAt, allowedVisibility }, t).replace(/\d\d:\d\d/, "HH:MM");
    expect(again("late")).toBe("You allowed this pull request with the push at HH:MM. It opens more than 15 minutes later, so TaskForce asks again.");
    expect(again("changed")).toBe("You allowed a pull request with the push at HH:MM. This one is not the one you read: its text or its commits changed, so TaskForce asks again.");
    expect(again("visibility")).toBe("You allowed this pull request with the push at HH:MM, when the repository was private. Its visibility changed since, so TaskForce asks again.");
    expect(again("visibility", "public")).toContain("when the repository was public.");
    expect(again("rules")).toBe("You allowed this pull request with the push at HH:MM. The rules changed since: they now ask more than your approval for it, so TaskForce asks again.");
    expect(again("used")).toBe("You allowed a pull request with the push at HH:MM, and you already used that approval for another pull request, so TaskForce asks for this one.");
    expect(again("other")).toBe("You allowed this pull request with the push at HH:MM. It no longer matches what you allowed, so TaskForce asks again.");
    expect(again("constructor")).toBe(again("other"));
    expect(againLine({ reason: "late", allowedAt: null, allowedVisibility: null }, t)).toContain("with the push at ?.");
  });

  it("a push or a pull request the runner asks again because the visibility changed says so, in words", () => {
    const asked = (action: string, summary: string, askedBy: "runner" | "agent" = "runner") => visibilityAgainLine({ action, askedBy, summary }, t);
    expect(asked("git.push", "Push the branch tf/X to acme/web (public): the repository was private when you approved, it is public now"))
      .toBe("You allowed this push when the repository was private. It is public now, so TaskForce asks again.");
    expect(asked("git.push", "Push the branch tf/X to acme/web (visibility unknown) and open a pull request: the repository was public when you approved, it is of unknown visibility now"))
      .toBe("You allowed this push when the repository was public. TaskForce cannot read its visibility now, so it asks again.");
    expect(asked("pr.open", "Open a pull request from tf/X on acme/web (public): the repository was private when you approved, it is public now"))
      .toBe("You allowed this pull request with the push when the repository was private. It is public now, so TaskForce asks again.");
    expect(asked("pr.open", "Open a pull request from tf/X on acme/web (visibility unknown): the repository was of unknown visibility when you approved, it is of unknown visibility now"))
      .toBe("You allowed this pull request with the push when the repository was of a visibility TaskForce could not read. TaskForce cannot read its visibility now, so it asks again.");
    // A push a rule let go without asking, asked again: no one approved it, and the line does not say so.
    expect(asked("git.push", "Push the branch tf/X to acme/web (public): the repository was private when the rules allowed it, it is public now"))
      .toBe("The rules let this push go when the repository was private. It is public now, so TaskForce asks you.");
    expect(asked("git.push", "Push the branch tf/X to acme/web (visibility unknown): the repository was private when the rules allowed it, it is of unknown visibility now"))
      .toBe("The rules let this push go when the repository was private. TaskForce cannot read its visibility now, so it asks you.");
    expect(asked("pr.open", "Open a pull request from tf/X on acme/web (public): the repository was private when the rules allowed it, it is public now")).toBeNull();
    // A first request, what an agent writes, or another action: nothing.
    expect(asked("git.push", "Push the branch tf/X to acme/web (private)")).toBeNull();
    expect(asked("git.push", "x: the repository was private when you approved, it is public now", "agent")).toBeNull();
    expect(asked("shell", "x: the repository was private when you approved, it is public now")).toBeNull();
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
    [{ status: "DENIED" as const, scope: "ONCE" as const, decidedBy: "Ada $& {who}" }, "Refused by Ada $& {who}"],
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
