import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canonicalJson, chain, type ChainedEvent, type EventInput, type Json } from "../src/harness/engine/rules-engine.js";
import { pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * R159 de #552, sixième tour : le vérificateur que la consigne de la page fait lancer suit la même règle qu'elle. Ce qui
 * vient d'un événement après la tête que le témoin ancre (sa note : sa clé, son lien ; une note de reprise ou d'abandon ;
 * l'absence de note) est ce que dit le dossier, jamais un fait de GitHub ; le seul chemin vers l'ancre est la pull request
 * que nomme la `mission.ended` sous cette tête. Les sondes du cinquième tour sur la page (T28, T29a à T29c), rejouées ici.
 */

type Obj = Record<string, unknown>;
type File = Obj & { events: ChainedEvent[]; mission: Obj; seal?: Obj; root?: string };

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission.json", import.meta.url), "utf8");
const example = (): File => JSON.parse(EXAMPLE) as File;
const PR = "https://github.com/acme/website/pull/212";
/** La clé que l'exploitant publie : celle qui a scellé l'exemple. */
const OPERATOR = String(((JSON.parse(Buffer.from(String(example().seal?.payload), "base64").toString("utf8")) as Obj).predicate as Obj
  & { key: Obj }).key.id);
const HEAD = example().events[22]?.hash ?? "";
const UNTIL = "2026-12-01T13:32:09.295Z";
const isWitness = (e: ChainedEvent): boolean => e.type === "note" && (e.data as Obj | null)?.kind === "witness";
const bare = ({ seq, at, type, actor, data }: ChainedEvent): EventInput => ({ seq, at, type, actor, data });

/** La chaîne refaite après une réécriture, puis un sceau neuf par une clé tirée ici, garde « separate-machine ». */
function resealed(file: File, events: ChainedEvent[]): File {
  const chained = chain(events.map((e, i) => ({ ...bare(e), seq: i + 1 })));
  const root = String(chained.at(-1)?.hash);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  const id = `sha256:${createHash("sha256").update(spki).digest("hex")}`;
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: `taskforce-mission-${String(file.mission.id)}`, digest: { sha256: root.slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate: { format: "taskforce-evidence/1", mission: file.mission, root, seq: chained.length,
      sealedAt: "2026-11-25T08:00:00.000Z", key: { id, algorithm: "ed25519", publicKey: spki.toString("base64"), custody: "separate-machine", kept: true } } };
  const payload = Buffer.from(canonicalJson(statement as unknown as Json), "utf8");
  return { ...file, events: chained, root, seal: { payload: payload.toString("base64"), payloadType: PAYLOAD_TYPE,
    signatures: [{ keyid: id, sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), privateKey).toString("base64") }] } };
}

/** L'exemple dont la note du témoin dit ceci, sur la tête 23, que rien ne change. */
function witnessNote(note: Obj): File {
  const file = example();
  return resealed(file, file.events.map((e) => (isWitness(e)
    ? { ...e, data: { kind: "witness", where: "github-pull-request", pullRequest: PR, root: HEAD, seq: 23, ...note } } : e)));
}

/** L'exemple sans pull request : sa fin n'en nomme pas, et sa note de témoin est celle-ci, ou rien. */
function withoutPullRequest(note: Obj | null): File {
  const file = example();
  const events = file.events.flatMap((e) => {
    if (isWitness(e)) return note ? [{ ...e, data: { kind: "witness", ...note } }] : [];
    return [e.type === "mission.ended" ? { ...e, data: { ...(e.data as Obj), resultUrl: null } } : e];
  });
  return resealed(file, events as ChainedEvent[]);
}

const run = (file: File, options: { key?: string; now?: () => Date } = {}) => verifyEvidence(JSON.stringify(file), options);

