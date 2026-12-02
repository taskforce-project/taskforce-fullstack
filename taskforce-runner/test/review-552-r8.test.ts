import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { chain, type ChainedEvent, type EventInput } from "../src/harness/engine/rules-engine.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le huitième tour de #552, dans le vérificateur. U2 : quand le dossier porte un sceau, ce que la vérification dit vient de la
 * part scellée ; les événements d'après le dernier sceau, que tout détenteur du fichier peut ajouter sans clé, ne sont nommés
 * que par la réserve, sans alerte.
 */

type Obj = Record<string, unknown>;
type File = Obj & { events: ChainedEvent[]; mission: Obj; seal?: Obj; root?: string };

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission.json", import.meta.url), "utf8");
const example = (): File => JSON.parse(EXAMPLE) as File;
const PR = "https://github.com/acme/website/pull/212";
/** La clé que montre le vrai commentaire : celle qui a scellé l'exemple. */
const REAL = String(((JSON.parse(Buffer.from(String(example().seal?.payload), "base64").toString("utf8")) as Obj).predicate as Obj
  & { key: Obj }).key.id);
const bare = ({ seq, at, type, actor, data }: ChainedEvent): EventInput => ({ seq, at, type, actor, data });
const run = (file: File, options: { key?: string; now?: () => Date } = {}) => verifyEvidence(JSON.stringify(file), options);
/** La consigne : son titre et ses lignes, qui ferment la sortie. */
const steps = (message: string): string[] => {
  const lines = message.split("\n");
  const start = lines.indexOf("[--] To check this record against GitHub:");
  return start < 0 ? [] : lines.slice(start);
};

/** Ces événements ajoutés après le dernier sceau de l'exemple, sans re-sceller : la chaîne se prolonge sans clé. */
function afterSeal(...added: Array<Omit<EventInput, "seq">>): File {
  const file = example();
  const chained = chain([...file.events.map((e) => bare(e)), ...added.map((e, i) => ({ ...e, seq: file.events.length + i + 1 }) as EventInput)]);
  return { ...file, events: chained, root: chained.at(-1)?.hash };
}
const APPLIED_BY = example().events[24]?.actor ?? { kind: "person", id: "unknown" };

describe("huitième tour, U2 : ce que la vérification dit d'un dossier scellé vient de la part scellée", () => {
  const reserve = "[!!] Events 26 to 26 came after the last seal: no signature covers them, and this check does not use them.";
  for (const [name, file] of [
    ["U2, une décision ajoutée après le dernier sceau", afterSeal({ at: "2026-11-26T09:00:00.000Z", type: "human.decision", actor: APPLIED_BY,
      data: { decision: "DISCARD", where: "taskforce", reason: "Not needed after all." } })],
    ["U2b, une fusion ajoutée après le dernier sceau", afterSeal({ at: "2026-11-26T09:00:00.000Z", type: "human.decision",
      actor: { kind: "person", id: "github" }, data: { decision: "MERGE", where: "github", pullRequest: PR, by: "mallory" } })],
  ] as const) {
    it(`${name} : la commande passe, la réserve dit que la vérification ne s'en sert pas, le témoin et la consigne sont ceux de l'exemple`, async () => {
      const verdict = await run(file, { key: REAL });
      assert.equal(verdict.ok, true, verdict.message);
      assert.ok(verdict.message.includes(reserve), verdict.message);
      assert.deepEqual(steps(verdict.message), steps((await run(example(), { key: REAL })).message));
    });
  }

  it("un trou noté après le dernier sceau : la vérification ne le dit pas, la réserve seule le nomme", async () => {
    const file = afterSeal({ at: "2026-11-26T09:00:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
      data: { kind: "gap", from: 30, to: 31, text: "Events 30 to 31 from the runner never arrived." } });
    const verdict = await run(file, { key: REAL });
    assert.equal(verdict.ok, true, verdict.message);
    assert.doesNotMatch(verdict.message, /Events 30 to 31 from the runner never arrived/);
    assert.ok(verdict.message.includes(reserve), verdict.message);
  });

  it("l'exemple, tout entier sous son sceau : aucune réserve", async () => {
    const verdict = await run(example(), { key: REAL });
    assert.equal(verdict.ok, true, verdict.message);
    assert.doesNotMatch(verdict.message, /came after the last seal/);
  });
});
