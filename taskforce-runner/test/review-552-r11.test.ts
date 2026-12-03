import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canonicalJson, chain, type ChainedEvent, type EventInput, type Json } from "../src/harness/engine/rules-engine.js";
import { pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le onzième tour de #552, dans le vérificateur (R159, relecture du dixième tour). Le bloquant : sans note écrite, la ligne 4
 * concluait sur l'empreinte que le dossier se donne lui-même, et qui tient la clé réécrit le dossier et ôte ou change la note.
 * Décidé : dans ces variantes (pas de note, abandon, note non écrite, reprise passée), la vérification ne conclut plus, et le
 * dit. Et deux faibles : toute note qui porte une tête la confronte à la chaîne ; un dossier récent déguisé en dossier d'avant
 * la 1.18 reste récent.
 */

type Obj = Record<string, unknown>;
type File = Obj & { events: ChainedEvent[]; mission: Obj; seal?: Obj; root?: string };

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission.json", import.meta.url), "utf8");
const example = (): File => JSON.parse(EXAMPLE) as File;
const PR = "https://github.com/acme/website/pull/212";
const isWitness = (e: ChainedEvent): boolean => e.type === "note" && (e.data as Obj | null)?.kind === "witness";
const bare = ({ seq, at, type, actor, data }: ChainedEvent): EventInput => ({ seq, at, type, actor, data });
const run = (file: File, options: { key?: string; now?: () => Date } = {}) => verifyEvidence(JSON.stringify(file), options);
/** La consigne : son titre et ses lignes, qui ferment la sortie. */
const steps = (message: string): string[] => {
  const lines = message.split("\n");
  const start = lines.indexOf("[--] To check this record against GitHub:");
  return start < 0 ? [] : lines.slice(start);
};
/** Ce que la vérification dit, sans conclure, d'un dossier que rien n'ancre hors de cette TaskForce. */
const UNANCHORED = "[!!] Nothing outside this TaskForce anchors this record: this check cannot tell whether it was changed after it was written.";
/** Ce qui concluait : une ligne 4, ou ce que vaut un contrôle. */
const CONCLUDES = /this record was changed after it was written|This check holds against|^\[--\] 4\./m;
const REASON = "GitHub can't be reached: nothing changed. Try again in a moment.";
const GAVE_UP = "TaskForce could not write it in the pull request within the seven days after the mission ended, and stopped trying";

/** Ces événements, la chaîne refaite avec les seuls textes qu'elle nomme, puis un sceau neuf par une clé tirée ici. */
function resealed(file: File, events: Array<ChainedEvent | EventInput>): { file: File; key: string } {
  const chained = chain(events.map((e, i) => ({ ...bare(e as ChainedEvent), seq: i + 1 })));
  const named = JSON.stringify(chained);
  file = { ...file, texts: Object.fromEntries(Object.entries((file.texts ?? {}) as Obj).filter(([hash]) => named.includes(hash))) };
  const root = String(chained.at(-1)?.hash);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  const id = `sha256:${createHash("sha256").update(spki).digest("hex")}`;
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: `taskforce-mission-${String(file.mission.id)}`, digest: { sha256: root.slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate: { format: "taskforce-evidence/1", mission: file.mission, root, seq: chained.length,
      sealedAt: "2026-11-25T08:00:00.000Z", key: { id, algorithm: "ed25519", publicKey: spki.toString("base64"), custody: "separate-machine", kept: true } } };
  const payload = Buffer.from(canonicalJson(statement as unknown as Json), "utf8");
  return { key: id, file: { ...file, events: chained, root, seal: { payload: payload.toString("base64"), payloadType: PAYLOAD_TYPE,
    signatures: [{ keyid: id, sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), privateKey).toString("base64") }] } } };
}

/**
 * D1 à D5 de R159 : un événement d'avant la fin réécrit (le texte du trou, l'événement 15), la chaîne refaite, scellé par la
 * clé que tient le faussaire ; la note du témoin ôtée (`null`), ou remplacée par celle-ci, sur la tête 23 de la chaîne neuve,
 * ou sur celle d'avant (`keepRoot`).
 */
function rewrittenUnder(note: Obj | null, keepRoot = false): { file: File; key: string } {
  const file = example();
  const before = String(file.events[22]?.hash);
  const once = chain(file.events.map((e) => bare(e.seq === 15 ? { ...e, data: { ...(e.data as Obj), text: "Event 9 from the runner arrived late." } as never } : e)));
  const head = String(once[22]?.hash);
  return resealed(file, once.flatMap((e) => (!isWitness(e) ? [e] : note === null ? []
    : [{ ...e, data: { kind: "witness", where: "github-pull-request", pullRequest: PR, root: keepRoot ? before : head, seq: 23, ...note } as never }])));
}

