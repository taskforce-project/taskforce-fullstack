import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canonicalJson, chain, type ChainedEvent, type EventInput, type Json } from "../src/harness/engine/rules-engine.js";
import { headerOf, pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le dixième tour de #552, dans le vérificateur (R159, relecture du neuvième tour). A : une chaîne d'avant la 1.18 se
 * reconnaît à une adresse qui n'est pas un identifiant opaque, pas au motif des courriels, que ne remplit pas une adresse sans
 * point dans son domaine.
 */

type Obj = Record<string, unknown>;
type File = Obj & { events: ChainedEvent[]; mission: Obj; seal?: Obj; root?: string };

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission.json", import.meta.url), "utf8");
const example = (): File => JSON.parse(EXAMPLE) as File;
const bare = ({ seq, at, type, actor, data }: ChainedEvent): EventInput => ({ seq, at, type, actor, data });
const run = (file: File, options: { key?: string; now?: () => Date } = {}) => verifyEvidence(JSON.stringify(file), options);
const SERVER = { kind: "server", id: "taskforce" };

interface Drawn { readonly id: string; readonly privateKey: KeyObject; readonly spki: Buffer }
function draw(): Drawn {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  return { id: `sha256:${createHash("sha256").update(spki).digest("hex")}`, privateKey, spki };
}

/** Ces événements, la chaîne refaite avec les seuls textes qu'elle nomme, puis un sceau neuf par cette clé ; `late` : tardif. */
function resealed(file: File, events: Array<ChainedEvent | EventInput>, options: { key?: Drawn; late?: boolean } = {}): { file: File; key: string } {
  const key = options.key ?? draw();
  const chained = chain(events.map((e, i) => ({ ...bare(e as ChainedEvent), seq: i + 1 })));
  const named = JSON.stringify(chained);
  file = { ...file, texts: Object.fromEntries(Object.entries((file.texts ?? {}) as Obj).filter(([hash]) => named.includes(hash))) };
  const root = String(chained.at(-1)?.hash);
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: `taskforce-mission-${String(file.mission.id)}`, digest: { sha256: root.slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate: { format: "taskforce-evidence/1", mission: file.mission, root, seq: chained.length,
      sealedAt: "2026-11-25T08:00:00.000Z", key: { id: key.id, algorithm: "ed25519", publicKey: key.spki.toString("base64"),
        custody: "separate-machine", kept: true }, ...(options.late ? { late: true } : {}) } };
  const payload = Buffer.from(canonicalJson(statement as unknown as Json), "utf8");
  return { key: key.id, file: { ...file, events: chained, root, seal: { payload: payload.toString("base64"), payloadType: PAYLOAD_TYPE,
    signatures: [{ keyid: key.id, sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), key.privateKey).toString("base64") }] } } };
}

/**
 * V1c et V1d : une chaîne écrite par `v1.9` à `v1.35`, déléguée par un compte dont le courriel n'a pas de point dans son
 * domaine, que `@Email` accepte à l'inscription ; son début sans `accountable`, une fin en échec, la note du sceau tardif, puis
 * le sceau tardif ; `gesture` : un geste APPLY de ce compte avant le sceau. L'en-tête est celui que la chaîne donne.
 */
function legacyChain(by: string, gesture: boolean): { file: File; key: string } {
  const events: EventInput[] = [
    { seq: 1, at: "2026-10-01T08:00:00.000Z", type: "mission.started", actor: SERVER,
      data: { issue: "WEB-12", requestedBy: by, agent: { kind: "claude-code", model: null }, rules: { version: 1, digest: `sha256:${"a".repeat(64)}` } } },
    { seq: 2, at: "2026-10-01T09:00:00.000Z", type: "mission.ended", actor: SERVER,
      data: { status: "FAILED", summary: null, resultUrl: null, error: "Runner lost" } },
    ...(gesture ? [{ seq: 3, at: "2026-10-01T10:00:00.000Z", type: "human.decision", actor: { kind: "person", id: by },
      data: { decision: "APPLY", reason: "Applied by hand." } }] : []),
    { seq: 0, at: "2026-11-25T08:00:00.000Z", type: "note", actor: SERVER, data: { kind: "late-seal", text: "TaskForce sealed this record "
      + "late, on 2026-11-25T08:00:00.000Z, after its mission had ended: the seal proves the chain as it was on that date, not what happened before." } },
  ];
  const chained = chain(events.map((e, i) => ({ ...e, seq: i + 1 })));
  const file: File = { format: "taskforce-evidence/1", mission: { id: 3, workspace: "acme", ...headerOf(chained).header }, events: chained,
    root: String(chained.at(-1)?.hash) };
  return resealed(file, chained, { late: true });
}

describe("dixième tour, A : une chaîne d'avant la 1.18 se reconnaît à une adresse qui n'est pas un identifiant opaque", () => {
  const accountable = "[KO] This record lacks what TaskForce always writes: the person accountable in its start (event 1). The record was "
    + "changed after it was written.";

  for (const [name, by, gesture] of [
    ["V1c, déléguée par admin@localhost", "admin@localhost", false],
    ["V1d, déléguée par admin@intranet, avec son geste APPLY", "admin@intranet", true],
  ] as const) {
    it(`${name} : rien ne tombe, sans clé comme avec la sienne`, async () => {
      const built = legacyChain(by, gesture);
      for (const options of [{}, { key: built.key }]) {
        const verdict = await run(built.file, options);
        assert.equal(verdict.ok, true, verdict.message);
        assert.doesNotMatch(verdict.message, /lacks what TaskForce always writes/);
      }
    });
  }

  it("accountable ôté d'un dossier récent, qui nomme ses personnes par un identifiant opaque : la commande échoue", async () => {
    const file = example();
    const once = chain(file.events.map((e) => bare(e.type === "mission.started"
      ? { ...e, data: Object.fromEntries(Object.entries(e.data as Obj).filter(([k]) => k !== "accountable")) as never } : e)));
    const head = once[22] as ChainedEvent;
    const built = resealed(file, once.map((e) => (e.type === "note" && (e.data as Obj).kind === "witness"
      ? { ...e, data: { ...(e.data as Obj), root: head.hash } as never } : e)));
    const verdict = await run(built.file, { key: built.key });
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(accountable), verdict.message);
  });
});
