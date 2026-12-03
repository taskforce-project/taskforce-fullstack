import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canonicalJson, chain, type ChainedEvent, type EventInput, type Json } from "../src/harness/engine/rules-engine.js";
import { pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * R159 de #551, troisième tour, c-d : un témoin que GitHub empêche se reprend pendant sept jours, et le dossier en garde
 * au plus deux notes, le premier échec puis l'issue. Le vérificateur les lisait chacune comme un témoin manquant : « No
 * witness » puis « Witness » pour un témoin écrit au second essai.
 */

type Obj = Record<string, unknown>;
type File = Obj & { events: ChainedEvent[]; root?: string; seal?: Obj };

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission.json", import.meta.url), "utf8");
const bare = ({ seq, at, type, actor, data }: ChainedEvent): EventInput => ({ seq, at, type, actor, data });
const PR = "https://github.com/acme/website/pull/212";

/** L'exemple sans témoin, puis ces notes du témoin, sur la tête de la chaîne d'avant elles, scellé de nouveau. */
function withWitness(...notes: Obj[]): File {
  const file = JSON.parse(EXAMPLE) as File;
  const events = file.events.filter((e) => !(e.type === "note" && (e.data as Obj | null)?.kind === "witness")).map(bare)
    .map((e, i) => ({ ...e, seq: i + 1 }));
  const head = chain(events).at(-1) as ChainedEvent;
  for (const note of notes) {
    events.push({ seq: events.length + 1, at: "2026-11-24T14:00:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
      data: { kind: "witness", where: "github-pull-request", pullRequest: PR, root: head.hash, seq: head.seq, ...note } });
  }
  // Scellé avec ses notes, comme le serveur scelle chacune en l'écrivant : sans sceau, une note écrite qui tient dirait le
  // sien ôté (R159 de #552, y-b, que le vérificateur dit depuis le septième tour).
  const chained = chain(events);
  const root = String(chained.at(-1)?.hash);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  const id = `sha256:${createHash("sha256").update(spki).digest("hex")}`;
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: `taskforce-mission-${String((file.mission as Obj).id)}`, digest: { sha256: root.slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate: { format: "taskforce-evidence/1", mission: file.mission, root, seq: chained.length,
      sealedAt: "2026-11-24T14:00:01.000Z", key: { id, algorithm: "ed25519", publicKey: spki.toString("base64"), custody: "separate-machine", kept: true } } };
  const payload = Buffer.from(canonicalJson(statement as unknown as Json), "utf8");
  return { ...file, events: chained, root, seal: { payload: payload.toString("base64"), payloadType: PAYLOAD_TYPE,
    signatures: [{ keyid: id, sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), privateKey).toString("base64") }] } };
}

const FIRST = { written: false, retrying: true, reason: "GitHub can't be reached: nothing changed. Try again in a moment." };

describe("c-d : le vérificateur lit les deux notes du témoin", () => {
  // Les mots de la page depuis le sixième tour de #552 : ce que dit le dossier, la cause seule, et la pull request de la mission.
  it("un premier échec puis le témoin écrit : l'échec se dit comme tel, sans « No witness »", async () => {
    const verdict = await verifyEvidence(JSON.stringify(withWitness(FIRST, { written: true, comment: `${PR}#issuecomment-2` })));
    assert.equal(verdict.ok, true, verdict.message);
    assert.ok(verdict.message.includes("[--] This record says TaskForce could not write its witness at first: GitHub could not be reached; "
      + "it tried again."), verdict.message);
    assert.match(verdict.message, /\[--\] This record says TaskForce wrote its comment in the pull request https:\/\/github\.com\/acme\/website\/pull\/212: the head sha256:[0-9a-f]{64} \(event \d+\)\./);
    assert.doesNotMatch(verdict.message, /No witness/);
  });

  it("un premier échec seul : TaskForce reprend encore, le dossier le dit", async () => {
    const verdict = await verifyEvidence(JSON.stringify(withWitness(FIRST)), { now: () => new Date("2026-11-25T00:00:00.000Z") });
    assert.ok(verdict.message.includes(`[!!] This record says TaskForce has not written its comment in the pull request ${PR} yet: GitHub `
      + "could not be reached. It tries again until 2026-12-01T13:32:09.295Z."), verdict.message);
  });

  it("un premier échec puis l'abandon au bout de sept jours", async () => {
    const verdict = await verifyEvidence(JSON.stringify(withWitness(FIRST, { written: false, abandoned: true,
      reason: "TaskForce could not write it in the pull request within the seven days after the mission ended, and stopped trying" })));
    assert.match(verdict.message, /\[--\] This record says TaskForce could not write its witness at first: /);
    // Ce que dit le dossier, sans conclure : rien hors de cette TaskForce ne l'ancre (R159 de #552, relecture du dixième tour).
    assert.ok(verdict.message.includes(`[!!] This record says TaskForce could not write its comment in the pull request ${PR}, and stopped `
      + "trying on 2026-11-24T14:00:00.000Z.\n"), verdict.message);
    assert.ok(verdict.message.includes("[!!] Nothing outside this TaskForce anchors this record: this check cannot tell whether it was changed "
      + "after it was written."), verdict.message);
    assert.equal(verdict.ok, true, verdict.message);
  });

  it("une raison qui finit déjà par un point n'en prend pas un second", async () => {
    const verdict = await verifyEvidence(JSON.stringify(withWitness({ written: false, reason: "This mission has no pull request." })));
    assert.ok(verdict.message.includes(`[!!] This record says TaskForce did not write its comment in the pull request ${PR}: This mission has `
      + "no pull request.\n"), verdict.message);
    assert.doesNotMatch(verdict.message, /pull request\.\./);
  });
});
