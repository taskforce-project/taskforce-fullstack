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

const PR = "https://github.com/acme/website/pull/212";
const COMMENT = `${PR}#issuecomment-1`;
/** Pourquoi le témoin manque quand GitHub n'a pas dit s'il a écrit le commentaire (`MissionWitness.UNANSWERED`). */
const UNANSWERED = "GitHub did not say whether it wrote the comment (no answer in time, or an error on its side): TaskForce looks for it "
  + "before trying again";

/** Un pas après la fin : la décision APPLY de l'exemple, ou une note du témoin sur cette tête (la fin, la décision, ou ce numéro). */
type Step = "apply" | { readonly head: "end" | "apply" | number; readonly retry?: boolean; readonly note?: Obj };

/**
 * Les sondes du dixième tour (B, C) : l'exemple jusqu'à sa fin, la tête 23, puis ces pas, dans l'ordre. Chaque note nomme sa
 * tête, son empreinte dans la chaîne, et la clé tirée ici, qui scelle le tout : la note écrite, son commentaire ; la note de
 * reprise, un envoi resté sans réponse.
 */
function afterEnd(steps: readonly Step[]): { file: File; key: string } {
  const key = draw();
  const file = example();
  const apply = file.events.find((e) => e.type === "human.decision" && (e.data as Obj | null)?.decision === "APPLY") as ChainedEvent;
  let events = chain(file.events.filter((e) => e.seq <= 23).map(bare));
  let applied = 0;
  for (const step of steps) {
    if (step === "apply") {
      events = chain([...events.map(bare), { ...bare(apply), seq: events.length + 1 }]);
      applied = events.length;
      continue;
    }
    const seq = step.head === "end" ? 23 : step.head === "apply" ? applied : step.head;
    const data = { kind: "witness", where: "github-pull-request", pullRequest: PR, root: events[seq - 1]?.hash, seq, key: key.id, pageLinked: true,
      ...(step.retry ? { written: false, retrying: true, reason: UNANSWERED } : { written: true, comment: COMMENT }), ...step.note };
    events = chain([...events.map(bare), { seq: events.length + 1, at: "2026-11-24T13:40:00.000Z", type: "note", actor: SERVER, data: data as never }]);
  }
  return resealed(file, events, { key });
}

describe("dixième tour, B : des notes écrites qui s'accordent ne lèvent rien ; qui se contredisent, l'alerte", () => {
  const twoWritten = "[KO] This record has more than one written witness note: TaskForce writes one at most, so the record was changed after "
    + "it was written.";
  const afterWritten = "[KO] This record has a witness note after the written one: TaskForce writes none after it, so the record was changed "
    + "after it was written.";

  for (const [name, steps] of [
    ["RACE1, la note du passage puis la même, de la tâche de fin retardée", [{ head: "end" }, { head: "end" }, "apply"]],
    ["RACE1b, la décision scellée entre les deux", [{ head: "end" }, "apply", { head: "end" }]],
    ["RACE2, la décision scellée avant le passage, sa note sur la tête 24, puis la note retardée sur la tête 23", ["apply", { head: "apply" }, { head: "end" }]],
  ] as const) {
    it(`${name} : rien ne tombe, sans clé comme avec la clé qui scelle`, async () => {
      const built = afterEnd(steps);
      for (const options of [{}, { key: built.key }]) {
        const verdict = await run(built.file, options);
        assert.equal(verdict.ok, true, verdict.message);
        assert.doesNotMatch(verdict.message, /witness note/);
      }
    });
  }

  for (const [name, note] of [
    ["une autre clé, le même commentaire", { key: draw().id }],
    ["un autre commentaire, la même clé", { comment: `${PR}#issuecomment-2` }],
    ["W2a, un sosie de la vraie pull request, d'une autre clé", { comment: `${PR}#issuecomment-987654321`, key: draw().id }],
    ["une autre pull request, le même numéro de commentaire", { pullRequest: "https://github.com/acme/website/pull/7" }],
  ] as const) {
    it(`${name} : la commande échoue, même avec la clé qui scelle`, async () => {
      const built = afterEnd([{ head: "end" }, "apply", { head: "end", note }]);
      const verdict = await run(built.file, { key: built.key });
      assert.equal(verdict.ok, false, verdict.message);
      assert.ok(verdict.message.includes(twoWritten), verdict.message);
    });
  }

  it("deux notes qui s'accordent, puis une note de reprise : l'alerte d'une note après la note écrite", async () => {
    const built = afterEnd([{ head: "end" }, { head: "end" }, "apply", { head: "apply", retry: true }]);
    const verdict = await run(built.file, { key: built.key });
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(afterWritten), verdict.message);
    assert.ok(!verdict.message.includes(twoWritten), verdict.message);
  });

  it("deux notes qui s'accordent, la première sur un événement d'avant la fin : la commande échoue pour cette cause", async () => {
    const built = afterEnd([{ head: 22 }, "apply", { head: "end" }]);
    const verdict = await run(built.file, { key: built.key });
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes("[KO] This record's witness note names event 22, where the mission had not ended: TaskForce writes its "
      + "witness once the mission has ended, so the record was changed after it was written."), verdict.message);
    assert.ok(!verdict.message.includes(twoWritten), verdict.message);
  });
});

