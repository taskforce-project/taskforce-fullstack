import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canonicalJson, chain, type ChainedEvent, type EventInput, type Json } from "../src/harness/engine/rules-engine.js";
import { pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le neuvième tour de #552, dans le vérificateur : ce que le serveur écrit toujours est exigé. Un dossier scellé à qui il
 * manque un événement ou un champ que le serveur écrit toujours a été changé ; les seules exceptions sont les formes saines
 * connues (d'avant la 1.18, ouvert à la décision, les notes du témoin de `dev` sans clé).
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

/**
 * Ces événements, la chaîne refaite avec les seuls textes qu'elle nomme, puis un sceau neuf par une clé tirée ici ; `late` :
 * un sceau tardif.
 */
function resealed(file: File, events: Array<ChainedEvent | EventInput>, options: { late?: boolean } = {}): { file: File; key: string } {
  const chained = chain(events.map((e, i) => ({ ...bare(e as ChainedEvent), seq: i + 1 })));
  const named = JSON.stringify(chained);
  file = { ...file, texts: Object.fromEntries(Object.entries((file.texts ?? {}) as Obj).filter(([hash]) => named.includes(hash))) };
  const root = String(chained.at(-1)?.hash);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  const id = `sha256:${createHash("sha256").update(spki).digest("hex")}`;
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: `taskforce-mission-${String(file.mission.id)}`, digest: { sha256: root.slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate: { format: "taskforce-evidence/1", mission: file.mission, root, seq: chained.length,
      sealedAt: "2026-11-25T08:00:00.000Z", key: { id, algorithm: "ed25519", publicKey: spki.toString("base64"), custody: "separate-machine", kept: true },
      ...(options.late ? { late: true } : {}) } };
  const payload = Buffer.from(canonicalJson(statement as unknown as Json), "utf8");
  return { key: id, file: { ...file, events: chained, root, seal: { payload: payload.toString("base64"), payloadType: PAYLOAD_TYPE,
    signatures: [{ keyid: id, sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), privateKey).toString("base64") }] } } };
}

/** R2, R2b : la note écrite remplacée par une note de reprise sans sa tête ; `laterEndAt`, une fin ajoutée sur la même PR. */
function headlessRetry(laterEndAt?: string): { file: File; key: string } {
  const file = example();
  const end = file.events.find((e) => e.type === "mission.ended") as ChainedEvent;
  const events: Array<ChainedEvent | EventInput> = file.events.map((e) => (isWitness(e) ? { ...e, data: { kind: "witness", where: "github-pull-request",
    pullRequest: PR, written: false, retrying: true, reason: "GitHub can't be reached: nothing changed. Try again in a moment." } as never } : e));
  if (laterEndAt) events.push({ ...bare(end), seq: events.length + 1, at: laterEndAt });
  return resealed(file, events);
}

describe("neuvième tour, B1-bis : une note du témoin sur une pull request, sans sa tête", () => {
  const headless = "[KO] This record's witness note names a pull request but no head in this record: TaskForce writes the head with every such "
    + "note, so the record was changed after it was written.";
  for (const [name, built, now] of [
    ["R2, une fin ajoutée le 01/12, lu le 05/12", headlessRetry("2026-12-01T00:00:00.000Z"), "2026-12-05T00:00:00.000Z"],
    ["R2b, lu le 24/11", headlessRetry(), "2026-11-24T20:00:00.000Z"],
  ] as const) {
    it(`${name} : la commande échoue, sans fenêtre ni consigne, avec la clé du faussaire comme sans clé`, async () => {
      for (const options of [{}, { key: built.key }]) {
        const verdict = await run(built.file, { ...options, now: () => new Date(now) });
        assert.equal(verdict.ok, false, verdict.message);
        assert.ok(verdict.message.includes(headless), verdict.message);
        assert.doesNotMatch(verdict.message, /tries again until/);
        assert.deepEqual(steps(verdict.message), []);
      }
    });
  }

  it("la note d'une mission sans pull request, que le serveur écrit sans tête : rien ne tombe", async () => {
    const file = example();
    const built = resealed(file, file.events.map((e) => (e.type === "mission.ended" ? { ...e, data: { ...(e.data as Obj), resultUrl: null } as never }
      : isWitness(e) ? { ...e, data: { kind: "witness", written: false, reason: "This mission has no pull request." } as never } : e)));
    const verdict = await run(built.file, { key: built.key });
    assert.equal(verdict.ok, true, verdict.message);
  });
});

