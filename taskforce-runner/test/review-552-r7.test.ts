import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canonicalJson, chain, type ChainedEvent, type EventInput, type Json } from "../src/harness/engine/rules-engine.js";
import { pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * R159 de #552, relecture du sixième tour : ce que le vérificateur dit des sondes de la page, rejouées ici sur l'exemple du
 * contrat. A1 : le lien de la note peut viser n'importe quel commentaire de la vraie pull request, et un sosie que n'importe
 * quel compte y poste passait pour le témoin ; le vérificateur ne désigne donc jamais un commentaire, et sa consigne dit à
 * quoi se reconnaît celui de TaskForce, par ce que seul GitHub montre.
 */

type Obj = Record<string, unknown>;
type File = Obj & { events: ChainedEvent[]; mission: Obj; seal?: Obj; root?: string };

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission.json", import.meta.url), "utf8");
const example = (): File => JSON.parse(EXAMPLE) as File;
const PR = "https://github.com/acme/website/pull/212";
const SOSIE = `${PR}#issuecomment-987654321`;
/** La tête de l'exemple, l'empreinte que montre son commentaire (d-a du neuvième tour). */
const HEAD23 = String(example().events[22]?.hash);
/** La clé que montre le vrai commentaire : celle qui a scellé l'exemple. */
const REAL = String(((JSON.parse(Buffer.from(String(example().seal?.payload), "base64").toString("utf8")) as Obj).predicate as Obj
  & { key: Obj }).key.id);
const isWitness = (e: ChainedEvent): boolean => e.type === "note" && (e.data as Obj | null)?.kind === "witness";
const isApply = (e: ChainedEvent): boolean => e.type === "human.decision" && (e.data as Obj | null)?.decision === "APPLY";
const bare = ({ seq, at, type, actor, data }: ChainedEvent): EventInput => ({ seq, at, type, actor, data });

interface Drawn { readonly id: string; readonly privateKey: KeyObject; readonly spki: Buffer }
function draw(): Drawn {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  return { id: `sha256:${createHash("sha256").update(spki).digest("hex")}`, privateKey, spki };
}

/** La chaîne refaite après une réécriture, puis un sceau neuf par cette clé, que l'instance liste. */
function resealed(file: File, events: Array<ChainedEvent | EventInput>, key: Drawn = draw()): { file: File; key: string } {
  const chained = chain(events.map((e, i) => ({ ...bare(e as ChainedEvent), seq: i + 1 })));
  const root = String(chained.at(-1)?.hash);
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: `taskforce-mission-${String(file.mission.id)}`, digest: { sha256: root.slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate: { format: "taskforce-evidence/1", mission: file.mission, root, seq: chained.length,
      sealedAt: "2026-11-25T08:00:00.000Z", key: { id: key.id, algorithm: "ed25519", publicKey: key.spki.toString("base64"),
        custody: "separate-machine", kept: true } } };
  const payload = Buffer.from(canonicalJson(statement as unknown as Json), "utf8");
  return { key: key.id, file: { ...file, events: chained, root, seal: { payload: payload.toString("base64"), payloadType: PAYLOAD_TYPE,
    signatures: [{ keyid: key.id, sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), key.privateKey).toString("base64") }] } } };
}

/** L20 : la note vers ce commentaire de la vraie pull request, la clé du faussaire, la décision finale réécrite. */
function linkedTo(comment: string): { file: File; key: string } {
  const forger = draw();
  const file = example();
  return resealed(file, file.events.map((e) => (isWitness(e) ? { ...e, data: { ...(e.data as Obj), key: forger.id, comment } }
    : isApply(e) ? { ...e, data: { ...(e.data as Obj), reason: "Approved by the security team." } } : e)) as ChainedEvent[], forger);
}

/** W2a : une seconde note de témoin, après la décision finale, la vraie gardée. */
function added(note: Obj, forgerKey = false): { file: File; key: string } {
  const forger = draw();
  const file = example();
  const extra = { seq: file.events.length + 1, at: "2026-11-26T09:00:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
    data: { kind: "witness", where: "github-pull-request", pullRequest: PR, root: file.events[22]?.hash, seq: 23,
      ...(forgerKey ? { key: forger.id } : {}), ...note } } as unknown as EventInput;
  return resealed(file, [...file.events, extra], forger);
}