/** La consigne : son titre et ses lignes, qui ferment la sortie. */
const steps = (message: string): string[] => {
  const lines = message.split("\n");
  const start = lines.indexOf("[--] To check this record against GitHub:");
  return start < 0 ? [] : lines.slice(start);
};
/** La tête à cet événement, comme la consigne la donne : l'empreinte que la chaîne lui donne. */
const headAt = (file: File, seq: number): string => `${String(file.events[seq - 1]?.hash)} of event ${seq}`;
/** Pourquoi le témoin manque, ses sept jours passés (`MissionWitness.GAVE_UP`). */
const GAVE_UP = "TaskForce could not write it in the pull request within the seven days after the mission ended, and stopped trying";

describe("dixième tour, C : la consigne donne chaque tête que nomment les notes du témoin, reprises comprises", () => {
  const find = (heads: string, key: string) => "[--] 2. Find TaskForce's comment there: it comes from the GitHub account your team connected to "
    + `TaskForce, GitHub does not show it as edited, and it shows the digest ${heads} and a key, which this record says is ${key}. Any other `
    + "comment does not count, even if it looks the same.";
  const changedOne = "[--] 4. If no comment from that account shows this digest, or it shows another key, this record was changed after it "
    + "was written.";
  const changedMany = "[--] 4. If no comment from that account shows one of these digests, or it shows another key, this record was changed "
    + "after it was written.";

  it("RACE2 : la ligne 2 donne les têtes 23 et 24, la ligne 4 l'une d'elles", async () => {
    const { file, key } = afterEnd(["apply", { head: "apply" }, { head: "end" }]);
    const said = steps((await run(file)).message);
    assert.ok(said.includes(find(`${headAt(file, 23)} or ${headAt(file, 24)}`, key)), said.join("\n"));
    assert.ok(said.includes(changedMany), said.join("\n"));
  });

  it("le cas C, une reprise sur la tête 23 puis la note écrite sur la décision, 25 : la ligne 2 donne 23 et 25", async () => {
    const { file, key } = afterEnd([{ head: "end", retry: true }, "apply", { head: "apply" }]);
    const verdict = await run(file, { key });
    assert.equal(verdict.ok, true, verdict.message);
    const said = steps(verdict.message);
    assert.ok(said.includes(find(`${headAt(file, 23)} or ${headAt(file, 25)}`, key)), said.join("\n"));
    assert.ok(said.includes(changedMany), said.join("\n"));
  });

  it("RACE1 : une seule tête, les mots ne changent pas", async () => {
    const { file, key } = afterEnd([{ head: "end" }, { head: "end" }, "apply"]);
    const said = steps((await run(file)).message);
    assert.ok(said.includes(find(headAt(file, 23), key)), said.join("\n"));
    assert.ok(said.includes(changedOne), said.join("\n"));
  });

  it("V11, une reprise sur 23, puis l'abandon sur la décision, 25 : sans note écrite, rien ne conclut (onzième tour)", async () => {
    const { file } = afterEnd([{ head: "end", retry: true }, "apply", { head: "apply", retry: true,
      note: { retrying: false, abandoned: true, reason: GAVE_UP } }]);
    const verdict = await run(file);
    assert.equal(verdict.ok, true, verdict.message);
    assert.ok(verdict.message.includes(`[!!] This record says TaskForce could not write its comment in the pull request ${PR}, and stopped trying `
      + `on ${String(file.events[25]?.at)}.\n`), verdict.message);
    assert.ok(verdict.message.includes("[!!] Nothing outside this TaskForce anchors this record: this check cannot tell whether it was changed "
      + "after it was written."), verdict.message);
    assert.doesNotMatch(verdict.message, /this record was changed after it was written|This check holds against|^\[--\] 4\./m);
  });

  it("deux notes de reprise, sur 23 puis sur la décision, pendant les sept jours : la ligne 2 donne 23 et 25", async () => {
    const { file } = afterEnd([{ head: "end", retry: true }, "apply", { head: "apply", retry: true }]);
    const said = steps((await run(file, { now: () => new Date("2026-11-25T08:00:00.000Z") })).message);
    assert.ok(said.includes("[--] 2. Look for TaskForce's comment there: this record says TaskForce has not written it yet. If it is there, it comes "
      + "from the GitHub account your team connected to TaskForce, GitHub does not show it as edited, and it shows the digest "
      + `${headAt(file, 23)} or ${headAt(file, 25)} and a key.`), said.join("\n"));
    assert.ok(said.includes("[--] 4. If it shows none of these digests, or the command fails with that key, this record was changed after it was "
      + "written."), said.join("\n"));
  });
});
