import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { secretIn } from "../src/harness/engine/rules-engine.js";
import { WITHHELD } from "../src/harness/facts.js";
import { describeToolInput, toEvents } from "../src/stream.js";

/**
 * Le second tour de R159 sur #565, N1 et N5 : les arguments d'un outil se lisent texte par texte dans la chronologie et
 * dans le texte de la décision, comme pour les faits ; et `SecretScan` lit aussi les échappements JSON d'un texte, des deux
 * côtés (les cas partagés de contracts/rules/layer-cases.json). Les appels sont ceux de la sonde du relecteur.
 */

// Un jeton de forme reconnue, écrit en morceaux pour qu'aucun scanner ne le prenne pour un vrai.
const TOKEN = `${"gh"}p_${"x".repeat(36)}`;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";

const CALLS: Array<[string, string, Record<string, unknown>]> = [
  ["un outil MCP, le jeton sur une nouvelle ligne", "mcp__acme__send", { text: `Done.\n${TOKEN}` }],
  ["un outil MCP, le jeton après une tabulation", "mcp__acme__send", { text: `key:\t${TOKEN}` }],
  ["un commentaire TaskForce", "mcp__taskforce__add_comment", { issueId: 1, body: `See:\n${TOKEN}` }],
  ["TodoWrite", "TodoWrite", { todos: [{ content: `Rotate\n${TOKEN}`, status: "pending" }] }],
  ["Agent", "Agent", { description: "x", prompt: `Use:\n${TOKEN}` }],
  // Un appel de la sonde du troisième tour (R159 de #565, F1).
  ["un outil MCP, un corps JSON en argument", "mcp__acme__send", { body: JSON.stringify({ text: `Done.\n${TOKEN}` }) }],
];

describe("N1 : le texte d'un appel ne porte pas le jeton de ses arguments", () => {
  for (const [label, tool, input] of CALLS) {
    it(`${label} : retenu dans la chronologie et dans le texte de la décision`, () => {
      assert.equal(describeToolInput(tool, input, WORK), WITHHELD);
      const events = toEvents({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: tool, input }] } }, WORK);
      assert.ok(!JSON.stringify(events).includes(TOKEN.slice(0, 12)), JSON.stringify(events).slice(0, 300));
    });
  }

  it("un appel sans secret garde son texte", () => {
    assert.equal(describeToolInput("mcp__acme__send", { text: "Done.\nall good" }, WORK), JSON.stringify({ text: "Done.\nall good" }));
  });
});

describe("N5 : le moteur lit les échappements JSON d'un texte", () => {
  it("un jeton sur une nouvelle ligne d'un argument écrit en JSON se voit", () => {
    assert.equal(secretIn(JSON.stringify({ body: `Key:\n${TOKEN}` })), true);
    assert.equal(secretIn(JSON.stringify({ body: `Key:\t${TOKEN}` })), true);
    assert.equal(secretIn(JSON.stringify({ path: "C:\\new\\file.txt", note: "line\nnext" })), false);
  });
});