describe("onzième tour, le bloquant : sans note écrite, la vérification ne conclut pas", () => {
  for (const [name, note, now] of [
    ["D1, la note ôtée", null, "2026-12-05T00:00:00.000Z"],
    ["D2, la note changée en abandon", { written: false, abandoned: true, reason: GAVE_UP }, "2026-12-05T00:00:00.000Z"],
    ["D3, la note changée en note non écrite", { written: false, reason: REASON }, "2026-12-05T00:00:00.000Z"],
    ["D4, la note changée en reprise, lue passé ses sept jours", { written: false, retrying: true, reason: REASON }, "2026-12-05T00:00:00.000Z"],
  ] as const) {
    it(`${name} : rien ne conclut, ni « holds against » ; « Nothing outside this TaskForce anchors this record »`, async () => {
      const { file, key } = rewrittenUnder(note);
      const verdict = await run(file, { key, now: () => new Date(now) });
      assert.equal(verdict.ok, true, verdict.message);
      assert.ok(verdict.message.includes(UNANCHORED), verdict.message);
      assert.doesNotMatch(verdict.message, CONCLUDES);
      assert.deepEqual(steps(verdict.message), [
        "[--] To check this record against GitHub:",
        `[--] 1. Open the pull request where this change landed. This record says it is ${PR}: check that it is the one you know.`,
        "[--] 2. This record names no comment of TaskForce there: nothing in this pull request anchors it.",
        "[--] 3. The seal holds for the key you passed.",
      ]);
    });
  }

  it("D5, une reprise dans ses sept jours : la consigne reste, et la prend (le commentaire montrerait une autre empreinte)", async () => {
    const { file, key } = rewrittenUnder({ written: false, retrying: true, reason: REASON });
    const verdict = await run(file, { key, now: () => new Date("2026-11-25T00:00:00.000Z") });
    assert.ok(!verdict.message.includes(UNANCHORED), verdict.message);
    assert.ok(steps(verdict.message).includes("[--] 4. If it shows another digest, or the command fails with that key, this record was changed "
      + "after it was written."), verdict.message);
    assert.ok(verdict.message.includes("[--] This check holds against anyone who cannot post from that GitHub account."), verdict.message);
  });

  it("une note écrite qui tient : rien ne change, la consigne conclut", async () => {
    const verdict = await run(example());
    assert.ok(!verdict.message.includes(UNANCHORED), verdict.message);
    assert.ok(steps(verdict.message).some((line) => line.startsWith("[--] 4. If no comment from that account shows this digest")), verdict.message);
  });
});

describe("onzième tour, faible 3 : toute note qui porte une tête la confronte à la chaîne", () => {
  for (const [name, note] of [
    ["D2, l'abandon", { written: false, abandoned: true, reason: GAVE_UP }],
    ["D3, la note non écrite", { written: false, reason: REASON }],
    ["D4, la reprise", { written: false, retrying: true, reason: REASON }],
  ] as const) {
    it(`${name}, la racine d'avant la réécriture gardée : la commande échoue`, async () => {
      const { file, key } = rewrittenUnder(note, true);
      const verdict = await run(file, { key, now: () => new Date("2026-12-05T00:00:00.000Z") });
      assert.equal(verdict.ok, false, verdict.message);
      assert.match(verdict.message, /\[KO\] Its witness note names event 23 with sha256:[0-9a-f]{12}\.\.\., which is not in this record/);
    });
  }

  it("une reprise qui nomme l'événement 3, puis la note écrite sur la fin : la commande échoue pour cette cause", async () => {
    const file = example();
    const third = String(file.events[2]?.hash);
    const events: Array<ChainedEvent | EventInput> = [];
    for (const e of file.events) {
      if (isWitness(e)) events.push({ ...bare(e), data: { kind: "witness", where: "github-pull-request", pullRequest: PR, root: third, seq: 3,
        written: false, retrying: true, reason: REASON } as never });
      events.push(e);
    }
    const built = resealed(file, events);
    const verdict = await run(built.file, { key: built.key });
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes("[KO] This record's witness note names event 3, where the mission had not ended: TaskForce writes its "
      + "witness once the mission has ended, so the record was changed after it was written."), verdict.message);
  });
});

describe("onzième tour, faible 2 : un dossier récent déguisé en dossier d'avant la 1.18 reste récent", () => {
  const lacks = "[KO] This record lacks what TaskForce always writes: the person accountable in its start (event 1). The record was changed "
    + "after it was written.";

  /**
   * A2 : `requestedBy` réécrit en adresse, `accountable` ôté, l'en-tête et la note qui suivent ; `strip` ôte aussi ces champs ;
   * `withoutWitness` ôte la note (A3).
   */
  function disguised(strip: readonly string[] = [], withoutWitness = false): { file: File; key: string } {
    const file = example();
    const once = chain(file.events.map((e) => bare(e.type !== "mission.started" ? e : { ...e, data: Object.fromEntries(Object.entries({
      ...(e.data as Obj), requestedBy: "ada@example.com" }).filter(([k]) => k !== "accountable" && !strip.includes(k))) as never })));
    const head = String(once[22]?.hash);
    const mission = { ...file.mission, requestedBy: "ada@example.com" };
    return resealed({ ...file, mission }, once.flatMap((e) => (!isWitness(e) ? [e] : withoutWitness ? []
      : [{ ...e, data: { ...(e.data as Obj), root: head } as never }])));
  }

  it("A2 : le début garde request, delegatedAt et origin : la commande échoue", async () => {
    const { file, key } = disguised();
    const verdict = await run(file, { key });
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(lacks), verdict.message);
  });

  it("A3 : le même, la note du témoin ôtée : la commande échoue", async () => {
    const { file, key } = disguised([], true);
    const verdict = await run(file, { key });
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(lacks), verdict.message);
  });

  it("A2b : sans request, delegatedAt, origin, mission ni workspace, le début garde project, taskforce et runnerFacts : la commande échoue", async () => {
    const { file, key } = disguised(["mission", "workspace", "request", "delegatedAt", "origin"]);
    const verdict = await run(file, { key });
    assert.equal(verdict.ok, false, verdict.message);
    assert.match(verdict.message, /This record lacks what TaskForce always writes: the person accountable in its start \(event 1\)/);
  });
});
