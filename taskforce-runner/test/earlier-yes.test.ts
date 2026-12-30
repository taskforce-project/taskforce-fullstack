import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { chain, type Json } from "../src/harness/engine/rules-engine.js";
import { verifyEvidence } from "../src/harness/verify.js";

/** Un dossier : le départ de la mission 3, une demande des tests si `asked`, puis des tests lancés sous ce oui plus ancien. */
function record(earlier: Record<string, Json>, asked: boolean): string {
  const events = chain([
    { seq: 1, at: "2026-12-30T08:00:00.000Z", type: "mission.started", actor: { kind: "server", id: "taskforce" }, data: { mission: 3, issue: "WEB-2" } },
    ...(asked ? [{ seq: 2, at: "2026-12-30T08:05:00.000Z", type: "action.decided", actor: { kind: "server", id: "taskforce" },
      data: { askedBy: "runner", tool: "Run the project's tests", effect: "ask", approval: 1 } }] : []),
    { seq: asked ? 3 : 2, at: "2026-12-30T08:10:00.000Z", type: "test.result", actor: { kind: "runner", id: "r" },
      data: { kind: "test", command: "npm test", passed: true, allowedEarlier: earlier } },
  ]);
  return JSON.stringify({ format: "taskforce-evidence/1", mission: { id: 3 }, events, root: events.at(-1)?.hash });
}

describe("un oui plus ancien aux tests ne contredit pas le dossier", () => {
  it("se dit quand la mission a aussi demandé ce oui", async () => {
    const verdict = await verifyEvidence(record({ run: 1, issue: "WEB-1" }, true));
    assert.ok(verdict.message.includes("[!!] Event 3: the runner says the tests ran under a yes given earlier, but this mission also "
      + "asked a person to run them (event 2): the two don't agree."), verdict.message);
  });

  it("se dit quand ce oui viendrait de cette mission même", async () => {
    const verdict = await verifyEvidence(record({ run: 3, issue: "WEB-2" }, false));
    assert.ok(verdict.message.includes("[!!] Event 2: the runner says the tests ran under a yes given earlier, but that yes would "
      + "come from this mission: the two don't agree."), verdict.message);
  });

  it("un oui d'une autre mission, sans demande dans celle-ci, ne se signale pas", async () => {
    const verdict = await verifyEvidence(record({ run: 1, issue: "WEB-1" }, false));
    assert.doesNotMatch(verdict.message, /the two don't agree/);
  });
});
