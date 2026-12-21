import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { ApprovalServer, type ApprovalApi } from "../src/approvals.js";
import { decideAll, type Effect, type Facts, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";
import { approvalText, describeToolInput } from "../src/stream.js";

/**
 * Une recherche, un fichier ou une commande se jugent, et se montrent, par le dossier que l'outil lit : le chemin comme
 * Claude Code le lit, depuis le dossier où il est, que chaque hook donne. Un dossier personnel jetable, et des règles par
 * défaut.
 */

const RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WINDOWS = process.platform === "win32";
const slash = (path: string): string => path.split("\\").join("/");

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tf-folder-")));
const work = join(root, "copy");
const docs = join(work, "docs");
const home = join(root, "home");
const notes = join(home, "notes");
const other = join(root, "other");
const { HOME, USERPROFILE } = process.env;

before(() => {
  for (const dir of [docs, join(work, "src"), join(work, "$types"), notes, other]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(notes, "a.txt"), "note\n");
  writeFileSync(join(work, "README.md"), "# copy\n");
  symlinkSync(other, join(docs, "linked"), "junction");
  // Le dossier personnel que le runner et Claude Code voient.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});
after(() => {
  for (const [name, value] of Object.entries({ HOME, USERPROFILE })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

function effect(tool: string, input: Record<string, unknown>, cwd = work): { effect: Effect; path: string | undefined } {
  const facts: Facts[] = toolFacts(tool, input, work, cwd);
  return { effect: decideAll(RULES, facts).effect, path: facts[0]?.path };
}

describe("une recherche se juge par le dossier qu'elle lit", () => {
  // écrit, jugé, chemin jugé
  const cases = (): Array<[string, Effect, string | undefined]> => [
    ["src", "allow", "src"],
    [" src ", "allow", "src"],
    ["$types", "allow", "$types"],
    [slash(join(work, "src")), "allow", "src"],
    ["~/notes", "ask", slash(notes)],
    [" ~/notes", "ask", slash(notes)],
    ["~/notes\t", "ask", slash(notes)],
    ["~", "ask", slash(home)],
    [` ${other}`, "ask", slash(other)],
    [`${other} `, "ask", slash(other)],
    [".. ", "ask", slash(root)],
    ["~drafts", "ask", "~drafts"],
    [".GIT", "ask", ".GIT"],
  ];
  for (const [i, [given]] of cases().entries()) {
    for (const tool of ["Grep", "Glob"]) {
      it(`${tool}, ${JSON.stringify(given.replaceAll(root, "…").replaceAll(slash(root), "…"))} : ${cases()[i]?.[1]}`, () => {
        const [, expected, path] = cases()[i]!;
        assert.deepEqual(effect(tool, { pattern: "*", path: given }), { effect: expected, path });
      });
    }
  }

  it("sans chemin, c'est le dossier où Claude Code est", () => {
    assert.deepEqual(effect("Grep", { pattern: "x" }), { effect: "allow", path: undefined });
    assert.deepEqual(effect("Grep", { pattern: "x" }, docs), { effect: "allow", path: "docs" });
    assert.deepEqual(effect("Glob", { pattern: "*" }, other), { effect: "ask", path: slash(other) });
  });

  it("un chemin relatif part du dossier où Claude Code est", () => {
    assert.deepEqual(effect("Grep", { pattern: "x", path: ".." }, docs), { effect: "allow", path: "." });
    assert.deepEqual(effect("Grep", { pattern: "x", path: "linked" }, docs), { effect: "ask", path: slash(other) });
    assert.deepEqual(effect("Glob", { pattern: "*", path: "linked" }, docs), { effect: "ask", path: slash(other) });
  });

  it("chaque chemin de l'entrée se juge", () => {
    assert.equal(effect("Grep", { pattern: "x", path: "~/notes", file_path: "src" }).effect, "ask");
    assert.equal(effect("Grep", { pattern: "x", path: "src", file_path: "~/notes" }).effect, "ask");
    assert.equal(effect("Read", { file_path: join(work, "README.md"), path: other }).effect, "ask");
  });

  it("une capture d'écran de Mac se juge aussi sous l'autre nom que Read essaie : devant AM ou PM, l'espace fine ou l'ordinaire", () => {
    for (const name of ["a\u202fPM.png", "b AM.png", "c\u202fPM.txt", "\u202fPM.png"]) symlinkSync(other, join(docs, name), "junction");
    const answer = (tool: string, name: string): Effect => effect(tool, { file_path: join(docs, name), content: "x" }).effect;
    assert.deepEqual(["a PM.png", "b\u202fAM.png", "c PM.txt", " PM.png"].map((name) => answer("Read", name)), ["ask", "ask", "allow", "allow"]);
    assert.equal(answer("Write", "a PM.png"), answer("Write", "c PM.txt"));
  });

  it("un outil de fichier sans chemin se demande", () => {
    for (const input of [{}, { file_path: 7 }, { file: "README.md" }]) assert.equal(effect("Write", input).effect, "ask", JSON.stringify(input));
  });

  it("sous Windows : un lecteur écrit à la façon de Git Bash, et un nom que Windows lit autrement", { skip: !WINDOWS }, () => {
    const posix = (path: string): string => slash(path).replace(/^([a-z]):/i, (_, drive: string) => `/${drive.toLowerCase()}`);
    assert.deepEqual(effect("Grep", { pattern: "x", path: posix(join(work, "src")) }), { effect: "allow", path: "src" });
    assert.deepEqual(effect("Grep", { pattern: "x", path: posix(notes) }), { effect: "ask", path: slash(notes) });
    for (const path of ["src.", "src /", "src:notes"]) {
      assert.equal(effect("Grep", { pattern: "x", path }).effect, "ask", path);
    }
  });
});

describe("un fichier et une commande se jugent de même", () => {
  it("le dossier .git de la copie, quelle que soit la casse, n'est pas le travail de l'agent", () => {
    for (const [tool, input] of [
      ["Read", { file_path: join(work, ".GIT", "note") }],
      ["Write", { file_path: join(work, ".Git", "note"), content: "x" }],
      ["Glob", { pattern: "*", path: ".Git" }],
    ] as Array<[string, Record<string, unknown>]>) {
      assert.equal(effect(tool, input).effect, "ask", `${tool} ${JSON.stringify(input)}`);
    }
  });

  it("les chemins d'une commande partent du dossier où Claude Code est", () => {
    assert.equal(effect("Bash", { command: "cat linked/a.txt" }, docs).effect, "ask");
    assert.equal(effect("Bash", { command: "ls && cat linked/a.txt" }, docs).effect, "ask");
    assert.equal(effect("Bash", { command: "cat ../README.md" }, docs).effect, "allow");
    assert.equal(effect("Bash", { command: "cat ../../other/a.txt" }, docs).effect, "ask");
    assert.equal(effect("Bash", { command: "ls" }, other).effect, "ask");
    assert.equal(effect("Bash", { command: "cat README.md" }).effect, "allow");
  });
});

describe("la demande et la chronologie montrent le dossier lu", () => {
  it("à la personne, le chemin réel entier ; à la chronologie, son nom", () => {
    assert.equal(approvalText("Grep", { pattern: "x", path: " ~/notes" }, work), `x in ${notes}`);
    assert.equal(approvalText("Glob", { pattern: "*", path: "~" }, work), `* in ${home}`);
    assert.equal(describeToolInput("Grep", { pattern: "x", path: "~/notes" }, work), "x in notes");
    assert.equal(approvalText("Read", { file_path: " ~/notes/a.txt" }, work), join(notes, "a.txt"));
  });

  it("depuis le dossier où Claude Code est", () => {
    assert.equal(approvalText("Grep", { pattern: "x" }, work, docs), "x in docs");
    assert.equal(approvalText("Grep", { pattern: "x", path: "linked" }, work, docs), `x in ${other}`);
    assert.equal(describeToolInput("Glob", { pattern: "*", path: "linked" }, work, docs), "* in other");
    assert.equal(describeToolInput("Grep", { pattern: "x", path: ".." }, work, docs), "x");
  });

  it("un motif absolu dit lui-même où il cherche", () => {
    const pattern = `${slash(other)}/*`;
    assert.equal(approvalText("Glob", { pattern, path: "docs" }, work), pattern);
    assert.equal(effect("Glob", { pattern, path: "docs" }).effect, "ask");
  });
});

describe("la porte, avec le dossier que le hook donne", () => {
  async function play(calls: Array<Record<string, unknown>>): Promise<{ answers: string[]; asked: string[] }> {
    const asked: string[] = [];
    const api: ApprovalApi = {
      requestApproval: async (_run, tool, summary) => {
        asked.push(`${tool}: ${summary}`);
        return { approvalId: asked.length, status: "DENIED", expiresAt: "", summaryLength: summary.length };
      },
      approvalStatus: async (_run, id) => ({ approvalId: id, status: "DENIED", expiresAt: "" }),
    };
    const server = new ApprovalServer(api, 7, work, { waitMs: 200, pollMs: 5, rules: RULES });
    await server.start();
    try {
      const answers: string[] = [];
      for (const call of calls) {
        const res = await fetch(server.preToolUseUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
          body: JSON.stringify({ hook_event_name: "PreToolUse", tool_use_id: `t${answers.length}`, ...call }),
        });
        const body = (await res.json()) as { hookSpecificOutput?: { permissionDecision?: string } };
        answers.push(body.hookSpecificOutput?.permissionDecision ?? "none");
      }
      return { answers, asked };
    } finally {
      await server.stop();
    }
  }

  it("une recherche hors de la copie attend la personne, et la demande dit où elle regarde", async () => {
    const { answers, asked } = await play([
      { tool_name: "Grep", tool_input: { pattern: "note", path: "~/notes" }, cwd: work },
      { tool_name: "Glob", tool_input: { pattern: "*", path: ` ${notes}` }, cwd: work },
      { tool_name: "Grep", tool_input: { pattern: "note", path: "src" }, cwd: work },
    ]);
    assert.deepEqual(answers, ["deny", "deny", "allow"]);
    assert.deepEqual(asked, [`Grep: note in ${notes}`, `Glob: * in ${notes}`]);
  });

  it("après un cd, un chemin relatif se juge depuis le nouveau dossier", async () => {
    const { answers, asked } = await play([
      { tool_name: "Bash", tool_input: { command: "cd docs" }, cwd: work },
      { tool_name: "Grep", tool_input: { pattern: "note", path: "linked" }, cwd: docs },
      { tool_name: "Bash", tool_input: { command: "cat linked/a.txt" }, cwd: docs },
      { tool_name: "Grep", tool_input: { pattern: "copy", path: ".." }, cwd: docs },
      // Un hook sans dossier : la copie.
      { tool_name: "Grep", tool_input: { pattern: "copy" } },
    ]);
    assert.deepEqual(answers, ["allow", "deny", "deny", "allow", "allow"]);
    assert.deepEqual(asked, [`Grep: note in ${other}`, "Bash: cat linked/a.txt"]);
  });
});
