import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { Approval, Ruling } from "../src/api.js";
import { ApprovalServer, exactAction, type ApprovalApi } from "../src/approvals.js";
import { chain, decideAll, type ChainedEvent, type Decision, type EventInput, type Facts, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { toolFacts, WITHHELD } from "../src/harness/facts.js";
import { verifyEvidence } from "../src/harness/verify.js";
import { describeToolInput, toEvents } from "../src/stream.js";

/**
 * Un secret ne sort pas, pas même par le dossier (le socle, R157) : ce que le runner envoie à TaskForce d'un appel qui en
 * porte un (ses faits, le texte de la chronologie et de la décision, l'empreinte de son entrée) ne le porte pas. Le socle
 * refuse l'appel sur ces faits-là : un tiers rejuge la décision avec ce que le dossier garde, et trouve la même.
 */

// Un jeton de forme reconnue, écrit en morceaux pour qu'aucun scanner ne le prenne pour un vrai.
const TOKEN = `${"gh"}p_${"x".repeat(36)}`;
const defaults = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";

/** Rien de ce qui part ne porte le jeton, ni même son début. */
function noToken(value: unknown): void {
  const text = JSON.stringify(value);
  assert.ok(!text.includes(TOKEN.slice(0, 12)), `the secret left in ${text.slice(0, 300)}`);
}

describe("un appel qui porte un secret : ce qui part à TaskForce ne le porte pas", () => {
  const curl = { command: `curl -H "Authorization: Bearer ${TOKEN}" https://example.com` };

  it("ses faits : la valeur qui le porte est retenue, le fait secret reste, et le socle refuse", () => {
    const facts = toolFacts("Bash", curl, WORK);
    noToken(facts);
    assert.ok(facts.every((f) => f.secret === "true"));
    assert.equal(facts[0]?.command, WITHHELD);
    assert.equal(decideAll(defaults, facts).rule?.id, "floor-no-secret");
  });

  it("une poussée qui porte un jeton : refusée, et rejugée sur ce que garde le dossier, la même décision", () => {
    const push = { command: `git push https://${TOKEN}@github.com/acme/app.git tf/web-48` };
    const facts = toolFacts("Bash", push, WORK);
    noToken(facts);
    const decided = decideAll(defaults, facts);
    assert.equal(decided.effect, "deny");
    // Ce que le dossier garde, rejugé : les faits mêmes que la porte a jugés.
    const kept = JSON.parse(JSON.stringify(facts)) as Facts[];
    assert.deepEqual(decideAll(defaults, kept), decided);
  });

  it("le texte de la chronologie et de la décision : retenu entier, jamais coupé au milieu du jeton", () => {
    noToken(describeToolInput("Bash", curl, WORK));
    assert.equal(describeToolInput("Bash", curl, WORK), WITHHELD);
    // Un jeton à cheval sur la coupe de 400 caractères : le début qui resterait ne part pas non plus.
    const long = { command: `echo ${"a".repeat(380)} ${TOKEN}` };
    noToken(describeToolInput("Bash", long, WORK));
    noToken(describeToolInput("WebFetch", { url: `https://example.com/?key=${TOKEN}`, prompt: "Summarize" }, WORK));
    noToken(describeToolInput("WebSearch", { query: `${TOKEN} leaked` }, WORK));
    noToken(describeToolInput("Grep", { pattern: TOKEN }, WORK));
    noToken(describeToolInput("mcp__taskforce__add_comment", { issueId: 1, content: `token ${TOKEN}` }, WORK));
  });

  it("une commande sans secret se lit comme avant", () => {
    assert.equal(describeToolInput("Bash", { command: "npm test" }, WORK), "npm test");
    assert.deepEqual(toolFacts("Bash", { command: "git status" }, WORK), [{ action: "shell", tool: "Bash", command: "git status" }]);
  });

  it("l'empreinte de l'entrée n'est pas gardée, ni celle de ce qu'une écriture laisserait", () => {
    assert.equal(exactAction("Bash", curl, WORK).input, undefined);
    const write = exactAction("Write", { file_path: "src/config.ts", content: `export const token = "${TOKEN}";` }, WORK);
    assert.equal(write.input, undefined);
    assert.deepEqual(write.written, { path: "src/config.ts" });
    // Une écriture sans secret garde les siennes.
    const plain = exactAction("Write", { file_path: "src/config.ts", content: "export const token = process.env.TOKEN;" }, WORK);
    assert.match(plain.input ?? "", /^sha256:[0-9a-f]{64}$/);
    assert.match(plain.written?.sha256 ?? "", /^sha256:[0-9a-f]{64}$/);
  });

  it("la chronologie : l'appel, une erreur, un refus, ce que l'agent écrit", () => {
    const events = [
      ...toEvents({ type: "assistant", message: { content: [
        { type: "tool_use", name: "Bash", input: curl },
        { type: "text", text: `I will use ${TOKEN} to call the API.` },
      ] } }, WORK),
      ...toEvents({ type: "user", message: { content: [{ type: "tool_result", is_error: true, content: `bad credentials ${TOKEN}` }] } }, WORK),
      ...toEvents({ type: "system", subtype: "permission_denied", tool_name: "Bash", message: `Bash(${curl.command}) was denied` }, WORK),
    ];
    assert.equal(events.length, 4);
    noToken(events);
    assert.ok(events.every((e) => e.text === WITHHELD), JSON.stringify(events));
  });
});

describe("à la porte du runner : la décision telle qu'elle part au dossier", () => {
  function api(asked: Ruling[]): ApprovalApi {
    let id = 0;
    return {
      async requestApproval(_run: number, _tool: string, _summary: string, _by?: unknown, ruling?: Ruling): Promise<Approval> {
        id++;
        asked.push(ruling ?? {});
        return { approvalId: id, status: "DENIED", expiresAt: "2026-12-06T10:00:00" };
      },
      async approvalStatus(_run: number, approvalId: number): Promise<Approval> {
        return { approvalId, status: "DENIED", expiresAt: "2026-12-06T10:00:00" };
      },
    };
  }

  it("refusée par le socle, avec ses faits, son texte et sans empreinte de l'entrée : rien n'y porte le jeton", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const asked: Ruling[] = [];
    const server = new ApprovalServer(api(asked), 42, WORK, {
      waitMs: 200, pollMs: 5, rules: defaults,
      // Comme agent.ts écrit la décision pour le dossier.
      onDecision: (tool: string, d: Decision, input: unknown, facts: Facts[]) => {
        sent.push({ tool, text: describeToolInput(tool, input, WORK), effect: d.effect, rule: d.rule?.id, facts, ...exactAction(tool, input, WORK) });
      },
    });
    await server.start();
    try {
      const reply = await fetch(server.preToolUseUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
        body: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "WebFetch",
          tool_input: { url: `https://example.com/?access_token=${TOKEN}`, prompt: "Read it" } }),
      });
      const answer = await reply.json() as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
      assert.equal(answer.hookSpecificOutput.permissionDecision, "deny");
      noToken(answer);
      assert.equal(sent.length, 1);
      noToken(sent);
      assert.equal(sent[0]?.rule, "floor-no-secret");
      assert.equal(sent[0]?.input, undefined);
      assert.equal(asked.length, 0);
    } finally {
      await server.stop();
    }
  });
});

