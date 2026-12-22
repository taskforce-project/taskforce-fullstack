import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Approval } from "../src/api.js";
import { ApprovalServer, keptWhole, TOO_LONG_TO_ASK, TOO_LONG_TO_SHOW, tooLongAnswer, type ApprovalApi } from "../src/approvals.js";
import type { RulesBundle } from "../src/harness/engine/rules-engine.js";
import { approvalText, describeToolInput, MAX_APPROVAL_TEXT } from "../src/stream.js";

const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
const DEFAULT_RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;

/** Une commande longue, sur plusieurs lignes : ce qui la finit arrive bien après les 400 premiers caractères. */
const LONG = `${"echo step; ".repeat(60)}\nnpm publish --tag next\r\nnpm dist-tag ls`;

type PreToolUseOutput = { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } };
type PermissionOutput = { hookSpecificOutput?: { decision: { behavior: string; message?: string } } };

/** Faux TaskForce : chaque demande est gardée telle qu'elle arrive, entière comme le dit la réponse, puis autorisée. */
function recordingApi(): ApprovalApi & { asked: Array<{ tool: string; summary: string }> } {
  const asked: Array<{ tool: string; summary: string }> = [];
  const allowed = (approvalId: number): Approval => ({ approvalId, status: "ALLOWED", expiresAt: "" });
  return {
    asked,
    requestApproval: async (_runId, tool, summary) => {
      asked.push({ tool, summary });
      return { ...allowed(asked.length), summaryLength: summary.length };
    },
    approvalStatus: async (_runId, approvalId) => allowed(approvalId),
  };
}

async function hook(url: string, token: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return (await res.json()) as Record<string, unknown>;
}

