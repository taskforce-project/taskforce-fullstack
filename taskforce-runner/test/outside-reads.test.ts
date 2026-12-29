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

describe("Exposure : l'état léger, et une réponse que le runner n'a pas lue", () => {
  it("des titres seuls donnent `titles`, sans `untrusted` ; un texte entier, `untrusted`, et ça ne s'efface pas", () => {
    const exposure = Exposure.forMission("acme/app", "private");
    assert.equal(exposure.answered("t1", reply({ outside: { level: "titles", reads: [] } })), "titles");
    assert.deepEqual(exposure.facts(), { actor: "agent", sensitive: "true", titles: "true" });
    exposure.answered("t2", reply({ outside: { level: "text", reads: [] } }));
    exposure.answered("t3", reply({ key: "WEB-1" }));
    assert.deepEqual(exposure.facts(), { actor: "agent", sensitive: "true", untrusted: "true", titles: "true" });
  });

  it("un appel en vol ne compte pas ; reçu par l'agent sans que le hook l'ait lu, il compte comme un texte entier", () => {
    const exposure = Exposure.forMission("acme/app", "private");
    exposure.asked("t1");
    exposure.asked("t2");
    exposure.asked("t3");
    assert.equal(exposure.untrusted, false);
    assert.equal(exposure.waiting, true);
    exposure.answered("t1", reply({ issues: [] }));
    assert.equal(exposure.rendered("t1"), false);
    assert.equal(exposure.answered("t2", undefined, true), null);
    assert.equal(exposure.rendered("t2"), false);
    assert.equal(exposure.untrusted, false);
    assert.equal(exposure.rendered("t3"), true);
    assert.deepEqual(exposure.facts(), { actor: "agent", sensitive: "true", untrusted: "true" });
    assert.equal(exposure.waiting, false);
  });

  it("rien d'ouvert : une sortie en retard ne marque rien", () => {
    const exposure = Exposure.forMission("acme/app", "private");
    exposure.asked("t1");
    exposure.answered("t1", reply({ issues: [] }));
    exposure.unseen();
    assert.equal(exposure.untrusted, false);
  });

  it("un résultat d'un appel que la porte n'a pas laissé partir ne compte pas", () => {
    const exposure = Exposure.forMission("acme/app", "private");
    assert.equal(exposure.rendered("never-asked"), false);
    assert.equal(exposure.untrusted, false);
  });

  it("la mission part avec l'état léger quand le serveur le dit : le nom du projet, ou un texte rédigé depuis des titres", () => {
    assert.deepEqual(Exposure.forMission("acme/app", "private", null, null, false, true).facts(),
      { actor: "agent", sensitive: "true", titles: "true" });
    assert.deepEqual(Exposure.forMission("acme/app", "private").facts(), { actor: "agent", sensitive: "true" });
  });
});

