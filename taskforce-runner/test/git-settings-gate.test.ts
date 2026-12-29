import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { DENIED_TOOLS } from "../src/agent.js";
import type { ApprovalApi } from "../src/approvals.js";
import { ApprovalServer, changesGitSettings, GIT_SETTINGS } from "../src/approvals.js";
import {
  bundleDigest, canonicalJson, chain, type Decision, type EventInput, type Facts, type Json, type RulesBundle,
} from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";
import { FORMAT_2, headerOf, pae, PAYLOAD_TYPE, predicateType, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Un agent ne change pas les réglages de git : une commande dont un morceau lance `git config` se refuse sans rien demander,
 * même quand une règle de l'espace la permet, et le dossier garde ce refus du runner sans que le vérificateur s'en alarme.
 */

const DEFAULTS = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
/** Une règle de l'espace qui ouvre toutes les commandes git, avant celles du paquet par défaut. */
const OPEN_GIT: RulesBundle = {
  ...DEFAULTS,
  rules: [{ id: "open-git", when: { action: "shell", command: "git **" }, class: "sandbox-write", effect: "allow", inverse: null,
    owner: "workspace-owner", reason: "Every git command.", review: "2027-01-31" }, ...DEFAULTS.rules],
};

describe("une commande qui lance git config", () => {
  const refused: Array<[string, string]> = [
    ["Bash", "git config user.name Ada"],
    ["Bash", "git config --get user.email"],
    ["Bash", "git -C . config user.name Ada"],
    ["Bash", "git -c a.b=c config user.name Ada"],
    ["Bash", "git --git-dir=.git config user.name Ada"],
    ["Bash", "git --git-dir .git --work-tree . config user.name Ada"],
    ["Bash", "git --attr-source HEAD config user.name Ada"],
    ["Bash", "git --attr-source=HEAD config user.name Ada"],
    ["Bash", "echo one && git -C . config user.name Ada"],
    ["Bash", "ls; git -C web config user.name Ada"],
    ["Bash", "git status || git -C . config user.name Ada"],
    ["Bash", "A=1 git -C . config user.name Ada"],
    ["Bash", "\"git\" -C . config user.name Ada"],
    ["PowerShell", "git -c a.b=c config user.name Ada"],
    ["PowerShell", "Write-Output one; git -C . config user.name Ada"],
    ["PowerShell", "& git -C . config user.name Ada"],
    ["PowerShell", "& 'C:\\Program Files\\Git\\cmd\\git.exe' -C . config user.name Ada"],
    ["PowerShell", "g`it -C . con`fig user.name Ada"],
  ];
  for (const [tool, command] of refused) {
    it(`${tool} : ${command}`, () => assert.equal(changesGitSettings(tool, { command }), true));
  }

  const passed: Array<[string, string]> = [
    ["Bash", "git status --short"],
    ["Bash", "git commit -m \"git config is read once\""],
    ["Bash", "git log --grep config"],
    ["Bash", "echo git config"],
    ["Bash", "git configure"],
    ["PowerShell", "Write-Output 'git config'"],
    ["Read", "git config user.name Ada"],
  ];
  for (const [tool, command] of passed) {
    it(`pas un git config : ${tool} ${command}`, () => assert.equal(changesGitSettings(tool, { command }), false));
  }

  it("Claude Code la refuse aussi par son début, pour Bash et pour PowerShell", () => {
    for (const rule of ["Bash(git config)", "Bash(git config *)", "PowerShell(git config)", "PowerShell(git config *)"]) {
      assert.ok(DENIED_TOOLS.includes(rule), rule);
    }
  });
});

describe("la porte du runner refuse git config sans rien demander, quelle que soit la règle de l'espace", () => {
  async function gate(rules: RulesBundle, steps: Array<[string, Record<string, unknown>]>) {
    const asked: string[] = [];
    const fake: ApprovalApi = {
      requestApproval: async (_run, _tool, summary) => {
        asked.push(summary);
        return { approvalId: asked.length, status: "PENDING", expiresAt: "" };
      },
      approvalStatus: async (_run, id) => ({ approvalId: id, status: "ALLOWED", expiresAt: "", scope: "ONCE" }),
    };
    const decisions: string[] = [];
    const recorded: Array<{ tool: string; rule: string; effect: string; facts: Facts[] }> = [];
    const server = new ApprovalServer(fake, 42, WORK, {
      waitMs: 500, pollMs: 5, rules,
      onDecision: (tool: string, d: Decision, _input: unknown, facts: Facts[]) => {
        decisions.push(`${d.effect} ${d.rule?.id ?? ""}`.trim());
        recorded.push({ tool, rule: d.rule?.id ?? "none", effect: d.effect, facts });
      },
    });
    await server.start();
    const answers: string[] = [];
    try {
      for (const [tool_name, tool_input] of steps) {
        const res = await fetch(server.preToolUseUrl, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
          body: JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input }),
        });
        const out = (await res.json()) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
        answers.push(`${out.hookSpecificOutput.permissionDecision}: ${out.hookSpecificOutput.permissionDecisionReason}`);
      }
    } finally {
      await server.stop();
    }
    return { decisions, answers, asked, recorded };
  }

  it("avec une règle qui ouvre git, avec les règles par défaut : refusé, et l'agent lit pourquoi", async () => {
    for (const rules of [OPEN_GIT, DEFAULTS]) {
      const { decisions, answers, asked } = await gate(rules, [
        ["Bash", { command: "git -C . config user.name Ada" }],
        ["PowerShell", { command: "Write-Output one; git -c a.b=c config user.name Ada" }],
      ]);
      assert.deepEqual(decisions, [`deny ${GIT_SETTINGS}`, `deny ${GIT_SETTINGS}`]);
      for (const answer of answers) {
        assert.ok(answer.startsWith(`deny: Denied by the TaskForce rule ${GIT_SETTINGS}: TaskForce does not let an agent change git's settings (git config).`), answer);
      }
      assert.deepEqual(asked, []);
    }
  });

  it("une autre commande git reste jugée par les règles", async () => {
    const { decisions } = await gate(OPEN_GIT, [["Bash", { command: "git -C . status" }]]);
    assert.deepEqual(decisions, ["allow open-git"]);
  });

  it("un dossier neuf qui garde ce refus tient, et la première ligne le compte parmi les décisions du runner", async () => {
    const { recorded } = await gate(DEFAULTS, [["Bash", { command: "git -C . config user.name Ada" }]]);
    const decided = recorded[0];
    assert.ok(decided);
    assert.deepEqual(decided.facts, toolFacts("Bash", { command: "git -C . config user.name Ada" }, WORK));
    const verdict = await verifyEvidence(record({ ...decided, facts: decided.facts.map((f) => ({ ...f, actor: "agent" })) }));
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message.split("\n")[0] ?? "", /1 made by the runner itself, which no rule judges\.$/);
    // Sous un autre effet, le même nom se rejuge.
    const allowed = await verifyEvidence(record({ ...decided, effect: "allow", facts: decided.facts.map((f) => ({ ...f, actor: "agent" })) }));
    assert.doesNotMatch(allowed.message.split("\n")[0] ?? "", /made by the runner itself/);
  });
});

