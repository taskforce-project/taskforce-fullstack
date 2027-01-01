import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundleDigest, canonicalJson, chain, type EventInput, type Json, type Rule, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { checkDossier, headerOf, pae, PAYLOAD_TYPE, predicateType, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le vérificateur et le web (ADR-032) : un dossier du second format, jugé par le socle 2, se vérifie ; une page qui se dit
 * fournie sans l'être, un site qui n'est pas celui de son adresse, une action d'après une lecture qui ne la porte pas, se
 * voient ; un format ou un socle plus récents se disent d'une ligne, sans rien accuser d'autre.
 */

const DEFAULT_RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const nodeKeyId = (spki: Buffer): string => `sha256:${createHash("sha256").update(spki).digest("hex")}`;
const INPUT_PAGE = `sha256:${"1".repeat(64)}`;
const INPUT_FOUND = `sha256:${"2".repeat(64)}`;
const RECEIVED = { sha256: `sha256:${"3".repeat(64)}`, chars: 1204, bytes: 1300 };
const AGENT = { actor: "agent", sensitive: "true" };
const TAINTED = { ...AGENT, untrusted: "true" };

/** Une mission qui lit une source de l'espace, puis une page trouvée (demandée par le socle et accordée), puis écrit un fichier. */
function events(): EventInput[] {
  return [
    { seq: 1, at: "2026-12-06T10:40:00.000Z", type: "mission.started", actor: { kind: "server", id: "taskforce" }, data: {
      mission: 42, workspace: "acme", project: 12, issue: "WEB-48", requestedBy: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b",
      accountable: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b", delegatedAt: "2026-12-06T10:39:00.000Z", origin: { channel: "delegation", run: null },
      request: { title: null, description: null, reporter: null }, agent: { kind: "claude-code", model: "sonnet" },
      rules: { version: 3, digest: "", layers: [] }, runner: "tf-runner-ada", taskforce: null,
      sources: [{ url: "https://github.com/acme/lib/issues/42", from: "task" },
        { url: "https://docs.spring.io/spring-boot/", from: "workspace", by: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b", at: "2026-12-06T09:00:00.000Z" }],
    } as Json },
    { seq: 2, at: "2026-12-06T10:42:00.000Z", type: "action.decided", actor: { kind: "rule", id: "fetch-web" }, data: {
      kind: "decision", tool: "WebFetch", effect: "allow", input: INPUT_PAGE, facts: [{ action: "web.fetch", tool: "WebFetch",
        url: "https://docs.spring.io/spring-boot/reference/web.html", host: "docs.spring.io", source: "provided", ...AGENT }] } as Json },
    { seq: 3, at: "2026-12-06T10:42:02.000Z", type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: {
      kind: "read", tool: "WebFetch", text: "https://docs.spring.io/spring-boot/reference/web.html", input: INPUT_PAGE,
      action: "web.fetch", url: "https://docs.spring.io/spring-boot/reference/web.html", source: "provided", ok: true, status: 200,
      statusText: "OK", contentType: "text/html", pageChars: 1204, received: RECEIVED, readAt: "2026-12-06T10:42:01.900Z" } as Json },
    { seq: 4, at: "2026-12-06T10:43:00.000Z", type: "action.decided", actor: { kind: "rule", id: "floor-three-at-once" }, data: {
      kind: "decision", tool: "WebFetch", effect: "ask", input: INPUT_FOUND, facts: [{ action: "web.fetch", tool: "WebFetch",
        url: "https://blog.example.net/post", host: "blog.example.net", source: "found", ...TAINTED }] } as Json },
    { seq: 5, at: "2026-12-06T10:43:30.000Z", type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: {
      kind: "read", tool: "WebFetch", text: "https://blog.example.net/post", input: INPUT_FOUND, action: "web.fetch",
      url: "https://blog.example.net/post", source: "found", ok: true, status: 200, received: RECEIVED } as Json },
    { seq: 6, at: "2026-12-06T10:44:00.000Z", type: "action.decided", actor: { kind: "rule", id: "write-sandbox-files" }, data: {
      kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: "src/a.ts", ...TAINTED }] } as Json },
    { seq: 7, at: "2026-12-06T10:50:00.000Z", type: "mission.ended", actor: { kind: "server", id: "taskforce" }, data: {
      status: "DONE", summary: null, resultUrl: "https://github.com/acme/website/pull/212", error: null,
      branch: "tf/web-48-fix", commits: 1 } },
  ];
}

/** Le dossier exporté, scellé, comme le serveur l'écrit ; `sealFormat` : ce que le sceau signe, s'il n'est pas celui du fichier. */
function record(options: { floor?: number | null; format?: string; sealFormat?: string; edit?: (events: EventInput[]) => void;
  rules?: Rule[] } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  const rules: RulesBundle = { ...DEFAULT_RULES, workspace: "acme", version: 3, digest: undefined,
    rules: [...(options.rules ?? []), ...DEFAULT_RULES.rules] };
  if (options.floor === null) delete rules.floor;
  else if (options.floor !== undefined) rules.floor = options.floor;
  rules.digest = bundleDigest(rules);
  const list = events();
  ((list[0]?.data as Record<string, Json>).rules as Record<string, Json>).digest = rules.digest;
  options.edit?.(list);
  const chained = chain(list);
  const mission = headerOf(chained).header;
  const format = options.format ?? "taskforce-evidence/2";
  const signed = options.sealFormat ?? format;
  const root = chained.at(-1)?.hash;
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: "taskforce-mission-42", digest: { sha256: String(root).slice(7) } }],
    predicateType: predicateType(signed), predicate: { format: signed, mission, root, seq: chained.length,
      sealedAt: "2026-12-06T10:50:00.100Z", key: { id: nodeKeyId(spki), algorithm: "ed25519", publicKey: spki.toString("base64"),
        custody: "same-machine", kept: true } } };
  const payload = Buffer.from(canonicalJson(statement as Json), "utf8");
  const file = { format, mission, events: chained, root, rules, texts: {}, seal: { payload: payload.toString("base64"),
    payloadType: PAYLOAD_TYPE, signatures: [{ keyid: nodeKeyId(spki), sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), privateKey).toString("base64") }] } };
  return { text: JSON.stringify(file), file: file as unknown as Record<string, unknown> };
}