const isApply = (e: ChainedEvent): boolean => e.type === "human.decision" && (e.data as Obj | null)?.decision === "APPLY";
const isPerson = (e: ChainedEvent): boolean => e.type === "note" && (e.data as Obj | null)?.kind === "person";

describe("neuvième tour, c-d-bis : une fin ôtée avec le début ou la décision ; ce que le serveur écrit toujours est exigé", () => {
  const removed = "[KO] This record has a decision on the mission's result and no end of the mission: TaskForce writes the end before any such "
    + "decision, so the record was changed after it was written.";
  const sealedWithoutEnd = "[KO] This record carries the seal TaskForce puts at the end of a mission, and no end of the mission: the record was "
    + "changed after it was written.";
  const noStart = "[KO] This record has no start of the mission: TaskForce writes it first, so the record was changed after it was written.";

  it("H3b : la fin, le début et la note ôtés : la commande échoue, sans la ligne d'un dossier ouvert à la décision", async () => {
    const file = example();
    const built = resealed(file, file.events.filter((e) => e.type !== "mission.ended" && e.type !== "mission.started" && !isWitness(e)));
    for (const options of [{}, { key: built.key }]) {
      const verdict = await run(built.file, options);
      assert.equal(verdict.ok, false, verdict.message);
      assert.ok(verdict.message.includes(removed) && verdict.message.includes(noStart), verdict.message);
      assert.doesNotMatch(verdict.message, /only decisions made after it ended/);
    }
  });

  it("H5 : la fin, la note et la décision finale ôtées : la commande échoue", async () => {
    const file = example();
    const built = resealed(file, file.events.filter((e) => e.type !== "mission.ended" && !isWitness(e) && !isApply(e)));
    const verdict = await run(built.file, { key: built.key });
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(sealedWithoutEnd), verdict.message);
  });

  it("H4 : le début ôté seul, la note qui suit la tête neuve : la commande échoue", async () => {
    const file = example();
    const once = chain(file.events.filter((e) => e.type !== "mission.started").map((e, i) => ({ ...bare(e), seq: i + 1 })));
    const end = once.find((e) => e.type === "mission.ended") as ChainedEvent;
    const built = resealed(file, once.map((e) => (isWitness(e) ? { ...e, data: { ...(e.data as Obj), seq: end.seq, root: end.hash } as never } : e)));
    const verdict = await run(built.file, { key: built.key });
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(noStart), verdict.message);
  });

  it("H3d : un dossier ouvert à la décision, scellé tard : rien ne tombe, et la ligne neutre", async () => {
    const file = example();
    const late = { seq: 0, at: "2026-11-25T08:00:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
      data: { kind: "late-seal", text: "TaskForce sealed this record late, on 2026-11-25T08:00:00.000Z, after its mission had ended: the seal proves "
        + "the chain as it was on that date, not what happened before." } } as unknown as EventInput;
    const built = resealed(file, [...file.events.filter((e) => isPerson(e) || isApply(e)), late], { late: true });
    const verdict = await run(built.file, { key: built.key });
    assert.equal(verdict.ok, true, verdict.message);
    assert.ok(verdict.message.includes("[--] This record holds no start or end of the mission, only decisions made after it ended: TaskForce "
      + "opens a record this way for a mission it kept no record of while it ran."), verdict.message);
  });
});

