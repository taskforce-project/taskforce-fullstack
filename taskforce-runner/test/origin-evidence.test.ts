import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { bundleDigest, canonicalJson, chain, type EventInput, type Json, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { checkDossier, headerOf, ORIGIN_UNSAID, outsideTexts, pae, PAYLOAD_TYPE, predicateType, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Ce que le dossier dit des textes que la mission a eus de TaskForce (ADR-032, V142), et l'accord d'une livraison (B2) : un
 * début qui ne dit pas d'où vient le nom du projet vient d'un serveur qui ne le disait pas ; une mission partie dans l'état
 * léger porte `titles` ; la note du serveur à la fin dit chaque texte du dehors, lu en entier ou vu par son titre ; une pull
 * request ouverte sous l'accord de sa poussée se rejuge sur ce que la personne a accordé, à la visibilité qu'elle a vue.
 */

const DEFAULT_RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const nodeKeyId = (spki: Buffer): string => `sha256:${createHash("sha256").update(spki).digest("hex")}`;
const PERSON = "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b";
const TAINTED = { actor: "agent", sensitive: "true", untrusted: "true" };
const PUSH = { action: "git.push", branch: "tf/web-48-fix", repoVisibility: "private", ...TAINTED };
const OPEN = { ...PUSH, action: "pr.open" };
const DELIVERY = { title: { sha256: `sha256:${"4".repeat(64)}`, chars: 18 }, body: { sha256: `sha256:${"5".repeat(64)}`, chars: 240 },
  head: "a".repeat(40), base: "main", repo: "acme/website", commits: ["a".repeat(40)],
  messages: { sha256: `sha256:${"6".repeat(64)}`, chars: 52 }, visibility: "private" };
type Data = Record<string, Json>;

/** Une mission partie d'une tâche lue par TaskForce, qui écrit, pousse sous un accord qui couvre sa pull request, puis l'ouvre. */
function events(request: Data): EventInput[] {
  return [
    { seq: 1, at: "2026-12-28T10:40:00.000Z", type: "mission.started", actor: { kind: "server", id: "taskforce" }, data: {
      mission: 42, workspace: "acme", project: 12, issue: "WEB-48", requestedBy: PERSON, accountable: PERSON,
      delegatedAt: "2026-12-28T10:39:00.000Z", origin: { channel: "delegation", run: null },
      request: { title: null, description: null, reporter: null, ...request }, agent: { kind: "claude-code", model: "sonnet" },
      rules: { version: 3, digest: "", layers: [] }, runner: "tf-runner-ada", taskforce: null, sources: [] } as Json },
    { seq: 2, at: "2026-12-28T10:44:00.000Z", type: "action.decided", actor: { kind: "rule", id: "write-sandbox-files" }, data: {
      kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: "src/a.ts", ...TAINTED, titles: "true" }] } as Json },
    { seq: 3, at: "2026-12-28T10:45:00.000Z", type: "action.decided", actor: { kind: "server", id: "taskforce" }, data: {
      approval: 7, tool: "git push", summary: "Push tf/web-48-fix", action: "git.push", covers: ["pr.open"], delivery: DELIVERY,
      askedBy: "runner", effect: "ask", asked: PERSON, facts: [PUSH] } as Json },
    { seq: 4, at: "2026-12-28T10:46:00.000Z", type: "human.decision", actor: { kind: "person", id: PERSON }, data: {
      approval: 7, tool: "git push", summary: "Push tf/web-48-fix", action: "git.push", decision: "ALLOWED", scope: "ONCE",
      choice: "PUSH_AND_OPEN" } as Json },
    { seq: 5, at: "2026-12-28T10:46:30.000Z", type: "action.decided", actor: { kind: "server", id: "taskforce" }, data: {
      approval: 8, tool: "open pull request", summary: "Open the pull request", action: "pr.open", askedBy: "runner", effect: "allow",
      coveredBy: 7, delivery: DELIVERY, facts: [OPEN] } as Json },
    { seq: 6, at: "2026-12-28T10:49:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" }, data: {
      kind: "reads", reads: [
        { tool: "get_issue", calls: 2, outside: [{ key: "WEB-41", from: "imported", level: "text" }] },
        { tool: "list_issues", calls: 1, outside: [{ key: "WEB-12", from: "writtenByAgent", level: "titles" },
          { key: "WEB-13", from: "somethingNew", level: "titles" }], more: 3 },
      ] } as Json },
    { seq: 7, at: "2026-12-28T10:50:00.000Z", type: "mission.ended", actor: { kind: "server", id: "taskforce" }, data: {
      status: "DONE", summary: null, resultUrl: "https://github.com/acme/website/pull/212", error: null, branch: "tf/web-48-fix", commits: 1 } },
  ];
}