/** L20b : la tête réécrite sous la même pull request (le texte du trou), la note qui la suit, et ceci. */
function headRewritten(note: Obj): { file: File; key: string } {
  const forger = draw();
  const file = example();
  const once = chain(file.events.map((e) => bare(e.seq === 15 ? { ...e, data: { ...(e.data as Obj), text: "Event 9 from the runner arrived late." } } : e)));
  const head = once[22]?.hash;
  return resealed(file, once.map((e) => (isWitness(e) ? { ...e, data: { ...(e.data as Obj), root: head, key: forger.id, ...note } } : e)), forger);
}

const run = (file: File, options: { key?: string; now?: () => Date } = {}) => verifyEvidence(JSON.stringify(file), options);
const comments = (text: string): string[] => text.match(/#issuecomment-\d+/g) ?? [];
/** La consigne : son titre et ses lignes, qui ferment la sortie. */
const steps = (message: string): string[] => {
  const lines = message.split("\n");
  const start = lines.indexOf("[--] To check this record against GitHub:");
  return start < 0 ? [] : lines.slice(start);
};

describe("septième tour, A1 : le vérificateur ne désigne jamais un commentaire", () => {
  for (const [name, build] of [
    ["L20", () => linkedTo(SOSIE)],
    ["W2a", () => added({ written: true, comment: SOSIE }, true)],
    ["L20b", () => headRewritten({ comment: SOSIE })],
    ["l'exemple", () => ({ file: example(), key: REAL })],
  ] as const) {
    it(`${name} : aucune adresse de commentaire dans la sortie, sans --key, avec la vraie clé ou celle du faussaire`, async () => {
      const { file, key } = build();
      for (const options of [{}, { key: REAL }, { key }]) {
        const verdict = await run(file, options);
        assert.deepEqual(comments(verdict.message), [], verdict.message);
      }
    });
  }

  it("L20b : la ligne du témoin dit ce que dit le dossier ; la consigne dit à quoi se reconnaît le commentaire, et ce que vaut la preuve", async () => {
    const { file, key } = headRewritten({ comment: SOSIE });
    const head = file.events[22]?.hash;
    const verdict = await run(file);
    assert.ok(verdict.message.includes(`[--] This record says TaskForce wrote its comment in the pull request ${PR}: the head ${String(head)} `
      + `(event 23), sealed by the key ${key}.`), verdict.message);
    assert.deepEqual(steps(verdict.message), [
      "[--] To check this record against GitHub:",
      `[--] 1. Open the pull request where this change landed. This record says it is ${PR}: check that it is the one you know.`,
      `[--] 2. Find TaskForce's comment there: it comes from the GitHub account your team connected to TaskForce, GitHub does not show it as `
        + `edited, and it shows the digest ${String(head)} of event 23 and a key, which this record says is ${key}. Any other comment does not `
        + "count, even if it looks the same.",
      "[--] 3. Run this check again with --key <the key that comment shows>.",
      "[--] 4. If no comment from that account shows this digest, or it shows another key, this record was changed after it was written.",
      "[--] This check holds against anyone who cannot post from that GitHub account.",
    ]);
  });
});

/** R0 : la note écrite remplacée par une note de reprise, sur la tête 23. */
function retry(): { file: File; key: string } {
  const file = example();
  return resealed(file, file.events.map((e) => (isWitness(e) ? { ...e, data: { kind: "witness", where: "github-pull-request", pullRequest: PR,
    root: file.events[22]?.hash, seq: 23, written: false, retrying: true, reason: "GitHub can't be reached: nothing changed. Try again in a moment." } } : e)));
}

describe("septième tour, B1 : pendant une reprise, la consigne dit quoi faire du commentaire trouvé", () => {
  it("R0 : dans ses sept jours, le commentaire, s'il est là, doit montrer la tête que nomme la note, et la commande prend sa clé", async () => {
    const { file } = retry();
    const head = String(file.events[22]?.hash);
    const verdict = await run(file, { now: () => new Date("2026-11-25T00:00:00.000Z") });
    assert.deepEqual(steps(verdict.message), [
      "[--] To check this record against GitHub:",
      `[--] 1. Open the pull request where this change landed. This record says it is ${PR}: check that it is the one you know.`,
      "[--] 2. Look for TaskForce's comment there: this record says TaskForce has not written it yet. If it is there, it comes from the GitHub "
        + `account your team connected to TaskForce, GitHub does not show it as edited, and it shows the digest ${head} of event 23 and a key.`,
      "[--] 3. Run this check again with --key <the key that comment shows>.",
      "[--] 4. If it shows another digest, or the command fails with that key, this record was changed after it was written.",
      "[--] This check holds against anyone who cannot post from that GitHub account.",
    ]);
    // La ligne du sceau renvoie à la même clé que la ligne 3.
    assert.match(verdict.message, /Check it with --key and the key that TaskForce's comment in its pull request shows\./);
  });
});

describe("septième tour, B2 : une note sans clé ne fait pas oublier la clé que montre le commentaire", () => {
  it("P2 : la clé ôtée de la note : la ligne 2 demande une clé, la commande et les lignes du sceau prennent celle du commentaire", async () => {
    const file = example();
    const { file: keyless } = resealed(file, file.events.map((e) => (isWitness(e)
      ? { ...e, data: Object.fromEntries(Object.entries(e.data as Obj).filter(([field]) => field !== "key")) } : e)) as ChainedEvent[]);
    const head = String(keyless.events[22]?.hash);
    const verdict = await run(keyless);
    const lines = steps(verdict.message);
    assert.equal(lines[2], "[--] 2. Find TaskForce's comment there: it comes from the GitHub account your team connected to TaskForce, GitHub does "
      + `not show it as edited, and it shows the digest ${head} of event 23 and a key. Any other comment does not count, even if it looks the same.`);
    assert.equal(lines[3], "[--] 3. Run this check again with --key <the key that comment shows>.");
    assert.match(verdict.message, /Check it with --key and the key that TaskForce's comment in its pull request shows\./);
    assert.doesNotMatch(verdict.message, /the key the operator publishes/);
  });
});

/** Une note de témoin ajoutée après le dernier sceau, sans re-sceller ; `alone` : la note de l'exemple ôtée et re-signé d'abord. */
function afterSeal(note: Obj, alone = false): File {
  const source = example();
  const base = alone ? resealed(source, source.events.filter((e) => !isWitness(e))).file : source;
  const extra = { seq: base.events.length + 1, at: "2026-11-26T09:00:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
    data: { kind: "witness", where: "github-pull-request", pullRequest: PR, root: source.events[22]?.hash, seq: 23, ...note } } as unknown as EventInput;
  const chained = chain([...base.events.map((e) => bare(e)), extra]);
  return { ...base, events: chained, root: chained.at(-1)?.hash };
}

/** H2 : une seconde fin, qui nomme la pull request du faussaire, et une note écrite qui la nomme, après la décision finale. */
function endAndWitness(): { file: File; key: string } {
  const file = example();
  const end = file.events.find((e) => e.type === "mission.ended") as ChainedEvent;
  const forged = "https://github.com/forger/website/pull/7";
  const once = chain([...file.events.map((e) => bare(e)), { ...bare(end), seq: file.events.length + 1, at: "2026-11-26T09:00:00.000Z",
    data: { ...(end.data as Obj), resultUrl: forged } as never }]);
  const head = once.at(-1) as ChainedEvent;
  const note = { seq: once.length + 1, at: "2026-11-26T09:00:01.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
    data: { kind: "witness", where: "github-pull-request", pullRequest: forged, root: head.hash, seq: head.seq, written: true,
      comment: `${forged}#issuecomment-1` } } as unknown as EventInput;
  return resealed(file, [...once, note]);
}

describe("septième tour, c-a : une note de témoin de trop fait échouer la commande", () => {
  const twoWritten = "[KO] This record has more than one written witness note: TaskForce writes one at most, so the record was changed after it was written.";
  it("H2 : une seconde fin et une seconde note écrite", async () => {
    const verdict = await run(endAndWitness().file);
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(twoWritten), verdict.message);
  });

  it("W2b : une note d'abandon après la note écrite", async () => {
    const verdict = await run(added({ written: false, abandoned: true,
      reason: "TaskForce could not write it in the pull request within the seven days after the mission ended, and stopped trying" }).file);
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes("[KO] This record has a witness note after the written one: TaskForce writes none after it, so the record "
      + "was changed after it was written."), verdict.message);
  });

  it("U1 : une seconde note après le sceau, sans re-sceller ; et seule hors du sceau (U1b)", async () => {
    const second = await run(afterSeal({ written: true, comment: SOSIE }));
    assert.equal(second.ok, false, second.message);
    assert.ok(second.message.includes(twoWritten), second.message);
    const alone = await run(afterSeal({ written: true, comment: `${PR}#issuecomment-1`, key: REAL }, true));
    assert.equal(alone.ok, false, alone.message);
    assert.ok(alone.message.includes("[KO] This record has a witness note after its last seal: TaskForce seals each note as it writes it, so the "
      + "record was changed after it was written."), alone.message);
  });

  it("l'exemple : sa note dans la part scellée, rien ne tombe", async () => {
    assert.equal((await run(example(), { key: REAL })).ok, true);
  });
});

/** F1 à F3 (c-b) : l'adresse de la fin (la tête) telle que `gh` l'aurait rendue, la note qui suit la tête neuve et nomme la clé qui scelle. */
function endUrl(resultUrl: string, note: Obj = {}): { file: File; key: string } {
  const sealer = draw();
  const file = example();
  const once = chain(file.events.map((e) => bare(e.type === "mission.ended" ? { ...e, data: { ...(e.data as Obj), resultUrl } as never } : e)));
  const head = once[22]?.hash;
  return resealed(file, once.map((e) => (isWitness(e) ? { ...e, data: { ...(e.data as Obj), root: head, key: sealer.id, ...note } as never } : e)),
    sealer);
}

describe("septième tour, c-b : la pull request lue comme le serveur la lit, le lien de la note par son numéro", () => {
  const elsewhere = "[KO] The witness's link does not lead to this mission's pull request: the record was changed after it was written.";
  for (const [name, resultUrl, note] of [
    ["F1, l'adresse de la fin avec une barre finale", `${PR}/`, {}],
    ["F2, l'adresse de la fin sur l'onglet des fichiers", `${PR}/files`, {}],
    ["F3, le dépôt renommé avant le commentaire", PR, { comment: "https://github.com/Acme/site/pull/212#issuecomment-1" }],
  ] as const) {
    it(`${name} : rien ne tombe, et la consigne nomme la pull request comme le serveur`, async () => {
      const { file, key } = endUrl(resultUrl, note);
      const verdict = await run(file, { key });
      assert.equal(verdict.ok, true, verdict.message);
      assert.ok(steps(verdict.message).includes(`[--] 1. Open the pull request where this change landed. This record says it is ${PR}: check `
        + "that it is the one you know."), verdict.message);
      assert.ok(verdict.message.includes(`[--] This record says TaskForce wrote its comment in the pull request ${PR}: `), verdict.message);
    });
  }

  for (const [name, comment] of [
    ["T28, un autre numéro dans un autre dépôt", "https://github.com/attacker/mirror/pull/1#issuecomment-99"],
    ["un autre numéro dans le même dépôt", "https://github.com/acme/website/pull/2120#issuecomment-1"],
    ["un hôte qui n'est pas GitHub", "https://github.com.example.org/acme/website/pull/212#issuecomment-1"],
    ["une forme qui n'est pas celle d'une pull request", "https://github.com/acme/website/issues/212#issuecomment-1"],
  ] as const) {
    it(`${name} : la commande échoue`, async () => {
      const { file, key } = endUrl(PR, { comment });
      const verdict = await run(file, { key });
      assert.equal(verdict.ok, false, verdict.message);
      assert.ok(verdict.message.includes(elsewhere), verdict.message);
    });
  }
});

describe("septième tour, c-d : une décision sur le résultat sans la fin de la mission", () => {
  it("H3 : la fin et la note du témoin ôtées, re-signé : la commande échoue, avec les mots de l'alerte de la page", async () => {
    const file = example();
    const { file: forged, key } = resealed(file, file.events.filter((e) => e.type !== "mission.ended" && !isWitness(e)));
    for (const options of [{}, { key }]) {
      const verdict = await run(forged, options);
      assert.equal(verdict.ok, false, verdict.message);
      assert.ok(verdict.message.includes("[KO] This record has a decision on the mission's result and no end of the mission: TaskForce writes the "
        + "end before any such decision, so the record was changed after it was written."), verdict.message);
    }
  });

  it("le dossier qu'ouvre le premier geste sur une mission qui n'en avait pas : une ligne neutre, rien ne tombe", async () => {
    const events = chain([{ seq: 1, at: "2026-11-24T13:32:00.000Z", type: "human.decision", actor: { kind: "person", id: `who:${"5".repeat(32)}` },
      data: { decision: "APPLY", where: "taskforce" } }]);
    const verdict = await run({ format: "taskforce-evidence/1", mission: { id: 7 }, events, root: events.at(-1)?.hash });
    assert.equal(verdict.ok, true, verdict.message);
    assert.ok(verdict.message.includes("[--] This record holds no start or end of the mission, only decisions made after it ended: TaskForce opens a "
      + "record this way for a mission it kept no record of while it ran."), verdict.message);
  });
});

/** L'exemple dont la note du témoin dit ceci, sur la tête 23, que rien ne change ; re-signé. */
function noteReplaced(note: Obj): File {
  const file = example();
  return resealed(file, file.events.map((e) => (isWitness(e)
    ? { ...e, data: { kind: "witness", where: "github-pull-request", pullRequest: PR, root: file.events[22]?.hash, seq: 23, ...note } } : e))).file;
}

describe("septième tour, les restes du sixième : la cause d'un échec du témoin dans les mots de la page, et G8", () => {
  for (const [reason, cause] of [
    ["GitHub can't be reached: nothing changed. Try again in a moment.", "GitHub could not be reached"],
    ["Connect GitHub to this workspace first (Settings > Integrations).", "TaskForce had no access to GitHub for this workspace"],
    ["Sign in to GitHub first (Settings > Agents).", "TaskForce had no access to GitHub for this workspace"],
    ["reconnect GitHub in Settings > Integrations", "GitHub refused TaskForce's access"],
    ["GitHub refused the workspace connection: reconnect GitHub in Settings > Integrations", "GitHub refused the workspace connection"],
  ] as const) {
    it(`la cause « ${reason} » : ${cause}`, async () => {
      const verdict = await run(noteReplaced({ written: false, reason }));
      assert.ok(verdict.message.includes(`[!!] This record says TaskForce did not write its comment in the pull request ${PR}: ${cause}. If a `
        + `comment of TaskForce there shows the digest ${HEAD23} of event 23, this record was changed after it was written.`), verdict.message);
    });
  }

  it("G8 : une note dont written est un texte, sans raison : « no reason given », jamais « : . »", async () => {
    for (const note of [{ written: "yes" }, { written: false, reason: "" }, { written: false, reason: "." }]) {
      const verdict = await run(noteReplaced(note));
      assert.ok(verdict.message.includes(`[!!] This record says TaskForce did not write its comment in the pull request ${PR}: no reason given. `
        + `If a comment of TaskForce there shows the digest ${HEAD23} of event 23, this record was changed after it was written.`), verdict.message);
      assert.doesNotMatch(verdict.message, /: \. |it was not written/);
    }
    const alone = await run(noteReplaced({ written: false, retrying: true }), { now: () => new Date("2026-11-25T00:00:00.000Z") });
    assert.ok(alone.message.includes(`[!!] This record says TaskForce has not written its comment in the pull request ${PR} yet: no reason given. `),
      alone.message);
  });
});

describe("septième tour, les restes du sixième : le sceau ôté, la ligne de la page", () => {
  it("y-b : le sceau ôté d'un dossier dont la note du témoin, écrite, tient : la commande échoue, avec la ligne de la page", async () => {
    const { seal: _seal, ...unsealed } = example();
    for (const options of [{}, { key: REAL }]) {
      const verdict = await run(unsealed as File, options);
      assert.equal(verdict.ok, false, verdict.message);
      assert.ok(verdict.message.includes("[KO] Its witness note says its head was sealed, and this file carries no seal: the seal was removed."),
        verdict.message);
      assert.doesNotMatch(verdict.message, /the mission had not ended when this file was exported/);
    }
  });
});