describe("le texte d'une demande d'accord : l'action en entier", () => {
  it("une commande garde chacun de ses caractères et ses sauts de ligne, le CR d'un CRLF compris (R159 de #567, L1)", () => {
    const text = approvalText("Bash", { command: LONG, description: "Publish" }, WORK);
    assert.equal(text, LONG);
    assert.ok(text.length > 400);
    assert.equal(approvalText("PowerShell", { command: "Get-ChildItem\nRemove-Item .\\build -Recurse" }, WORK),
      "Get-ChildItem\nRemove-Item .\\build -Recurse");
  });

  it("une adresse, une requête et les arguments d'un autre outil, sans coupe", () => {
    const url = `https://example.com/docs?${"q=1&".repeat(120)}end=1`;
    assert.equal(approvalText("WebFetch", { url, prompt: "Summarize" }, WORK), url);
    assert.equal(approvalText("WebSearch", { query: "x".repeat(500) }, WORK), "x".repeat(500));
    const args = { owner: "acme", body: "y".repeat(700) };
    assert.equal(approvalText("mcp__github__create_issue", args, WORK), JSON.stringify(args));
    assert.equal(approvalText("mcp__github__list_issues", {}, WORK), "");
  });

  it("un fichier hors de la copie se montre par son chemin entier, là où mène le lien de la copie (R159 de #567, M5)", () => {
    const work = mkdtempSync(join(tmpdir(), "tf-copy-"));
    const outside = mkdtempSync(join(tmpdir(), "tf-outside-"));
    try {
      mkdirSync(join(outside, "skills"));
      // Une jonction dans la copie, vers un dossier hors d'elle : le chemin écrit a l'air dans la copie, pas le fichier.
      symlinkSync(outside, join(work, "cfglink"), "junction");
      // Un chemin hors de la copie ne se lit pas : il se montre tel qu'il est écrit, ou tel que le lien de la copie le dit.
      const shown = join(outside, "skills", "hooks.json");
      assert.equal(approvalText("Write", { file_path: join(work, "cfglink", "skills", "hooks.json"), content: "x" }, work), shown);
      assert.equal(approvalText("Edit", { file_path: join(outside, "skills", "hooks.json") }, work), shown);
      // Dans la copie, le chemin relatif, même pour un fichier qui n'existe pas encore.
      assert.equal(approvalText("Write", { file_path: join(work, "src", "new.ts"), content: "x" }, work), "src/new.ts");
    } finally {
      rmSync(work, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("un fichier se montre par son chemin, comme dans la chronologie", () => {
    const file = process.platform === "win32" ? "C:\\work\\run-42\\src\\app.ts" : "/work/run-42/src/app.ts";
    assert.equal(approvalText("Write", { file_path: file, content: "x" }, WORK), "src/app.ts");
  });

  it("la chronologie reste courte : la commande y est aplatie et bornée", () => {
    const line = describeToolInput("Bash", { command: LONG }, WORK);
    assert.ok(line.length <= 400);
    assert.ok(!line.includes("\n"));
  });
});

describe("la porte demande l'action en entier, ou ne la demande pas", () => {
  it("TaskForce reçoit la commande entière, sauts de ligne compris", async () => {
    const api = recordingApi();
    const server = new ApprovalServer(api, 42, WORK, { waitMs: 100, pollMs: 5 });
    const url = await server.start();
    try {
      const json = await hook(url, server.token, { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: LONG } });
      assert.equal((json as PermissionOutput).hookSpecificOutput?.decision.behavior, "allow");
      assert.deepEqual(api.asked, [{ tool: "Bash", summary: LONG }]);
    } finally {
      await server.stop();
    }
  });

  it(`jusqu'à ${MAX_APPROVAL_TEXT} caractères la demande part ; au-delà, refus sans demande, l'agent sait pourquoi`, async () => {
    const api = recordingApi();
    const server = new ApprovalServer(api, 42, WORK, { waitMs: 100, pollMs: 5 });
    const url = await server.start();
    const ask = (command: string) => hook(url, server.token, { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command } });
    try {
      // Deux commandes, chacune sous la borne d'un fait : seule l'action entière dépasse ce qu'une demande montre.
      const half = (MAX_APPROVAL_TEXT - 4) / 2;
      const fits = `${"a".repeat(half)} && ${"b".repeat(half)}`;
      assert.equal(fits.length, MAX_APPROVAL_TEXT);
      assert.equal(((await ask(fits)) as PermissionOutput).hookSpecificOutput?.decision.behavior, "allow");
      assert.equal(api.asked.length, 1);

      const denied = ((await ask(`${fits}b`)) as PermissionOutput).hookSpecificOutput?.decision;
      assert.equal(denied?.behavior, "deny");
      // En unités UTF-16, comme les deux bornes comptent ; « actions », car ce n'est pas toujours une commande (L3, L7).
      assert.match(denied?.message ?? "",
        /too long for TaskForce to have it approved.*all of it longer than 4000, counted in UTF-16 units.*Split it into shorter actions/);
      assert.equal(api.asked.length, 1);
    } finally {
      await server.stop();
    }
  });

  it("par le hook PreToolUse, la trace garde la demande des règles puis le refus, sous le nom de ce qui dépasse", async () => {
    const api = recordingApi();
    const decisions: string[] = [];
    const server = new ApprovalServer(api, 42, WORK, {
      waitMs: 100, pollMs: 5, rules: DEFAULT_RULES,
      onDecision: (_tool, d) => decisions.push(`${d.effect}${d.rule ? ` ${d.rule.id}` : ""}`),
    });
    await server.start();
    const preToolUse = (command: string) =>
      hook(server.preToolUseUrl, server.token, { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
    try {
      // L'action entière dépasse, aucun de ses faits : le refus porte le nom de la demande trop longue à montrer.
      const whole = `npm publish --tag next && echo ${"x".repeat(2500)} && echo ${"y".repeat(2500)}`;
      const json = await preToolUse(whole);
      assert.deepEqual(json, tooLongAnswer());
      assert.equal((json as PreToolUseOutput).hookSpecificOutput?.permissionDecision, "deny");
      assert.deepEqual(decisions.slice(-1), [`deny ${TOO_LONG_TO_SHOW}`]);

      // Un fait plus long que ce que le dossier garde : le refus garde son nom de #551 (C1).
      decisions.length = 0;
      assert.deepEqual(await preToolUse(`npm publish --tag next # ${"x".repeat(MAX_APPROVAL_TEXT)}`), tooLongAnswer());
      assert.deepEqual(decisions.slice(-1), [`deny ${TOO_LONG_TO_ASK}`]);
      assert.deepEqual(api.asked, []);
    } finally {
      await server.stop();
    }
  });
});

describe("le serveur dit ce qu'il a gardé de la demande (R159 de #567, M3)", () => {
  /** Faux TaskForce qui garde ce qu'on lui dit, et autorise sinon. */
  function keeping(kept: (summary: string) => number | undefined): ApprovalApi & { asked: number } {
    const api = {
      asked: 0,
      requestApproval: async (_runId: number, _tool: string, summary: string): Promise<Approval> => {
        api.asked++;
        return { approvalId: api.asked, status: "PENDING", expiresAt: "", summaryLength: kept(summary) };
      },
      approvalStatus: async (_runId: number, approvalId: number): Promise<Approval> => ({ approvalId, status: "ALLOWED", expiresAt: "" }),
    };
    return api;
  }

  it("keptWhole : tout ce qui est parti, ou, pour un serveur qui ne le dit pas, pas plus de 2 000", () => {
    assert.equal(keptWhole({ summaryLength: 10 }, "x".repeat(10)), true);
    assert.equal(keptWhole({ summaryLength: 9 }, "x".repeat(10)), false);
    assert.equal(keptWhole({}, "x".repeat(2_000)), true);
    assert.equal(keptWhole({}, "x".repeat(2_001)), false);
  });

  it("une demande gardée en partie : l'action est refusée sans attendre, l'agent sait pourquoi, le dossier le dit", async () => {
    const api = keeping((summary) => summary.length - 1);
    const decisions: string[] = [];
    const server = new ApprovalServer(api, 42, WORK, {
      waitMs: 100, pollMs: 5, onDecision: (_tool, d) => decisions.push(`${d.effect}${d.rule ? ` ${d.rule.id}` : ""}`),
    });
    const url = await server.start();
    try {
      const json = await hook(url, server.token, { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "npm test" } });
      const decision = (json as PermissionOutput).hookSpecificOutput?.decision;
      assert.equal(decision?.behavior, "deny");
      assert.match(decision?.message ?? "", /too long for TaskForce to have it approved/);
      assert.deepEqual(decisions.slice(-1), [`deny ${TOO_LONG_TO_SHOW}`]);
      assert.equal(api.asked, 1);
    } finally {
      await server.stop();
    }
  });

  it("un serveur plus ancien, qui ne dit rien : la demande vaut jusqu'à 2 000 caractères, pas au-delà", async () => {
    const api = keeping(() => undefined);
    const server = new ApprovalServer(api, 42, WORK, { waitMs: 100, pollMs: 5 });
    const url = await server.start();
    const ask = async (command: string) => ((await hook(url, server.token,
      { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command } })) as PermissionOutput).hookSpecificOutput?.decision.behavior;
    try {
      assert.equal(await ask(`echo ${"a".repeat(1_995)}`), "allow");
      assert.equal(await ask(`echo ${"a".repeat(1_996)}`), "deny");
    } finally {
      await server.stop();
    }
  });
});