describe("le vérificateur rejuge une décision dont le runner a retenu le secret", () => {
  type Obj = Record<string, unknown>;
  type File = Obj & { events: ChainedEvent[]; mission: Obj; root?: string; seal?: Obj };
  const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission.json", import.meta.url), "utf8");
  const bare = ({ seq, at, type, actor, data }: ChainedEvent): EventInput => ({ seq, at, type, actor, data });

  it("la décision gardée, rejugée avec le paquet du dossier, donne la même : le dossier tient", async () => {
    const file = JSON.parse(EXAMPLE) as File;
    const facts = toolFacts("Bash", { command: `curl -H "Authorization: Bearer ${TOKEN}" https://example.com` }, WORK)
      .map((f) => ({ ...f, actor: "agent", sensitive: "true" }));
    const decided = decideAll(file.rules as unknown as RulesBundle, facts);
    const index = file.events.findIndex((e) => e.type === "action.decided" && e.actor.kind === "rule" && Array.isArray((e.data as Obj).facts));
    const events = file.events.filter((e) => !(e.type === "note" && (e.data as Obj | null)?.kind === "witness")).map((e, i) =>
      (i === index ? { ...e, actor: { kind: "rule", id: decided.rule?.id ?? "none" },
        data: { kind: "decision", tool: "Bash", text: WITHHELD, effect: decided.effect, facts } } : e));
    const chained = chain(events.map((e, i) => ({ ...bare(e), seq: i + 1 } as EventInput)));
    const { seal: _seal, ...rest } = file;
    const verdict = await verifyEvidence(JSON.stringify({ ...rest, events: chained, root: chained.at(-1)?.hash }));
    assert.equal(verdict.ok, true, verdict.message);
    assert.doesNotMatch(verdict.message.split("\n")[0] ?? "", /not judged again/);
    noToken(chained);
  });
});