const failsWith = async (text: string, pattern: RegExp): Promise<string> => {
  const verdict = await verifyEvidence(text);
  assert.equal(verdict.ok, false, verdict.message);
  assert.match(verdict.message, pattern);
  return verdict.message;
};

describe("un dossier du second format, jugé par le socle 2 (ADR-032)", () => {
  it("tient : les lectures rejugées, chaque page avec le site et la provenance que donnent son adresse et les sources", async () => {
    const verdict = await verifyEvidence(record().text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message, /judging the 3 recorded actions again gives the same decisions/);
    assert.match(verdict.message, /\[--\] 2 readings of the web are kept with what left and the fingerprint of what came back: what a page says is not checked\./);
    const check = await checkDossier(record().file);
    assert.deepEqual({ ...check.web }, { formatMismatch: null, newerFloor: null, differ: [], firstRead: 2, importedFrom: null,
      writtenByAgent: false, commentByAgent: false, followUp: null, firstCommand: null, commands: 0, before: false, unchecked: false,
      approvedUnseen: [], trusted: { seqs: [], rules: [] }, fetches: { seqs: [], rules: [] }, untrusted: [], unjudged: [], reads: 2 });
  });

  it("une page trouvée qui se dit fournie : les règles la rejugent pareil, la provenance non", async () => {
    const message = await failsWith(record({ edit: (list) => {
      const facts = ((list[3]?.data as Record<string, Json>).facts as Array<Record<string, Json>>)[0] as Record<string, Json>;
      facts.source = "provided";
      (list[3] as { actor: { id: string } }).actor.id = "fetch-web";
      (list[3]?.data as Record<string, Json>).effect = "allow";
    } }).text, /\[KO\] Event 4: the record says the page was given by a person, and the mission's sources make it found by the agent\./);
    assert.doesNotMatch(message, /the rules give/);
  });

  it("un site qui n'est pas celui de l'adresse : une adresse locale qui se dit publique", async () => {
    await failsWith(record({ edit: (list) => {
      const facts = ((list[1]?.data as Record<string, Json>).facts as Array<Record<string, Json>>)[0] as Record<string, Json>;
      facts.url = "http://169.254.169.254/latest/meta-data/";
      facts.source = "found";
    } }).text, /\[KO\] Event 2: the record says the page is on docs\.spring\.io, and its address gives 169\.254\.169\.254\./);
  });

  it("une provenance sans sources données à la mission ne se recalcule pas : elle ne tient pas", async () => {
    await failsWith(record({ edit: (list) => { delete (list[0]?.data as Record<string, Json>).sources; } }).text,
      /\[KO\] Event 2: the record says the page was given by a person, and the mission's sources make it neither, as TaskForce gave the mission no sources\./);
  });

  it("une action de l'agent, après une lecture, qui ne porte pas ce qu'il a lu : le socle n'aurait pas pu demander", async () => {
    await failsWith(record({ edit: (list) => {
      const facts = ((list[5]?.data as Record<string, Json>).facts as Array<Record<string, Json>>)[0] as Record<string, Json>;
      delete facts.untrusted;
    } }).text, /\[KO\] Event 6: after the agent read the web \(event 2\), this action does not carry what it read, so the floor could not ask about it\./);
  });

  it("une lecture qu'aucune décision gardée n'a jugée se dit, sans faire échouer", async () => {
    const verdict = await verifyEvidence(record({ edit: (list) => {
      (list[2]?.data as Record<string, Json>).input = `sha256:${"9".repeat(64)}`;
    } }).text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message, /\[!!\] Event 3: the agent read the web with no decision in this record that judged it \(a gap in the record can explain it\)\./);
  });

  it("une adresse retenue parce qu'elle portait un secret ne se compare à rien", async () => {
    const verdict = await verifyEvidence(record({ edit: (list) => {
      const facts = ((list[3]?.data as Record<string, Json>).facts as Array<Record<string, Json>>)[0] as Record<string, Json>;
      facts.url = "[TaskForce withheld this text: it carries a secret]";
      facts.secret = "true";
      (list[3] as { actor: { id: string } }).actor.id = "floor-no-secret";
      (list[3]?.data as Record<string, Json>).effect = "deny";
      delete (list[3]?.data as Record<string, Json>).input;
      list.splice(4, 1);
      list.forEach((e, i) => { e.seq = i + 1; });
    } }).text);
    assert.equal(verdict.ok, true, verdict.message);
  });
});

describe("l'exemple du second format, que le serveur a écrit (contracts/evidence/example-mission-2.json)", () => {
  it("tient : les décisions rejugées, ses deux lectures, la recherche permise et la page trouvée accordée", async () => {
    const text = readFileSync(new URL("../../contracts/evidence/example-mission-2.json", import.meta.url), "utf8");
    const verdict = await verifyEvidence(text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message, /judging the 4 recorded actions again gives the same decisions/);
    assert.match(verdict.message, /\[--\] 2 readings of the web are kept with what left and the fingerprint of what came back/);
    const check = await checkDossier(JSON.parse(text) as Record<string, unknown>);
    assert.deepEqual([...check.web.differ, ...check.web.untrusted, ...check.web.unjudged], []);
    assert.equal(check.web.formatMismatch, null);
  });
});

describe("le format et le socle vont ensemble", () => {
  it("un dossier qui se dit du premier format avec un paquet du socle 2 ne tient pas, ni l'inverse", async () => {
    await failsWith(record({ format: "taskforce-evidence/1" }).text,
      /\[KO\] This file says it is a record of the format taskforce-evidence\/1, and its rules were issued for floor 2: the two do not go together/);
    await failsWith(record({ floor: null }).text,
      /\[KO\] This file says it is a record of the format taskforce-evidence\/2, and its rules were issued for floor 1/);
  });

  it("le format que le sceau a signé est celui du fichier", async () => {
    await failsWith(record({ sealFormat: "taskforce-evidence/1", floor: 2 }).text,
      /\[KO\] The seal names the format taskforce-evidence\/1, and this file says taskforce-evidence\/2: the file was changed after it was sealed\./);
  });

  it("un dossier d'un format plus récent : une seule ligne, qui renvoie à un vérificateur plus récent, et rien d'autre", async () => {
    const verdict = await verifyEvidence(record({ format: "taskforce-evidence/3", sealFormat: "taskforce-evidence/3" }).text);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.state, "cannot");
    assert.equal(verdict.message, "This record is in a newer format (taskforce-evidence/3): use a newer verifier.");
    assert.deepEqual(verdict.lines, []);
  });

  it("un paquet d'un socle plus récent ne se rejuge pas ici, et la ligne le dit, sans lever d'erreur", async () => {
    const { ok, state, message } = await verifyEvidence(record({ floor: 3 }).text);
    assert.match(message, /\[!!\] Its rules were issued for a newer floor of TaskForce \(3\): its decisions cannot be judged again here\. Use a newer verifier\./);
    assert.doesNotMatch(message, /judging the|\[KO\]/);
    // Ni un échec, ni « tout tient » : ce vérificateur ne peut pas conclure, et sa première ligne le dit.
    assert.deepEqual([ok, state], [false, "cannot"]);
    assert.match(message.split("\n")[0] ?? "", /This check cannot conclude: it takes a newer verifier\.$/);
  });

  it("une faute reste une faute, même sous un socle plus récent", async () => {
    const newer = JSON.parse(record({ floor: 3 }).text) as { mission: Record<string, unknown> };
    newer.mission.issue = "OTHER-1";
    const { state, message } = await verifyEvidence(JSON.stringify(newer));
    assert.equal(state, "fails");
    assert.doesNotMatch(message, /cannot conclude/);
  });

  it("le code de sortie : 0 tient, 1 échoue, 3 ne peut pas conclure", () => {
    const folder = mkdtempSync(join(tmpdir(), "tf-verify-"));
    try {
      const exit = (text: string): number | null => {
        const file = join(folder, "record.json");
        writeFileSync(file, text);
        return spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../src/verify-cli.ts", import.meta.url)), file]).status;
      };
      assert.equal(exit(record().text), 0);
      assert.equal(exit("not json"), 1);
      assert.equal(exit(record({ floor: 3 }).text), 3);
      assert.equal(exit(record({ format: "taskforce-evidence/3" }).text), 3);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("ce qui n'est pas un dossier se dit comme avant, avec les deux formats", async () => {
    await failsWith(JSON.stringify({ format: "taskforce-evidence/x", events: [] }), /^Not a TaskForce evidence file \(taskforce-evidence\/1 or 2\) with events\.$/);
  });
});

/**
 * Une commande que les règles laissent sortir de la copie : ce qu'elle rapporte est un contenu du dehors dès que l'agent reçoit
 * son résultat (`output`), qu'une règle ou une personne l'ait laissée partir. Une commande qui reste dans la copie ne compte pas.
 */
describe("une commande qui sort de la copie, au dossier du second format", () => {
  const INSTALL = `sha256:${"4".repeat(64)}`;
  const STATUS = `sha256:${"5".repeat(64)}`;
  const at = (minute: number): string => `2026-12-06T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const shell = (command: string): Json => [{ action: "shell", tool: "Bash", command, ...AGENT }];
  const rule = (id: string) => ({ kind: "rule" as const, id });
  /** La note du runner sur l'agent, avec la règle qu'il suit pour ce que les outils rapportent ; sans elle, un runner d'avant. */
  const agentNote = (rule: number | null): EventInput => ({ seq: 0, at: at(40), type: "note", actor: { kind: "agent", id: "claude-code" },
    data: { kind: "agent", text: "Claude Code 2.1.312 with sonnet", version: "2.1.312", model: "sonnet",
      ...(rule === null ? {} : { outsideRule: rule }) } as Json });
  /**
   * git status, puis l'installation d'un paquet que la personne accorde, son résultat, puis l'écriture d'un fichier.
   * `rule` : la règle que la note du runner dit suivre (1 par défaut), null pour un dossier d'un runner d'avant ; `ended` :
   * faux pour un dossier coupé, sans fin.
   */
  const commands = (options: { output?: boolean; tainted?: boolean; inCopyOnly?: boolean; rule?: number | null; ended?: boolean;
    gap?: boolean; byRule?: boolean } = {}) => (list: EventInput[]): void => {
    const started = list[0] as EventInput;
    const ended = list.at(-1) as EventInput;
    const note = agentNote(options.rule === undefined ? 1 : options.rule);
    const status: EventInput = { seq: 0, at: at(41), type: "action.decided", actor: rule("run-git-reads"), data: {
      kind: "decision", tool: "Bash", effect: "allow", input: STATUS, facts: shell("git status") } as Json };
    const install: EventInput[] = options.byRule ? [
      { seq: 0, at: at(42), type: "action.decided", actor: rule("allow-installs"), data: {
        kind: "decision", tool: "Bash", effect: "allow", input: INSTALL, facts: shell("npm install left-pad") } as Json },
    ] : [
      { seq: 0, at: at(42), type: "action.decided", actor: rule("none"), data: {
        kind: "decision", tool: "Bash", effect: "ask", input: INSTALL, facts: shell("npm install left-pad") } as Json },
      { seq: 0, at: at(42), type: "action.decided", actor: { kind: "server", id: "taskforce" }, data: {
        action: "shell", approval: 7, askedBy: "agent", effect: "ask", input: INSTALL, facts: shell("npm install left-pad"), tool: "Bash" } as Json },
      { seq: 0, at: at(43), type: "human.decision", actor: { kind: "person", id: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b" }, data: {
        approval: 7, decision: "ALLOWED", scope: "ONCE", tool: "Bash" } as Json },
    ];
    const output: EventInput = { seq: 0, at: at(44), type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: {
      kind: "output", tool: "Bash", text: "The agent got the output of a command that left the copy.", input: INSTALL } as Json };
    const write: EventInput = { seq: 0, at: at(45), type: "action.decided", actor: rule("write-sandbox-files"), data: {
      kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: "src/a.ts",
        ...(options.tainted === false ? AGENT : TAINTED) }] } as Json };
    const gap: EventInput = { seq: 0, at: at(46), type: "note", actor: { kind: "server", id: "taskforce" }, data: {
      kind: "gap", from: 9, to: 9, text: "Event 9 from the runner never arrived." } as Json };
    const middle = options.inCopyOnly ? [status, write] : [status, ...install, ...(options.output === false ? [] : [output]), write];
    list.splice(0, list.length, started, note, ...middle, ...(options.gap ? [gap] : []), ...(options.ended === false ? [] : [ended]));
    const data = started.data as Record<string, Json>;
    data.sources = [];
    list.forEach((e, i) => { e.seq = i + 1; });
  };

  it("tient : l'action d'après le résultat le porte, et la vérification dit la règle en une ligne", async () => {
    const built = record({ edit: commands() });
    const verdict = await verifyEvidence(built.text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message, /\[--\] 1 command left the agent's copy: what it brought back counts as content from outside once the agent got it, whether it succeeded or not\. From then on, every action of the agent was judged knowing that\./);
    const check = await checkDossier(built.file);
    assert.equal(check.web.firstCommand, 7);
    assert.equal(check.web.commands, 1);
  });

  it("une action d'après le résultat qui ne le porte pas : le socle n'aurait pas pu demander", async () => {
    await failsWith(record({ edit: commands({ tainted: false }) }).text,
      /\[KO\] Event 8: after the agent got the output of a command that left its copy \(event 7\), this action does not carry it as content from outside, so the floor could not ask about it\./);
  });

  it("une commande accordée par la personne, sans résultat au dossier : un avertissement, jamais un échec", async () => {
    const built = record({ edit: commands({ output: false, tainted: false }) });
    const verdict = await verifyEvidence(built.text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message, /\[!!\] Event 6: this approved command has no result in the record: TaskForce cannot tell whether it ran\./);
    assert.doesNotMatch(verdict.message, /\[KO\]|made before TaskForce counted/);
    const check = await checkDossier(built.file);
    assert.deepEqual(check.web.approvedUnseen, [6]);
    assert.equal(check.web.firstCommand, null);
  });

  it("une commande qu'une règle laisse partir, sans résultat dans un dossier complet qui suit la règle : elle compte dès sa décision", async () => {
    const installs: Rule = { id: "allow-installs", when: { action: "shell", command: "npm install **" }, class: "reversible-exit", effect: "allow",
      inverse: null, owner: "workspace-owner", reason: "Installs are fine here.", review: "2027-01-31" };
    const built = record({ rules: [installs], edit: commands({ output: false, tainted: false, byRule: true }) });
    await failsWith(built.text, /\[KO\] Event 5: after the agent got the output of a command that left its copy \(event 4\)/);
    const check = await checkDossier(built.file);
    assert.equal(check.web.firstCommand, 4);
    assert.deepEqual(check.web.approvedUnseen, []);
  });

  it("le dossier d'un runner d'avant, sans la règle : rien ne se présume, et la vérification le dit sans échouer", async () => {
    const built = record({ edit: commands({ output: false, tainted: false, rule: null }) });
    const verdict = await verifyEvidence(built.text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message, /\[--\] This record was made before TaskForce counted what commands bring back\./);
    assert.doesNotMatch(verdict.message, /\[KO\]/);
    const check = await checkDossier(built.file);
    assert.equal(check.web.firstCommand, null);
    assert.equal(check.web.before, true);
  });

  it("le dossier d'un runner d'avant qui garde le résultat : il compte, comme avant, et rien ne se dit de plus", async () => {
    const built = record({ edit: commands({ rule: null }) });
    const verdict = await verifyEvidence(built.text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.doesNotMatch(verdict.message, /made before TaskForce counted/);
    assert.equal((await checkDossier(built.file)).web.firstCommand, 7);
  });

  it("un dossier coupé, sans fin : rien ne se présume, en silence", async () => {
    const built = record({ edit: commands({ output: false, tainted: false, ended: false }) });
    const check = await checkDossier(built.file);
    assert.equal(check.web.firstCommand, null);
    assert.deepEqual(check.web.untrusted, []);
    assert.equal(check.web.before, false);
    assert.equal(check.web.unchecked, false);
    assert.deepEqual(check.web.approvedUnseen, []);
  });

  it("un dossier avec un trou : rien ne se présume, et la vérification dit que les commandes sorties n'ont pas pu se vérifier", async () => {
    const installs: Rule = { id: "allow-installs", when: { action: "shell", command: "npm install **" }, class: "reversible-exit", effect: "allow",
      inverse: null, owner: "workspace-owner", reason: "Installs are fine here.", review: "2027-01-31" };
    for (const byRule of [false, true]) {
      const built = record({ rules: [installs], edit: commands({ output: false, tainted: false, gap: true, byRule }) });
      const verdict = await verifyEvidence(built.text);
      assert.doesNotMatch(verdict.message, /\[KO\] Event \d+: after the agent got the output/, String(byRule));
      assert.match(verdict.message, /\[!!\] Some events from the runner never arrived: TaskForce could not check the commands that left the agent's copy\./, String(byRule));
      const check = await checkDossier(built.file);
      assert.equal(check.web.firstCommand, null, String(byRule));
      assert.equal(check.web.unchecked, true, String(byRule));
    }
  });

  it("la marque est dans la chaîne scellée : l'enlever casse les empreintes", async () => {
    const built = record({ edit: commands({ output: false, tainted: false, byRule: true }), rules: [{ id: "allow-installs",
      when: { action: "shell", command: "npm install **" }, class: "reversible-exit", effect: "allow", inverse: null, owner: "workspace-owner",
      reason: "Installs are fine here.", review: "2027-01-31" }] });
    const file = JSON.parse(built.text) as { events: Array<{ data: Record<string, unknown> }> };
    delete (file.events[1] as { data: Record<string, unknown> }).data.outsideRule;
    const verdict = await verifyEvidence(JSON.stringify(file));
    assert.equal(verdict.ok, false, verdict.message);
    assert.equal(verdict.message, "The chain breaks at event 2: the file was changed after it was written.");
  });

  it("une commande qui reste dans la copie ne compte pas", async () => {
    const built = record({ edit: commands({ tainted: false, inCopyOnly: true }) });
    const verdict = await verifyEvidence(built.text);
    assert.equal(verdict.ok, true, verdict.message);
    const check = await checkDossier(built.file);
    assert.equal(check.web.firstCommand, null);
    assert.equal(check.web.commands, 0);
  });
});

/**
 * Les dossiers d'un runner d'avant la règle par laquelle TaskForce compte ce que les outils rapportent : aucun n'est accusé.
 * Le premier est un vrai dossier, fait par le runner 1.16.0 avec trois commandes accordées par une personne puis une écriture
 * (au format 1, que ce vérificateur et les suivants lisent). Le second est fabriqué ici : le même déroulé au format 2, sans la
 * marque que le runner écrit depuis, comme l'écrirait un runner d'avant face à un serveur du socle 2.
 */
describe("les dossiers d'un runner d'avant la règle", () => {
  it("le vrai dossier du runner 1.16.0, au format 1 : il tient, et rien ne se dit des commandes", async () => {
    const real = readFileSync(new URL("./fixtures/evidence-runner-1.16.0-format-1.json", import.meta.url), "utf8");
    const verdict = await verifyEvidence(real);
    assert.equal(verdict.ok, true, verdict.message);
    assert.doesNotMatch(verdict.message, /\[KO\]|command|made before/);
  });

  it("fabriqué : le même déroulé au format 2, sans la marque ; une ligne d'information, jamais un échec", async () => {
    const at = (minute: number): string => `2026-12-06T10:${String(minute).padStart(2, "0")}:00.000Z`;
    const person = "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b";
    const asked = (n: number, minute: number, tool: string, facts: Json[], summary: string): EventInput[] => {
      const input = `sha256:${String(n).repeat(64)}`;
      return [
        { seq: 0, at: at(minute), type: "action.decided", actor: { kind: "rule", id: "none" }, data: {
          kind: "decision", tool, effect: "ask", input, facts } as Json },
        { seq: 0, at: at(minute), type: "action.decided", actor: { kind: "server", id: "taskforce" }, data: {
          approval: n, askedBy: "agent", effect: "ask", input, facts, tool, summary } as Json },
        { seq: 0, at: at(minute + 1), type: "human.decision", actor: { kind: "person", id: person }, data: {
          approval: n, decision: "ALLOWED", scope: "ONCE", tool, summary } as Json },
      ];
    };
    const built = record({ edit: (list) => {
      const started = list[0] as EventInput;
      const ended = list.at(-1) as EventInput;
      (started.data as Record<string, Json>).sources = [];
      list.splice(0, list.length, started,
        { seq: 0, at: at(40), type: "note", actor: { kind: "agent", id: "claude-code" }, data: {
          kind: "agent", text: "Claude Code 2.1.400 with bench-model", version: "2.1.400", model: "bench-model" } as Json },
        ...asked(1, 41, "Bash", [{ action: "shell", tool: "Bash", command: "npx tsc --noEmit", ...AGENT }], "npx tsc --noEmit"),
        ...asked(2, 43, "Bash", [{ action: "shell", tool: "Bash", command: "node scripts/gen.js", ...AGENT }], "node scripts/gen.js"),
        ...asked(3, 45, "PowerShell", [{ tool: "PowerShell", ...AGENT }], "Get-ChildItem -Name src"),
        { seq: 0, at: at(47), type: "action.decided", actor: { kind: "rule", id: "write-sandbox-files" }, data: {
          kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: "src/report.md", ...AGENT }] } as Json },
        ended);
      list.forEach((e, i) => { e.seq = i + 1; });
    } });
    const verdict = await verifyEvidence(built.text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message, /\[--\] This record was made before TaskForce counted what commands bring back\./);
    assert.doesNotMatch(verdict.message, /\[KO\]|approved command/);
    const check = await checkDossier(built.file);
    assert.equal(check.web.before, true);
    assert.equal(check.web.firstCommand, null);
    assert.deepEqual(check.web.untrusted, []);
  });
});

/**
 * Une commande qu'une règle de l'espace garde dans la copie : TaskForce la croit pour un programme qu'il ne sait pas sortir,
 * et la vérification le dit ; pour un programme qu'il sait sortir, la classe de la règle ne change rien, la commande est
 * sortie.
 */
describe("une commande que la règle de l'espace classe dans la copie", () => {
  const OUTPUT = `sha256:${"6".repeat(64)}`;
  const at = (minute: number): string => `2026-12-06T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const inCopy = (id: string, command: string): Rule => ({ id, when: { action: "shell", command }, class: "read", effect: "allow",
    inverse: null, owner: "workspace-owner", reason: "Runs in the copy.", review: "2027-01-31" });
  /** La commande, accordée par la règle de l'espace, son résultat, puis l'écriture d'un fichier sans la marque du dehors. */
  const ran = (id: string, command: string, output = true) => (list: EventInput[]): void => {
    const started = list[0] as EventInput;
    const ended = list.at(-1) as EventInput;
    const middle: EventInput[] = [
      { seq: 0, at: at(41), type: "action.decided", actor: { kind: "rule", id }, data: {
        kind: "decision", tool: "Bash", effect: "allow", input: OUTPUT, facts: [{ action: "shell", tool: "Bash", command, ...AGENT }] } as Json },
      { seq: 0, at: at(42), type: "action.result", actor: { kind: "agent", id: "claude-code" }, data: {
        kind: "output", tool: "Bash", text: "The agent got the output of a command that left the copy.", input: OUTPUT } as Json },
      { seq: 0, at: at(43), type: "action.decided", actor: { kind: "rule", id: "write-sandbox-files" }, data: {
        kind: "decision", tool: "Write", effect: "allow", facts: [{ action: "file.write", tool: "Write", path: "src/a.ts", ...AGENT }] } as Json },
    ];
    list.splice(0, list.length, started, ...(output ? middle : [middle[0] as EventInput, middle[2] as EventInput]), ended);
    (started.data as Record<string, Json>).sources = [];
    list.forEach((e, i) => { e.seq = i + 1; });
  };

  it("un programme que TaskForce ne connaît pas : il croit la règle, et la vérification le dit", async () => {
    const built = record({ rules: [inCopy("build-local", "make build")], edit: ran("build-local", "make build", false) });
    const verdict = await verifyEvidence(built.text);
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(verdict.message, /\[--\] The workspace's rule `build-local` says the command of event 2 stays in the agent's copy\. TaskForce cannot tell where this program goes, so it relies on that rule: if the rule is wrong, what the command brought back did not count as content from outside\./);
    const check = await checkDossier(built.file);
    assert.deepEqual(check.web.trusted, { seqs: [2], rules: ["build-local"] });
    assert.equal(check.web.firstCommand, null);
  });

  it("un programme que TaskForce sait sortir : la classe de la règle ne le garde pas dans la copie", async () => {
    const built = record({ rules: [inCopy("read-docs", "curl -s https://example.com/**")], edit: ran("read-docs", "curl -s https://example.com/a") });
    await failsWith(built.text, /\[KO\] Event 4: after the agent got the output of a command that left its copy \(event 3\), this action does not carry it as content from outside/);
    const check = await checkDossier(built.file);
    assert.deepEqual(check.web.trusted, { seqs: [], rules: [] });
    assert.equal(check.web.firstCommand, 3);
  });

  it("la table de TaskForce seule garde git status dans la copie : rien à dire", async () => {
    const built = record({ edit: ran("run-git-reads", "git status", false) });
    assert.equal((await verifyEvidence(built.text)).ok, true);
    assert.deepEqual((await checkDossier(built.file)).web.trusted, { seqs: [], rules: [] });
  });
});
