import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, it } from "node:test";

import { canonicalJson, chain, type ChainedEvent, type EventInput, type Json } from "../src/harness/engine/rules-engine.js";
import { headerOf, pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le douzième tour de #552, dans le vérificateur (R159, relecture du onzième tour) : une mission que la mise à jour de la 1.35
 * vers la 1.36 a trouvée en cours (SPAN). Son début est celui de la 1.35, sa fin celle qu'`end()` écrit en 1.36, `branch` et
 * `commits` compris : la fin ne disait donc pas qu'un dossier est récent, et la clause qui le croyait accusait un dossier sain.
 * Seul le début le dit.
 */

type Obj = Record<string, unknown>;
type File = Obj & { events: ChainedEvent[]; mission: Obj; seal?: Obj; root?: string };

const PR = "https://github.com/acme/website/pull/212";
const SERVER = { kind: "server", id: "taskforce" };
const run = (file: File, options: { key?: string } = {}) => verifyEvidence(JSON.stringify(file), options);

interface Drawn { readonly id: string; readonly privateKey: KeyObject; readonly spki: Buffer }
function draw(): Drawn {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  return { id: `sha256:${createHash("sha256").update(spki).digest("hex")}`, privateKey, spki };
}

/** Le dossier de ces événements chaînés, l'en-tête que la chaîne donne, scellé à sa tête par cette clé, comme à la fin. */
function sealed(events: readonly ChainedEvent[], key: Drawn): File {
  const mission = { id: 7, workspace: "acme", ...headerOf(events).header };
  const root = String(events.at(-1)?.hash);
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: "taskforce-mission-7", digest: { sha256: root.slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate: { format: "taskforce-evidence/1", mission, root, seq: events.length,
      sealedAt: "2026-11-22T09:00:01.000Z", key: { id: key.id, algorithm: "ed25519", publicKey: key.spki.toString("base64"),
        custody: "separate-machine", kept: true } } };
  const payload = Buffer.from(canonicalJson(statement as unknown as Json), "utf8");
  return { format: "taskforce-evidence/1", mission, events: [...events], root, seal: { payload: payload.toString("base64"), payloadType: PAYLOAD_TYPE,
    signatures: [{ keyid: key.id, sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), key.privateKey).toString("base64") }] } };
}

/**
 * SPAN1 à SPAN3 de R159, tirés du code de chaque version : le début qu'écrit le runner sous backend-v1.35.2 (`issue`,
 * `requestedBy` en adresse, `agent`, `rules`, `runner`), une note du runner, une approbation par cet acteur (un `who:` après la
 * mise à jour, une adresse avant), la fin qu'écrit `end()` sous backend-v1.36.0-rc1 (`branch` et `commits` compris), puis la
 * note écrite du témoin sur la fin, sauf sans témoin (`witness`), et le sceau de la fin.
 */
function span(approvedBy: string, witness = true): { file: File; key: string } {
  const key = draw();
  const inputs: EventInput[] = [
    { seq: 1, at: "2026-11-21T08:00:00.000Z", type: "mission.started", actor: SERVER, data: { issue: "WEB-7", requestedBy: "ada@example.com",
      agent: { kind: "claude-code", model: "sonnet" }, rules: { version: 1, digest: `sha256:${"a".repeat(64)}` }, runner: "tf-runner-ada" } },
    { seq: 2, at: "2026-11-21T08:01:00.000Z", type: "note", actor: { kind: "runner", id: "tf-runner-ada" }, data: { kind: "runner", head: "2".repeat(40) } },
    { seq: 3, at: "2026-11-21T08:02:00.000Z", type: "human.decision", actor: { kind: "person", id: approvedBy },
      data: { action: "web.search", approval: 1, decision: "ALLOWED" } },
    { seq: 4, at: "2026-11-22T09:00:00.000Z", type: "mission.ended", actor: SERVER,
      data: { status: "DONE", summary: null, resultUrl: PR, error: null, branch: "tf/web-7-fix-the-footer", commits: 1 } },
  ];
  const ended = chain(inputs);
  const end = ended.at(-1) as ChainedEvent;
  const events = !witness ? ended : chain([...inputs, { seq: 5, at: "2026-11-22T09:00:02.000Z", type: "note", actor: SERVER,
    data: { kind: "witness", where: "github-pull-request", pullRequest: PR, root: end.hash, seq: end.seq, key: key.id, pageLinked: false,
      pageLeftOut: "turned-off", written: true, comment: `${PR}#issuecomment-1` } }]);
  return { file: sealed(events, key), key: key.id };
}

describe("douzième tour : une mission à cheval sur la mise à jour vers la 1.36 n'est pas accusée", () => {
  for (const [name, approvedBy, witness] of [
    ["SPAN1, une approbation par un who: après la mise à jour", `who:${"5".repeat(32)}`, true],
    ["SPAN2, une approbation par une adresse avant elle", "ada@example.com", true],
    ["SPAN3, sans note du témoin", `who:${"5".repeat(32)}`, false],
  ] as const) {
    it(`${name} : rien ne tombe, avec la clé qui l'a scellé comme sans clé`, async () => {
      const { file, key } = span(approvedBy, witness);
      for (const options of [{}, { key }]) {
        const verdict = await run(file, options);
        assert.equal(verdict.ok, true, verdict.message);
        assert.doesNotMatch(verdict.message, /lacks what TaskForce always writes/);
      }
    });
  }
});