/** Un dossier neuf, exporté et scellé, avec cette seule décision. */
function record(decided: { tool: string; rule: string; effect: string; facts: unknown[] }): string {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  const id = `sha256:${createHash("sha256").update(spki).digest("hex")}`;
  const rules: RulesBundle = { ...DEFAULTS, workspace: "acme", version: 3, digest: undefined };
  rules.digest = bundleDigest(rules);
  const events: EventInput[] = [
    { seq: 1, at: "2026-12-07T10:00:00.000Z", type: "mission.started", actor: { kind: "server", id: "taskforce" }, data: {
      mission: 42, workspace: "acme", project: 12, issue: "WEB-48", requestedBy: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b",
      accountable: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b", delegatedAt: "2026-12-07T09:59:00.000Z", origin: { channel: "delegation", run: null },
      request: { title: null, description: null, reporter: null }, agent: { kind: "claude-code", model: "sonnet" },
      rules: { version: 3, digest: rules.digest, layers: [] }, runner: "tf-runner-ada", taskforce: null } as Json },
    { seq: 2, at: "2026-12-07T10:01:00.000Z", type: "action.decided", actor: { kind: "rule", id: decided.rule },
      data: { kind: "decision", tool: decided.tool, effect: decided.effect, facts: decided.facts } as Json },
    { seq: 3, at: "2026-12-07T10:10:00.000Z", type: "mission.ended", actor: { kind: "server", id: "taskforce" }, data: {
      status: "DONE", summary: null, resultUrl: null, error: null, branch: "tf/web-48", commits: 1 } },
  ];
  const chained = chain(events);
  const mission = headerOf(chained).header;
  const root = chained.at(-1)?.hash;
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: "taskforce-mission-42", digest: { sha256: String(root).slice(7) } }],
    predicateType: predicateType(FORMAT_2), predicate: { format: FORMAT_2, mission, root, seq: chained.length,
      sealedAt: "2026-12-07T10:10:00.100Z", key: { id, algorithm: "ed25519", publicKey: spki.toString("base64"), custody: "same-machine", kept: true } } };
  const payload = Buffer.from(canonicalJson(statement as Json), "utf8");
  return JSON.stringify({ format: FORMAT_2, mission, events: chained, root, rules, texts: {}, seal: { payload: payload.toString("base64"),
    payloadType: PAYLOAD_TYPE, signatures: [{ keyid: id, sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), privateKey).toString("base64") }] } });
}
