import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { chain, type ChainedEvent, type EventInput } from "../src/harness/engine/rules-engine.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le refus d'une action trop longue pour qu'une demande d'accord la montre entière (`cap:approval-length`, approvals.ts) est
 * une décision du runner, hors du paquet, comme `cap:fact-length` (R159 de #551, quatrième tour, d-f) : le vérificateur ne
 * la rejuge pas, et la première ligne la compte. Sans elle dans RUNNER_CAPS, le paquet la rejugeait et le dossier tombait.
 */

type Obj = Record<string, unknown>;
type File = Obj & { events: ChainedEvent[]; root?: string; seal?: Obj };

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission.json", import.meta.url), "utf8");
const bare = ({ seq, at, type, actor, data }: ChainedEvent): EventInput => ({ seq, at, type, actor, data });

/** L'exemple dont une décision des règles devient ce refus du runner, la chaîne refaite, sans sceau ni témoin. */
function refusedBy(rule: string): File {
  const file = JSON.parse(EXAMPLE) as File;
  const index = file.events.findIndex((e) => e.type === "action.decided" && e.actor.kind === "rule" && Array.isArray((e.data as Obj).facts));
  const events = file.events.filter((e) => !(e.type === "note" && (e.data as Obj | null)?.kind === "witness")).map((e, i) =>
    (i === index ? { ...e, actor: { ...e.actor, id: rule }, data: { ...(e.data as Obj), effect: "deny" } } : e));
  const chained = chain(events.map((e, i) => ({ ...bare(e), seq: i + 1 } as EventInput)));
  const { seal: _seal, ...rest } = file;
  return { ...rest, events: chained, root: chained.at(-1)?.hash };
}

describe("cap:approval-length, le refus d'une action trop longue à montrer entière", () => {
  it("ne se rejuge pas, et la première ligne la compte parmi les décisions du runner", async () => {
    const verdict = await verifyEvidence(JSON.stringify(refusedBy("cap:approval-length")));
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message.split("\n")[0] ?? "",
      /1 recorded decision was not judged again: 1 made by the runner itself, which no rule judges\.$/);
  });
});

describe("une décision du runner ne se compte que sous l'effet attendu (R159 de #567, M4)", () => {
  /** L'exemple dont une décision des règles prend ce nom et cet effet. */
  function decided(rule: string, effect: string): File {
    const file = JSON.parse(EXAMPLE) as File;
    const index = file.events.findIndex((e) => e.type === "action.decided" && e.actor.kind === "rule" && Array.isArray((e.data as Obj).facts));
    const events = file.events.filter((e) => !(e.type === "note" && (e.data as Obj | null)?.kind === "witness")).map((e, i) =>
      (i === index ? { ...e, actor: { ...e.actor, id: rule }, data: { ...(e.data as Obj), effect } } : e));
    const chained = chain(events.map((e, i) => ({ ...bare(e), seq: i + 1 } as EventInput)));
    const { seal: _seal, ...rest } = file;
    return { ...rest, events: chained, root: chained.at(-1)?.hash };
  }

  for (const rule of ["cap:approval-length", "cap:fact-length"]) {
    it(`${rule} qui permet se rejuge : un runner modifié ne soustrait pas une action permise au rejugement`, async () => {
      const verdict = await verifyEvidence(JSON.stringify(decided(rule, "allow")));
      assert.doesNotMatch(verdict.message.split("\n")[0] ?? "", /made by the runner itself/);
    });
  }

  it("cap:taskforce-changes ne se compte que sous « ask », son effet", async () => {
    const asked = await verifyEvidence(JSON.stringify(decided("cap:taskforce-changes", "ask")));
    assert.match(asked.message.split("\n")[0] ?? "", /1 made by the runner itself/);
    const allowed = await verifyEvidence(JSON.stringify(decided("cap:taskforce-changes", "allow")));
    assert.doesNotMatch(allowed.message.split("\n")[0] ?? "", /made by the runner itself/);
  });
});