describe("sixième tour : le vérificateur dit ce que le dossier dit du témoin", () => {
  it("T28 : le lien de la note mène à une autre pull request, d'un autre numéro : la commande échoue, et la sortie ne donne aucun lien du faussaire", async () => {
    const file = example();
    const forged = resealed(file, file.events.map((e) => (isWitness(e)
      ? { ...e, data: { ...(e.data as Obj), comment: "https://github.com/attacker/mirror/pull/1#issuecomment-99" } } : e)));
    for (const options of [{}, { key: OPERATOR }]) {
      const verdict = await run(forged, options);
      assert.equal(verdict.ok, false, verdict.message);
      assert.ok(verdict.message.includes("[KO] The witness's link does not lead to this mission's pull request: the record was changed "
        + "after it was written."), verdict.message);
      assert.doesNotMatch(verdict.message, /attacker/);
    }
  });

  it("un témoin qui tient : ce que dit le dossier, jamais « ok » sur la seule foi de sa note, ni « Check that the comment there shows »", async () => {
    const verdict = await run(example());
    assert.equal(verdict.ok, true, verdict.message);
    // La pull request seule, jamais l'adresse du commentaire que donne la note (relecture du sixième tour, A1).
    assert.ok(verdict.message.includes(`[--] This record says TaskForce wrote its comment in the pull request ${PR}: the head ${HEAD} (event 23), `
      + `sealed by the key ${OPERATOR}.`), verdict.message);
    assert.doesNotMatch(verdict.message, /\[ok\] Witness|Check that the comment there shows/);
  });

  it("une note de témoin qui ne tient pas : les mots de la page", async () => {
    const verdict = await run(witnessNote({ written: true, comment: `${PR}#issuecomment-1`, root: `sha256:${"0".repeat(64)}` }));
    assert.equal(verdict.ok, false, verdict.message);
    assert.match(verdict.message, /\[KO\] Its witness note names event 23 with sha256:0{12}\.\.\., which is not in this record: the record was changed after it was written\./);
  });

  it("T29a : la note ôtée : le dossier n'en a pas, et la pull request de la mission dit s'il en avait une", async () => {
    const file = example();
    const verdict = await run(resealed(file, file.events.filter((e) => !isWitness(e))));
    // Avec l'empreinte de la fin que couvre le sceau de la fin (R159 de #552, relecture du septième tour, d-a).
    assert.ok(verdict.message.includes(`[!!] This record has no witness note: if a comment of TaskForce in the pull request ${PR} shows the digest `
      + `${HEAD} of event 23, this record was changed after it was written.`), verdict.message);
    assert.doesNotMatch(verdict.message, /No witness was written in the pull request|only the operator holds this chain/);
  });

  it("une note d'abandon : ce que dit le dossier, et ce que dirait le commentaire trouvé", async () => {
    const file = witnessNote({ written: false, abandoned: true,
      reason: "TaskForce could not write it in the pull request within the seven days after the mission ended, and stopped trying" });
    const at = file.events.find(isWitness)?.at ?? "";
    const verdict = await run(file);
    assert.ok(verdict.message.includes(`[!!] This record says TaskForce could not write its comment in the pull request ${PR}, and stopped trying `
      + `on ${at}: if a comment of TaskForce there shows the digest ${HEAD} of event 23, this record was changed after it was written.`), verdict.message);
    assert.doesNotMatch(verdict.message, /No witness/);
  });

  it("une note de reprise : dans les sept jours, elle reprend ; passés, le commentaire trouvé dit le dossier changé", async () => {
    const file = witnessNote({ written: false, retrying: true, reason: "GitHub can't be reached: nothing changed. Try again in a moment." });
    const soon = await run(file, { now: () => new Date("2026-11-25T00:00:00.000Z") });
    assert.ok(soon.message.includes(`[!!] This record says TaskForce has not written its comment in the pull request ${PR} yet: `
      + `GitHub could not be reached. It tries again until ${UNTIL}.`), soon.message);
    const late = await run(file, { now: () => new Date("2026-12-05T00:00:00.000Z") });
    assert.ok(late.message.includes(`[!!] This record says TaskForce could not write its comment in the pull request ${PR}: GitHub could not be `
      + `reached. It was to try again until ${UNTIL}, and the record has no later note: if a comment of TaskForce there shows the digest ${HEAD} of `
      + "event 23, this record was changed after it was written."), late.message);
    assert.doesNotMatch(late.message, /Try again in a moment|No witness/);
  });

  it("sans pull request : rien hors de cette TaskForce n'ancre le dossier, avec la note qu'écrit alors TaskForce ou sans", async () => {
    const noted = await run(withoutPullRequest({ written: false, reason: "This mission has no pull request." }));
    assert.ok(noted.message.includes("[!!] This record says TaskForce wrote no witness: This mission has no pull request. Nothing outside this "
      + "TaskForce anchors it."), noted.message);
    const bare = await run(withoutPullRequest(null));
    assert.ok(bare.message.includes("[--] This record names no pull request: nothing outside this TaskForce anchors it."), bare.message);
    assert.doesNotMatch(bare.message + noted.message, /only the operator holds this chain/);
  });
});