describe("le serveur local lit la réponse de chaque outil du serveur MCP de TaskForce", () => {
  const asked: string[] = [];
  const api: ApprovalApi = {
    requestApproval: async (_runId, tool) => {
      asked.push(tool);
      return { approvalId: 1, status: "PENDING", expiresAt: "" } satisfies Approval;
    },
    approvalStatus: async (_runId, id) => ({ approvalId: id, status: "ALLOWED", expiresAt: "", scope: "ONCE" }),
  };
  const post = (server: ApprovalServer, path: string, body: object): Promise<Response> => fetch(new URL(path, server.preToolUseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify(body),
  });
  const decision = async (response: Response): Promise<string | undefined> =>
    ((await response.json()) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision;
  // Les lignes de la sortie de Claude Code (stream-json) : l'appel, puis le résultat que l'agent reçoit.
  const shown = (id: string, name: string, parent: string | null = null): object =>
    ({ type: "assistant", parent_tool_use_id: parent, message: { id: `msg_${id}`, content: [{ type: "tool_use", id, name, input: {} }] } });
  const result = (id: string, parent: string | null = null): object =>
    ({ type: "user", parent_tool_use_id: parent, message: { content: [{ type: "tool_result", tool_use_id: id, content: "{}" }] } });
  const page = { tool_name: "WebFetch", tool_input: { url: "https://docs.spring.io/guide", prompt: "read" }, cwd: WORK };
  const started = async (): Promise<{ server: ApprovalServer; exposure: Exposure }> => {
    asked.length = 0;
    const exposure = Exposure.forMission("acme/app", "private");
    const server = new ApprovalServer(api, 42, WORK, { waitMs: 50, pollMs: 5, rules: DEFAULT_RULES, exposure, streamWaitMs: 500 });
    await server.start();
    server.streamed({ type: "system", subtype: "init" });
    return { server, exposure };
  };

  it("la réponse dit ce qu'elle rend du dehors ; un autre outil n'y compte pas ; une réponse illisible compte en entier", async () => {
    const { server, exposure } = await started();
    try {
      const call = { tool_name: "mcp__taskforce__list_issues", tool_input: {}, tool_use_id: "toolu_1", cwd: WORK };
      server.streamed(shown("toolu_1", call.tool_name));
      assert.equal(await decision(await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...call })), "allow");
      const read = await post(server, "/post-tool-use", { hook_event_name: "PostToolUse", ...call,
        tool_response: reply({ issues: [], outside: { level: "titles", reads: [{ key: "WEB-1", from: "imported", level: "titles" }] } }) });
      assert.equal(read.status, 200);
      assert.deepEqual(await read.json(), {});
      server.streamed(result("toolu_1"));
      assert.deepEqual(exposure.facts(), { actor: "agent", sensitive: "true", titles: "true" });

      // Un outil qui n'est pas du serveur de TaskForce ne dit rien de ce qu'il rend : son hook ne compte pas.
      await post(server, "/post-tool-use", { hook_event_name: "PostToolUse", tool_name: "Read", tool_use_id: "toolu_2", tool_response: "x" });
      assert.equal(exposure.untrusted, false);
      await post(server, "/post-tool-use", { hook_event_name: "PostToolUse", ...call, tool_use_id: "toolu_3", tool_response: "<html>" });
      assert.equal(exposure.untrusted, true);
    } finally {
      await server.stop();
    }
  });

  it("une page lue dans le même message qu'une lecture de TaskForce ne se demande pas : l'agent n'en a rien lu", async () => {
    const { server, exposure } = await started();
    try {
      const search = { tool_name: "mcp__taskforce__brain_search", tool_input: { query: "footer" }, tool_use_id: "toolu_1", cwd: WORK };
      server.streamed(shown("toolu_1", search.tool_name));
      server.streamed(shown("toolu_2", "WebFetch"));
      assert.equal(await decision(await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...search })), "allow");
      assert.equal(await decision(await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...page, tool_use_id: "toolu_2" })), "allow");
      assert.deepEqual(asked, []);
      await post(server, "/post-tool-use", { hook_event_name: "PostToolUse", ...search, tool_response: reply({ hits: [] }) });
      server.streamed(result("toolu_1"));
      assert.equal(exposure.facts().untrusted, "true"); // la page, elle, rapporte un contenu du dehors une fois partie
    } finally {
      await server.stop();
    }
  });

  it("un hook perdu : l'agent reçoit la réponse sans que le runner l'ait lue, et la page qui suit se demande", async () => {
    const { server, exposure } = await started();
    try {
      const read = { tool_name: "mcp__taskforce__get_issue", tool_input: { issueId: 3 }, tool_use_id: "toolu_1", cwd: WORK };
      server.streamed(shown("toolu_1", read.tool_name));
      await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...read });
      server.streamed(result("toolu_1")); // aucun PostToolUse : le hook a échoué, Claude Code rend la réponse telle quelle
      assert.equal(exposure.untrusted, true);
      server.streamed(shown("toolu_2", "WebFetch"));
      await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...page, tool_use_id: "toolu_2" });
      assert.deepEqual(asked, ["WebFetch"]);
    } finally {
      await server.stop();
    }
  });

  it("la décision attend que la sortie la rattrape : un résultat reçu avant l'appel, sous-agent compris, y compte", async () => {
    const { server, exposure } = await started();
    try {
      const read = { tool_name: "mcp__taskforce__get_issue", tool_input: { issueId: 3 }, tool_use_id: "toolu_1", cwd: WORK, agent_id: "a1" };
      server.streamed(shown("toolu_1", read.tool_name, "toolu_task"));
      await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...read });
      // Le hook de la page arrive avant que le runner ait lu les lignes de la sortie qui la précèdent.
      const gate = post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...page, tool_use_id: "toolu_2", agent_id: "a1" });
      await new Promise((resolve) => setTimeout(resolve, 30));
      server.streamed(result("toolu_1", "toolu_task"));
      server.streamed(shown("toolu_2", "WebFetch", "toolu_task"));
      await gate;
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(asked, ["WebFetch"]);
    } finally {
      await server.stop();
    }
  });

  it("une sortie qui ne rattrape pas la décision à temps, une réponse de TaskForce non lue : la mission a un texte du dehors", async () => {
    const { server, exposure } = await started();
    try {
      const read = { tool_name: "mcp__taskforce__get_issue", tool_input: { issueId: 3 }, tool_use_id: "toolu_1", cwd: WORK };
      await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...read });
      const before = Date.now();
      await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...page, tool_use_id: "toolu_2" });
      const waited = Date.now() - before;
      assert.ok(waited >= 400 && waited < 2_000, `waited ${waited} ms`);
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(asked, ["WebFetch"]);
    } finally {
      await server.stop();
    }
  });

  it("un appel qui échoue ne laisse rien en attente", async () => {
    const { server, exposure } = await started();
    try {
      const call = { tool_name: "mcp__taskforce__get_issue", tool_input: { issueId: 3 }, tool_use_id: "toolu_9", cwd: WORK };
      server.streamed(shown("toolu_9", call.tool_name));
      await post(server, "/pre-tool-use", { hook_event_name: "PreToolUse", ...call });
      assert.equal(exposure.waiting, true);
      await post(server, "/post-tool-use", { hook_event_name: "PostToolUseFailure", ...call, error: "Issue not found" });
      server.streamed({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_9", is_error: true, content: "Issue not found" }] } });
      assert.equal(exposure.waiting, false);
      assert.equal(exposure.untrusted, false);
    } finally {
      await server.stop();
    }
  });
});
