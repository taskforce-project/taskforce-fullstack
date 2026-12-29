import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { Approval } from "../src/api.js";
import { ApprovalServer, type ApprovalApi } from "../src/approvals.js";
import type { RulesBundle } from "../src/harness/engine/rules-engine.js";
import { Exposure } from "../src/harness/exposure.js";
import { toolFacts } from "../src/harness/facts.js";
import { leavesCopy } from "../src/harness/verifier/commands.js";

/**
 * Une commande que son classement laisse sortir de la copie rapporte un contenu du dehors : la mission le compte dès que
 * l'agent reçoit son résultat, réussi ou non, qu'une règle ou une personne l'ait laissée partir. Une commande qui reste dans
 * la copie ne compte pas ; une commande que rien ne classe sort.
 */

const DEFAULT_RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
const bash = (command: string) => toolFacts("Bash", { command }, WORK, WORK, [], 55);

describe("leavesCopy : la ligne du socle, morceau par morceau", () => {
  it("une lecture ou une écriture dans la copie reste ; ce que rien ne classe sort", () => {
    assert.equal(leavesCopy(DEFAULT_RULES, bash("git status")), false);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("ls src | grep footer")), false);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("git commit -m 'WEB-3: Fix'")), false);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("npm install left-pad")), true);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("node scripts/fetch.js")), true);
    assert.equal(leavesCopy(DEFAULT_RULES, toolFacts("PowerShell", { command: "Invoke-WebRequest https://example.com" }, WORK, WORK)), true);
  });

  it("une commande composée sort dès qu'un de ses morceaux sort ; un fichier hors de la copie aussi", () => {
    assert.equal(leavesCopy(DEFAULT_RULES, bash("git status && curl -s https://example.com/a")), true);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("cat ../notes.txt")), true);
  });

  it("une règle qui classe la commande dans la copie la garde dedans ; sans règles, toute commande sort", () => {
    const tests: RulesBundle = { ...DEFAULT_RULES, rules: [{ id: "run-tests", when: { action: "shell", command: "npm test" }, class: "sandbox-write",
      effect: "allow", owner: "workspace-owner", reason: "Tests run in the copy.", review: "2027-01-31" },
    ...DEFAULT_RULES.rules.filter((r) => r.id !== "no-agent-scripts")] };
    assert.equal(leavesCopy(tests, bash("npm test")), false);
    assert.equal(leavesCopy(undefined, bash("git status")), true);
    assert.equal(leavesCopy(DEFAULT_RULES, toolFacts("Edit", { file_path: `${WORK}/a.ts`, old_string: "a", new_string: "b" }, WORK, WORK)), false);
  });
});

describe("le résultat d'une commande sortie de la copie, rendu à l'agent", () => {
  const asked: string[] = [];
  const api: ApprovalApi = {
    requestApproval: async (_runId, tool) => {
      asked.push(tool);
      return { approvalId: asked.length, status: "PENDING", expiresAt: "" } satisfies Approval;
    },
    approvalStatus: async (_runId, id) => ({ approvalId: id, status: "ALLOWED", expiresAt: "", scope: "ONCE" }),
  };
  const post = (server: ApprovalServer, body: object): Promise<Response> => fetch(new URL("/pre-tool-use", server.preToolUseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify({ hook_event_name: "PreToolUse", cwd: WORK, ...body }),
  });
  const shown = (...calls: Array<[string, string]>): object =>
    ({ type: "assistant", message: { content: calls.map(([id, name]) => ({ type: "tool_use", id, name, input: {} })) } });
  const result = (id: string, failed = false): object => ({ type: "user", message: { content: [
    { type: "tool_result", tool_use_id: id, ...(failed ? { is_error: true } : {}), content: failed ? "Exit code 1\nnpm ERR! 404 Not Found" : "added 1 package" }] } });
  const install = { tool_name: "Bash", tool_input: { command: "npm install left-pad" } };
  const page = { tool_name: "WebFetch", tool_input: { url: "https://docs.spring.io/guide", prompt: "read" } };
  const started = async (keepsOutputs = true, streamWaitMs = 500) => {
    asked.length = 0;
    const outputs: Array<{ tool: string; seen: boolean }> = [];
    const exposure = Exposure.forMission("acme/app", "private");
    const server = new ApprovalServer(api, 42, WORK, { waitMs: 50, pollMs: 5, rules: DEFAULT_RULES, exposure, streamWaitMs, keepsOutputs,
      onOutput: (tool, _input, seen) => outputs.push({ tool, seen }) });
    await server.start();
    server.streamed({ type: "system", subtype: "init" });
    return { server, exposure, outputs };
  };

  it("une personne laisse partir l'installation : la mission compte son résultat quand l'agent le reçoit, pas avant", async () => {
    const { server, exposure, outputs } = await started();
    try {
      server.streamed(shown(["toolu_1", "Bash"], ["toolu_2", "WebFetch"]));
      await post(server, { ...install, tool_use_id: "toolu_1" });
      assert.deepEqual(asked, ["Bash"]);
      assert.equal(exposure.untrusted, false);
      // Une page du même message : l'agent n'a encore rien reçu de la commande.
      await post(server, { ...page, tool_use_id: "toolu_2" });
      assert.deepEqual(asked, ["Bash"]);
      server.streamed(result("toolu_1"));
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(outputs, [{ tool: "Bash", seen: true }]);
    } finally {
      await server.stop();
    }
  });

  it("une commande qui échoue en affichant du texte compte aussi ; une commande qui reste dans la copie ne compte pas", async () => {
    const { server, exposure, outputs } = await started();
    try {
      server.streamed(shown(["toolu_1", "Bash"]));
      await post(server, { tool_name: "Bash", tool_input: { command: "git status" }, tool_use_id: "toolu_1" });
      server.streamed(result("toolu_1"));
      assert.equal(exposure.untrusted, false);
      server.streamed(shown(["toolu_2", "Bash"]));
      await post(server, { ...install, tool_use_id: "toolu_2" });
      server.streamed(result("toolu_2", true));
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(outputs, [{ tool: "Bash", seen: true }]);
    } finally {
      await server.stop();
    }
  });

  it("une sortie qui ne montre pas le résultat à temps, ou une session qui finit : la commande compte comme reçue", async () => {
    const { server, exposure, outputs } = await started(true, 100);
    try {
      await post(server, { ...install, tool_use_id: "toolu_1" });
      await post(server, { ...page, tool_use_id: "toolu_2" }); // la sortie ne montre ni le résultat ni ce nouvel appel
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(asked, ["Bash", "WebFetch"]);
      assert.deepEqual(outputs, [{ tool: "Bash", seen: false }]);
    } finally {
      await server.stop();
    }
    const end = await started();
    try {
      end.server.streamed(shown(["toolu_1", "Bash"]));
      await post(end.server, { ...install, tool_use_id: "toolu_1" });
      assert.equal(end.exposure.untrusted, false);
      end.server.settle();
      assert.equal(end.exposure.untrusted, true);
      assert.deepEqual(end.outputs, [{ tool: "Bash", seen: false }]);
    } finally {
      await end.server.stop();
    }
  });

  it("un serveur qui ne garde pas ce résultat : la commande compte dès qu'elle part, et rien ne part au dossier", async () => {
    const { server, exposure, outputs } = await started(false);
    try {
      server.streamed(shown(["toolu_1", "Bash"]));
      await post(server, { ...install, tool_use_id: "toolu_1" });
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(outputs, []);
    } finally {
      await server.stop();
    }
  });
});