describe("sixième tour : la sortie finit par la consigne de la page, et le sceau renvoie à la bonne clé", () => {
  /** La consigne : son titre et ses lignes numérotées, qui ferment la sortie. */
  const steps = (message: string): string[] => {
    const lines = message.split("\n");
    const start = lines.indexOf("[--] To check this record against GitHub:");
    return start < 0 ? [] : lines.slice(start);
  };
  const open = `[--] 1. Open the pull request where this change landed. This record says it is ${PR}: check that it is the one you know.`;
  // Depuis la relecture du sixième tour (A1) : à quoi se reconnaît le commentaire de TaskForce, et ce que la preuve vaut.
  const holdsAgainst = "[--] This check holds against anyone who cannot post from that GitHub account.";

  it("un témoin qui tient, sans --key : la pull request, le commentaire et ce qu'il doit montrer, la commande, ce que dit une différence", async () => {
    const verdict = await run(example());
    assert.deepEqual(steps(verdict.message), [
      "[--] To check this record against GitHub:",
      open,
      "[--] 2. Find TaskForce's comment there: it comes from the GitHub account your team connected to TaskForce, GitHub does not show it as "
        + `edited, and it shows the digest ${HEAD} of event 23 and a key, which this record says is ${OPERATOR}. Any other comment does not count, `
        + "even if it looks the same.",
      "[--] 3. Run this check again with --key <the key that comment shows>.",
      "[--] 4. If no comment from that account shows this digest, or it shows another key, this record was changed after it was written.",
      holdsAgainst,
    ]);
  });

  it("avec --key : la ligne 3 dit si le sceau tient pour cette clé, et qu'il n'ancre le dossier que si le commentaire la montre", async () => {
    const holds = await run(example(), { key: OPERATOR });
    assert.equal(holds.ok, true, holds.message);
    assert.equal(steps(holds.message)[3], "[--] 3. The seal holds for the key you passed: it anchors this record only if that comment shows it.");
    const other = await run(example(), { key: `sha256:${"b".repeat(64)}` });
    assert.equal(other.ok, false, other.message);
    assert.equal(steps(other.message)[3], "[--] 3. The seal does not hold for the key you passed.");
  });

  it("T29a, sans note : la pull request, où un commentaire dirait le dossier changé, et la clé que publie l'exploitant", async () => {
    const file = example();
    const verdict = await run(resealed(file, file.events.filter((e) => !isWitness(e))));
    assert.deepEqual(steps(verdict.message), [
      "[--] To check this record against GitHub:",
      open,
      "[--] 2. Look for TaskForce's comment there, from the GitHub account your team connected to TaskForce: this record names none.",
      "[--] 3. To check the seal, run this check again with --key and the key the operator publishes.",
      `[--] 4. If a comment from that account shows the digest ${HEAD} of event 23, this record was changed after it was written.`,
      holdsAgainst,
    ]);
  });

  it("une reprise dans ses sept jours : le commentaire peut venir, et la consigne dit quoi en faire (B1 du septième tour)", async () => {
    const file = witnessNote({ written: false, retrying: true, reason: "GitHub can't be reached: nothing changed. Try again in a moment." });
    const verdict = await run(file, { now: () => new Date("2026-11-25T00:00:00.000Z") });
    assert.deepEqual(steps(verdict.message), [
      "[--] To check this record against GitHub:",
      open,
      "[--] 2. Look for TaskForce's comment there: this record says TaskForce has not written it yet. If it is there, it comes from the GitHub "
        + `account your team connected to TaskForce, GitHub does not show it as edited, and it shows the digest ${HEAD} of event 23 and a key.`,
      "[--] 3. Run this check again with --key <the key that comment shows>.",
      "[--] 4. If it shows another digest, or the command fails with that key, this record was changed after it was written.",
      holdsAgainst,
    ]);
  });

  it("sans pull request, ou sur un dossier changé (T28) : pas de consigne", async () => {
    assert.deepEqual(steps((await run(withoutPullRequest(null))).message), []);
    const file = example();
    const forged = resealed(file, file.events.map((e) => (isWitness(e)
      ? { ...e, data: { ...(e.data as Obj), comment: "https://github.com/attacker/mirror/pull/1#issuecomment-99" } } : e)));
    assert.deepEqual(steps((await run(forged)).message), []);
  });

  it("le sceau sans --key renvoie à la clé que montre le commentaire de TaskForce dans la pull request ; sans pull request, à celle que publie l'exploitant", async () => {
    const witnessed = await run(example());
    assert.match(witnessed.message, /^Every hash holds: .* Signed by a key the file carries itself: anyone can make this seal\. Check it with --key and the key that TaskForce's comment in its pull request shows\./);
    assert.ok(witnessed.message.includes(`anyone can make such a seal. Check it against the key that TaskForce's comment in the pull request ${PR} shows.`),
      witnessed.message);
    const alone = await run(withoutPullRequest(null));
    assert.match(alone.message, /^Every hash holds: .* Signed by a key the file carries itself: anyone can make this seal\. Check it with --key and the key the operator publishes\./);
    assert.ok(alone.message.includes("anyone can make such a seal. Check it against the key the operator publishes: npm run verify -- <file> --key "
      + "<the key the operator publishes>."), alone.message);
  });

  it("une pull request, mais aucun commentaire que le dossier nomme (T29a) : le sceau renvoie à la clé que publie l'exploitant, comme la ligne 3", async () => {
    const file = example();
    const verdict = await run(resealed(file, file.events.filter((e) => !isWitness(e))));
    assert.match(verdict.message, /^Every hash holds: .* Check it with --key and the key the operator publishes\./);
    assert.ok(verdict.message.includes("anyone can make such a seal. Check it against the key the operator publishes: npm run verify -- <file> "
      + "--key <the key the operator publishes>."), verdict.message);
    assert.doesNotMatch(verdict.message, /the key that TaskForce's comment/);
  });
});