/** Le dossier exporté, scellé, comme le serveur l'écrit. */
function record(request: Data = { projectNameMarked: false }, edit?: (list: EventInput[]) => void, more: RulesBundle["rules"] = []) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  const rules: RulesBundle = { ...DEFAULT_RULES, rules: [...DEFAULT_RULES.rules, ...more], workspace: "acme", version: 3, digest: undefined };
  rules.digest = bundleDigest(rules);
  const list = events(request);
  ((list[0]?.data as Data).rules as Data).digest = rules.digest;
  edit?.(list);
  const chained = chain(list);
  const mission = headerOf(chained).header;
  const format = "taskforce-evidence/2";
  const root = chained.at(-1)?.hash;
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: "taskforce-mission-42", digest: { sha256: String(root).slice(7) } }],
    predicateType: predicateType(format), predicate: { format, mission, root, seq: chained.length, sealedAt: "2026-12-28T10:50:00.100Z",
      key: { id: nodeKeyId(spki), algorithm: "ed25519", publicKey: spki.toString("base64"), custody: "same-machine", kept: true } } };
  const payload = Buffer.from(canonicalJson(statement as Json), "utf8");
  const file = { format, mission, events: chained, root, rules, texts: {}, seal: { payload: payload.toString("base64"),
    payloadType: PAYLOAD_TYPE, signatures: [{ keyid: nodeKeyId(spki), sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), privateKey).toString("base64") }] } };
  return { text: JSON.stringify(file), file: file as unknown as Record<string, unknown> };
}

const data = (list: EventInput[], seq: number): Data => list[seq - 1]?.data as Data;

describe("les textes que la mission a eus de TaskForce (ADR-032, V142)", () => {
  it("la note du serveur : chaque texte du dehors, lu en entier ou vu par son titre, et une origine inconnue telle quelle", async () => {
    const verdict = await verifyEvidence(record().text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message, /Through TaskForce \(get_issue\), the mission had texts from outside, read whole: WEB-41 \(imported\)\./);
    assert.match(verdict.message, /Through TaskForce \(list_issues\), the mission had texts from outside, seen by its title or name only: WEB-12 \(written by an agent\), WEB-13 \(somethingNew\) and 3 more\./);
    assert.doesNotMatch(verdict.message, new RegExp(ORIGIN_UNSAID.replace(/\./g, "\\.")));
    const check = await checkDossier(record().file);
    assert.equal(check.origin.reads?.seq, 6);
    assert.deepEqual(check.origin.reads?.tools[1]?.outside.map((t) => t.level), ["titles", "titles"]);
  });

  it("seule la note du serveur compte : la même note d'un runner ne dit rien", async () => {
    const check = await checkDossier(record({ projectNameMarked: false }, (list) => {
      (list[5] as { actor: { kind: string; id: string } }).actor = { kind: "runner", id: "tf-runner-ada" };
    }).file);
    assert.equal(check.origin.reads, null);
  });

  it("un niveau inconnu compte comme un texte lu en entier", async () => {
    const check = await checkDossier(record({ projectNameMarked: false }, (list) => {
      ((data(list, 6).reads as Data[])[0]?.outside as Data[])[0]!.level = "people";
    }).file);
    assert.equal(check.origin.reads?.tools[0]?.outside[0]?.level, "text");
  });

  it("un début qui ne dit pas d'où vient le nom du projet : ce serveur ne disait pas d'où viennent les textes", async () => {
    const verdict = await verifyEvidence(record({}).text);
    assert.match(verdict.message, /\[--\] This server did not say where the texts came from\./);
    assert.equal((await checkDossier(record({ projectNameMarked: "true" }).file)).origin.unsaid, true);
    assert.equal((await checkDossier(record({ projectNameMarked: true }).file)).origin.unsaid, false);
  });

  it("partie dans l'état léger, chaque action de l'agent porte `titles` (ou `untrusted`) ; sans, le socle n'aurait rien demandé", async () => {
    assert.equal((await verifyEvidence(record({ projectNameMarked: true }).text)).ok, true);
    const light = record({ projectNameMarked: true }, (list) => {
      const facts = (data(list, 2).facts as Data[])[0] as Data;
      delete facts.titles;
      delete facts.untrusted;
    });
    const verdict = await verifyEvidence(light.text);
    assert.equal(verdict.ok, false);
    assert.match(verdict.message, /\[KO\] Event 2: the name of its project comes from outside, and this action does not carry it, so the floor could not ask before a page no person gave\./);
    const drafted = await checkDossier(record({ projectNameMarked: false, textFromTitles: true }, (list) => {
      const facts = (data(list, 2).facts as Data[])[0] as Data;
      delete facts.titles;
      delete facts.untrusted;
    }).file);
    assert.deepEqual([...drafted.origin.light], ["textFromTitles"]);
    assert.deepEqual([...drafted.origin.titles], [2]);
  });

  it("les textes se nomment par leur clé et leur origine, les dix premiers, puis se comptent", () => {
    const texts = Array.from({ length: 12 }, (_, n) => ({ key: `N-${n}`, from: "noteFromOutside", level: "titles" as const }));
    assert.equal(outsideTexts(texts, 1), `${texts.slice(0, 10).map((t) => `${t.key} (a note from outside)`).join(", ")} and 3 more`);
    assert.equal(outsideTexts([{ key: null, from: "constructor", level: "text" }], 0), "constructor");
  });
});