/** Ce champ ôté du début ou de la fin, la chaîne refaite, la note du témoin qui suit la tête neuve ; re-signé. */
function fieldRemoved(type: string, field: string): { file: File; key: string } {
  const file = example();
  const once = chain(file.events.map((e) => bare(e.type === type
    ? { ...e, data: Object.fromEntries(Object.entries(e.data as Obj).filter(([k]) => k !== field)) as never } : e)));
  const head = once[22] as ChainedEvent;
  return resealed(file, once.map((e) => (isWitness(e) ? { ...e, data: { ...(e.data as Obj), root: head.hash } as never } : e)));
}

describe("neuvième tour, l'audit : ce que le serveur écrit toujours dans le début et la fin est exigé", () => {
  const lacks = (what: string) => `[KO] This record lacks what TaskForce always writes: ${what}. The record was changed after it was written.`;
  for (const [type, field, what] of [
    ["mission.started", "accountable", "the person accountable in its start (event 1)"],
    ["mission.started", "mission", "the mission's number in its start (event 1)"],
    ["mission.started", "workspace", "the workspace in its start (event 1)"],
    ["mission.ended", "status", "the status of its end (event 23)"],
    ["mission.started", "requestedBy", "who delegated the mission, in its start (event 1)"],
    ["mission.started", "origin", "where the mission came from, in its start (event 1)"],
    ["mission.ended", "summary", "the summary in its end (event 23)"],
    ["mission.ended", "branch", "the branch in its end (event 23)"],
  ] as const) {
    it(`${type} sans ${field} : la commande échoue`, async () => {
      const built = fieldRemoved(type, field);
      const verdict = await run(built.file, { key: built.key });
      assert.equal(verdict.ok, false, verdict.message);
      assert.ok(verdict.message.includes(lacks(what)), verdict.message);
    });
  }

  it("l'exemple : rien ne manque", async () => {
    const verdict = await run(example());
    assert.doesNotMatch(verdict.message, /lacks what TaskForce always writes/);
  });
});

describe("neuvième tour, d-a, revu au dixième : sans note écrite, la vérification ne conclut pas", () => {
  // d-a concluait sur l'empreinte que le dossier se donne : qui tient la clé réécrit le dossier et ôte la note (R159 de #552,
  // relecture du dixième tour, le bloquant). Plus de ligne 4, ni de ce que vaut un contrôle qui n'existe pas.
  const unanchored = "[!!] Nothing outside this TaskForce anchors this record: this check cannot tell whether it was changed after it was written.";
  const noComment = "[--] 2. This record names no comment of TaskForce there: nothing in this pull request anchors it.";

  it("T29a : la note du témoin ôtée : rien ne l'ancre, et la consigne le dit", async () => {
    const file = example();
    const built = resealed(file, file.events.filter((e) => !isWitness(e)));
    const verdict = await run(built.file);
    assert.equal(verdict.ok, true, verdict.message);
    assert.ok(verdict.message.includes("[!!] This record has no witness note.\n") && verdict.message.includes(unanchored), verdict.message);
    assert.ok(steps(verdict.message).includes(noComment), verdict.message);
    assert.doesNotMatch(verdict.message, /this record was changed after it was written|This check holds against|^\[--\] 4\./m);
  });

  it("T29b : une note d'abandon : rien ne l'ancre non plus", async () => {
    const file = example();
    const head = String(file.events[22]?.hash);
    const built = resealed(file, file.events.map((e) => (isWitness(e) ? { ...e, data: { kind: "witness", where: "github-pull-request", pullRequest: PR,
      root: head, seq: 23, written: false, abandoned: true,
      reason: "TaskForce could not write it in the pull request within the seven days after the mission ended, and stopped trying" } as never } : e)));
    const at = built.file.events.find(isWitness)?.at ?? "";
    const verdict = await run(built.file);
    assert.ok(verdict.message.includes(`[!!] This record says TaskForce could not write its comment in the pull request ${PR}, and stopped trying `
      + `on ${at}.\n`) && verdict.message.includes(unanchored), verdict.message);
    assert.ok(steps(verdict.message).includes(noComment), verdict.message);
    assert.doesNotMatch(verdict.message, /this record was changed after it was written|This check holds against|^\[--\] 4\./m);
  });
});
