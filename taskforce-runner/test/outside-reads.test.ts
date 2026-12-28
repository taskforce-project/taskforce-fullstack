import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { Approval } from "../src/api.js";
import { ApprovalServer, type ApprovalApi } from "../src/approvals.js";
import type { RulesBundle } from "../src/harness/engine/rules-engine.js";
import { Exposure, outsideOf } from "../src/harness/exposure.js";

/**
 * Ce que rend le serveur MCP de TaskForce, lu par le runner (V142, ADR-032) : chaque réponse dit au premier niveau de son
 * JSON ce qu'elle rend du dehors (`outside`). Un texte entier met la mission en `untrusted`, des titres ou des noms seuls
 * dans l'état léger (`titles`), et une réponse que le runner n'a pas lue, ou qui ne se lit pas, compte comme un texte entier.
 */

const DEFAULT_RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
const reply = (value: object): string => JSON.stringify(value);

describe("outsideOf : ce qu'une réponse du serveur MCP dit avoir rendu du dehors", () => {
  it("le niveau que la réponse porte, et rien quand elle ne porte pas `outside`", () => {
    assert.equal(outsideOf(reply({ key: "WEB-1", outside: { level: "text", reads: [] } })), "text");
    assert.equal(outsideOf(reply({ issues: [], outside: { level: "titles", reads: [] } })), "titles");
    assert.equal(outsideOf(reply({ key: "WEB-1", title: "Fix the footer" })), null);
    // Un refus des règles rend une phrase, en JSON : rien du dehors.
    assert.equal(outsideOf(JSON.stringify("Not run: the rules of this workspace refuse it.")), null);
  });

  it("les blocs de texte d'un contenu se lisent comme la chaîne", () => {
    const text = reply({ outside: { level: "titles", reads: [] } });
    assert.equal(outsideOf([{ type: "text", text }]), "titles");
    assert.equal(outsideOf({ content: [{ type: "text", text: text.slice(0, 10) }, { type: "text", text: text.slice(10) }] }), "titles");
  });

  it("dans le doute, un texte entier : une réponse qui n'est pas du JSON, un `outside` qui ne se lit pas, rien à lire", () => {
    assert.equal(outsideOf("Error: result exceeds maximum allowed tokens. Output has been saved to /tmp/x.txt"), "text");
    assert.equal(outsideOf(reply({ outside: "titles" })), "text");
    assert.equal(outsideOf(reply({ outside: { level: "people" } })), "text");
    assert.equal(outsideOf(reply({ outside: null })), "text");
    assert.equal(outsideOf(undefined), "text");
    assert.equal(outsideOf([{ type: "image", data: "x" }]), "text");
    assert.equal(outsideOf([]), "text");
  });
});

describe("Exposure : l'état léger, et une réponse pas encore lue", () => {
  it("des titres seuls donnent `titles`, sans `untrusted` ; un texte entier, `untrusted`, et ça ne s'efface pas", () => {
    const exposure = Exposure.forMission("acme/app", "private");
    assert.equal(exposure.answered("t1", reply({ outside: { level: "titles", reads: [] } })), "titles");
    assert.deepEqual(exposure.facts(), { actor: "agent", sensitive: "true", titles: "true" });
    exposure.answered("t2", reply({ outside: { level: "text", reads: [] } }));
    exposure.answered("t3", reply({ key: "WEB-1" }));
    assert.deepEqual(exposure.facts(), { actor: "agent", sensitive: "true", untrusted: "true", titles: "true" });
  });

  it("un appel parti compte comme un texte du dehors jusqu'à sa réponse ; un échec ne rend rien", () => {
    const exposure = Exposure.forMission("acme/app", "private");
    exposure.asked("t1");
    exposure.asked("t2");
    assert.equal(exposure.untrusted, true);
    exposure.answered("t1", reply({ issues: [] }));
    assert.equal(exposure.untrusted, true);
    assert.equal(exposure.answered("t2", undefined, true), null);
    assert.equal(exposure.untrusted, false);
    assert.deepEqual(exposure.facts(), { actor: "agent", sensitive: "true" });
  });

  it("la mission part avec l'état léger quand le serveur le dit : le nom du projet, ou un texte rédigé depuis des titres", () => {
    assert.deepEqual(Exposure.forMission("acme/app", "private", null, null, false, true).facts(),
      { actor: "agent", sensitive: "true", titles: "true" });
    assert.deepEqual(Exposure.forMission("acme/app", "private").facts(), { actor: "agent", sensitive: "true" });
  });
});

describe("le serveur local lit la réponse de chaque outil du serveur MCP de TaskForce", () => {
  const api: ApprovalApi = {
    requestApproval: async () => ({ approvalId: 1, status: "PENDING", expiresAt: "" }) satisfies Approval,
    approvalStatus: async (_runId, id) => ({ approvalId: id, status: "ALLOWED", expiresAt: "", scope: "ONCE" }),
  };
  const post = (server: ApprovalServer, path: string, body: object): Promise<Response> => fetch(new URL(path, server.preToolUseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify(body),
  });

  it("l'appel parti attend sa réponse ; la réponse dit ce qu'elle rend du dehors ; un autre outil n'y compte pas", async () => {
    const exposure = Exposure.forMission("acme/app", "private");
    const server = new ApprovalServer(api, 42, WORK, { waitMs: 50, pollMs: 5, rules: DEFAULT_RULES, exposure });
    await server.start();
    try {
      const call = { tool_name: "mcp__taskforce__list_issues", tool_input: {}, tool_use_id: "toolu_1", cwd: WORK };
      const gate = await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...call });
      const decided = (await gate.json()) as { hookSpecificOutput?: { permissionDecision?: string } };
      assert.equal(decided.hookSpecificOutput?.permissionDecision, "allow");
      assert.equal(exposure.untrusted, true);

      const read = await post(server, "/post-tool-use", { hook_event_name: "PostToolUse", ...call,
        tool_response: reply({ issues: [], outside: { level: "titles", reads: [{ key: "WEB-1", from: "imported", level: "titles" }] } }) });
      assert.equal(read.status, 200);
      assert.deepEqual(await read.json(), {});
      assert.deepEqual(exposure.facts(), { actor: "agent", sensitive: "true", titles: "true" });

      // Un outil qui n'est pas du serveur de TaskForce ne dit rien de ce qu'il rend : son hook ne compte pas.
      await post(server, "/post-tool-use", { hook_event_name: "PostToolUse", tool_name: "Read", tool_use_id: "toolu_2", tool_response: "x" });
      assert.equal(exposure.untrusted, false);
      // Une réponse qui ne se lit pas compte comme un texte entier.
      await post(server, "/post-tool-use", { hook_event_name: "PostToolUse", ...call, tool_use_id: "toolu_3", tool_response: "<html>" });
      assert.equal(exposure.untrusted, true);
    } finally {
      await server.stop();
    }
  });

  it("un appel qui échoue ne laisse rien en attente", async () => {
    const exposure = Exposure.forMission("acme/app", "private");
    const server = new ApprovalServer(api, 42, WORK, { waitMs: 50, pollMs: 5, rules: DEFAULT_RULES, exposure });
    await server.start();
    try {
      const call = { tool_name: "mcp__taskforce__get_issue", tool_input: { issueId: 3 }, tool_use_id: "toolu_9", cwd: WORK };
      await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...call });
      assert.equal(exposure.untrusted, true);
      await post(server, "/post-tool-use", { hook_event_name: "PostToolUseFailure", ...call, error: "Issue not found" });
      assert.equal(exposure.untrusted, false);
    } finally {
      await server.stop();
    }
  });
});