describe("une pull request ouverte sous l'accord de sa poussée (B2)", () => {
  it("tient : la personne a accordé « Push and open », la pull request qu'elle a lue, à la visibilité qu'elle a vue", async () => {
    const verdict = await verifyEvidence(record().text);
    assert.equal(verdict.ok, true, verdict.message);
    // Le nombre de fichiers, le même des deux côtés : tient aussi. Un dossier d'avant ne le porte d'aucun côté ; une mission à
    // cheval sur la mise à jour du serveur le porte d'un seul : il ne se compare que s'il est des deux côtés.
    const counted = record({ projectNameMarked: false }, (list) => {
      for (const seq of [3, 5]) data(list, seq).delivery = { ...DELIVERY, files: 2 };
    });
    assert.equal((await verifyEvidence(counted.text)).ok, true);
    for (const side of [3, 5]) {
      const one = record({ projectNameMarked: false }, (list) => { data(list, side).delivery = { ...DELIVERY, files: 3 }; });
      const check = await verifyEvidence(one.text);
      assert.equal(check.ok, true, check.message);
    }
    // Des fichiers que le runner n'a pas pu compter, dits des deux côtés : tient aussi.
    const uncounted = record({ projectNameMarked: false }, (list) => {
      for (const seq of [3, 5]) data(list, seq).delivery = { ...DELIVERY, filesUnknown: true };
    });
    assert.equal((await verifyEvidence(uncounted.text)).ok, true);
    assert.match(verdict.message, /\[ok\] Event 5: the pull request opened under the approval of its push \(event 4\), as the person read it, at the visibility they saw \(private\)\./);
    assert.deepEqual((await checkDossier(record().file)).covers, [{ seq: 5, agreement: 3, decision: 4, visibility: "private", why: null }]);
  });

  const faults: Array<[string, (list: EventInput[]) => void, RegExp]> = [
    ["sans demande qui la couvre", (list) => { delete data(list, 3).covers; }, /no push request of this record covered it/],
    ["accordée « Push only »", (list) => { data(list, 4).choice = "PUSH_ONLY"; }, /no person approved that push with "Push and open the pull request" before it opened/],
    ["refusée", (list) => { data(list, 4).decision = "DENIED"; }, /no person approved that push/],
    ["un dépôt devenu public", (list) => {
      data(list, 5).delivery = { ...DELIVERY, visibility: "public" };
      data(list, 5).facts = [{ ...OPEN, repoVisibility: "public" }];
    }, /the visibility of the repository is not the one the person saw/],
    ["une visibilité inconnue à l'accord", (list) => { data(list, 3).delivery = { ...DELIVERY, visibility: null }; }, /the visibility of the repository is not the one the person saw/],
    ["un autre titre", (list) => { data(list, 5).delivery = { ...DELIVERY, title: { sha256: `sha256:${"6".repeat(64)}`, chars: 18 } }; }, /it is not the pull request the person read/],
    ["une autre base", (list) => { data(list, 5).delivery = { ...DELIVERY, base: "release" }; }, /it is not the pull request the person read/],
    ["d'autres commits", (list) => { data(list, 5).delivery = { ...DELIVERY, commits: ["b".repeat(40)] }; }, /it is not the pull request the person read/],
    ["d'autres messages de commit", (list) => { data(list, 5).delivery = { ...DELIVERY, messages: { sha256: `sha256:${"7".repeat(64)}`, chars: 9 } }; },
      /it is not the pull request the person read/],
    ["ouverte plus de quinze minutes après l'accord", (list) => { (list[4] as { at: string }).at = "2026-12-28T11:03:00.000Z"; },
      /the person's approval of that push was more than 15 minutes old when it opened/],
    ["un autre nombre de fichiers", (list) => {
      data(list, 3).delivery = { ...DELIVERY, files: 3 };
      data(list, 5).delivery = { ...DELIVERY, files: 4 };
    }, /it is not the pull request the person read/],
    ["des fichiers non comptés sur la carte, comptés à l'ouverture", (list) => {
      data(list, 3).delivery = { ...DELIVERY, filesUnknown: true };
      data(list, 5).delivery = { ...DELIVERY, files: 4 };
    }, /it is not the pull request the person read/],
    ["des fichiers comptés sur la carte, non comptés à l'ouverture", (list) => {
      data(list, 3).delivery = { ...DELIVERY, files: 4 };
      data(list, 5).delivery = { ...DELIVERY, filesUnknown: true };
    }, /it is not the pull request the person read/],
    ["d'autres faits", (list) => { data(list, 5).facts = [{ ...OPEN, branch: "tf/other" }]; }, /it is not judged on the facts of the push/],
  ];
  for (const [what, edit, pattern] of faults) {
    it(`ne tient pas : ${what}`, async () => {
      const file = record({ projectNameMarked: false }, edit);
      const check = await checkDossier(file.file);
      assert.notEqual(check.covers[0]?.why ?? null, null, what);
      const verdict = await verifyEvidence(JSON.stringify(file.file));
      assert.match(verdict.message, new RegExp(`\\[KO\\] Event 5: the pull request opened without a card, and ${pattern.source}`), what);
    });
  }

  it("ne tient pas : des règles qui demandent l'ouverture à deux personnes", async () => {
    const twoPeople = { id: "pr-two-people", when: { action: "pr.open" }, class: "reversible-exit", effect: "ask",
      inverse: "close-pull-request", owner: "workspace-owner", reason: "Two people open a pull request.", review: "2027-06-30",
      require: { signatures: 2 } } as unknown as RulesBundle["rules"][number];
    const file = record({ projectNameMarked: false }, undefined, [twoPeople]);
    assert.equal((await checkDossier(file.file)).covers[0]?.why, "rules");
    assert.match((await verifyEvidence(file.text)).message,
      /\[KO\] Event 5: the pull request opened without a card, and the rules of this record refuse it, or ask more than the person who delegated\./);
  });

  it("un accord ne couvre qu'une pull request", async () => {
    const twice = record({ projectNameMarked: false }, (list) => {
      list.splice(5, 0, { ...(list[4] as EventInput), seq: 6, at: "2026-12-28T10:47:00.000Z" });
      list.forEach((e, i) => { e.seq = i + 1; });
    });
    const check = await checkDossier(twice.file);
    assert.deepEqual(check.covers.map((c) => c.why), [null, "twice"]);
  });
});
