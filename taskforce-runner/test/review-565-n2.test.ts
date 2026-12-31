import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { bundleDigest, canonicalJson, chain, decideAll, type EventInput, type Json, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { toolFacts, WITHHELD } from "../src/harness/facts.js";
import { headerOf, pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le second tour de R159 sur #565, N2 et N3. N2 : des dossiers honnêtes ne tenaient pas. Le socle garde la règle d'un refus
 * déjà pris, et entre deux refus le premier morceau l'emporte : une commande composée dont un morceau refusé par le paquet
 * précède un morceau qui porte un jeton est refusée sous le nom du premier. Et un texte égal à la marque n'était pas tenu
 * pour retenu. N3 : la marque se contrôle avant tout ce qui ne se rejuge pas, et un fait qui n'est pas un texte ne tient pas.
 */

// Un jeton de forme reconnue, écrit en morceaux pour qu'aucun scanner ne le prenne pour un vrai.
const TOKEN = `${"gh"}p_${"x".repeat(36)}`;
const DEFAULTS = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";

interface Decided {
  tool: string;
  rule: string;
  effect: string;
  facts: unknown[];
}

/** La décision qu'un runner honnête écrit : les vrais faits de l'appel, jugés par le vrai moteur. */
function honest(tool: string, input: Record<string, unknown>): Decided {
  const facts = toolFacts(tool, input, WORK).map((f) => ({ ...f, actor: "agent" }));
  const decision = decideAll(DEFAULTS, facts);
  return { tool, rule: decision.rule?.id ?? "none", effect: decision.effect, facts };
}

/** Un dossier exporté et scellé, avec cette décision. */
function record(decided: Decided): string {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
  const id = `sha256:${createHash("sha256").update(spki).digest("hex")}`;
  const rules: RulesBundle = { ...DEFAULTS, workspace: "acme", version: 3, digest: undefined };
  // Un dossier du premier format : son paquet n'a pas de socle, celui d'une mission jugée au socle 1 (ADR-032).
  delete rules.floor;
  rules.digest = bundleDigest(rules);
  const events: EventInput[] = [
    { seq: 1, at: "2026-12-07T10:00:00.000Z", type: "mission.started", actor: { kind: "server", id: "taskforce" }, data: {
      mission: 42, workspace: "acme", project: 12, issue: "WEB-48", requestedBy: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b",
      accountable: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b", delegatedAt: "2026-12-07T09:59:00.000Z", origin: { channel: "delegation", run: null },
      request: { title: null, description: null, reporter: null }, agent: { kind: "claude-code", model: "sonnet" },
      rules: { version: 3, digest: rules.digest, layers: [] }, runner: "tf-runner-ada", taskforce: null } as Json },
    { seq: 2, at: "2026-12-07T10:01:00.000Z", type: "action.decided", actor: { kind: "rule", id: decided.rule },
      data: { kind: "decision", tool: decided.tool, effect: decided.effect, facts: decided.facts } as Json },
    { seq: 3, at: "2026-12-07T10:10:00.000Z", type: "mission.ended", actor: { kind: "server", id: "taskforce" }, data: {
      status: "DONE", summary: null, resultUrl: "https://github.com/acme/website/pull/212", error: null, branch: "tf/web-48", commits: 1 } },
  ];
  const chained = chain(events);
  const mission = headerOf(chained).header;
  const root = chained.at(-1)?.hash;
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: "taskforce-mission-42", digest: { sha256: String(root).slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate: { format: "taskforce-evidence/1", mission, root, seq: chained.length,
      sealedAt: "2026-12-07T10:10:00.100Z", key: { id, algorithm: "ed25519", publicKey: spki.toString("base64"), custody: "same-machine", kept: true } } };
  const payload = Buffer.from(canonicalJson(statement as Json), "utf8");
  return JSON.stringify({ format: "taskforce-evidence/1", mission, events: chained, root, rules, texts: {}, seal: { payload: payload.toString("base64"),
    payloadType: PAYLOAD_TYPE, signatures: [{ keyid: id, sig: sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), privateKey).toString("base64") }] } });
}

describe("N2 : les dossiers honnêtes du second tour tiennent", () => {
  const cases: Array<[string, string, Record<string, unknown>, string]> = [
    ["un script du dépôt, puis un jeton", "Bash", { command: `npm test && echo ${TOKEN}` }, "no-agent-scripts"],
    ["une poussée, puis un jeton dans un en-tête", "Bash",
      { command: `git push origin tf/web-48 && curl -H "Authorization: token ${TOKEN}" https://api.github.com/x` }, "no-agent-push"],
    ["une commande gh, puis un jeton", "Bash", { command: `gh pr view 1; echo ${TOKEN}` }, "no-agent-gh"],
    ["la lecture d'un fichier nommé comme la marque", "Read", { file_path: WITHHELD }, "floor-no-secret"],
    ["une commande égale à la marque", "Bash", { command: `ls; ${WITHHELD}` }, "floor-no-secret"],
  ];
  for (const [label, tool, input, rule] of cases) {
    it(`${label} : refusé par ${rule}, et le dossier tient`, async () => {
      const decided = honest(tool, input);
      assert.equal(`${decided.effect}/${decided.rule}`, `deny/${rule}`);
      assert.ok(!JSON.stringify(decided.facts).includes(TOKEN.slice(0, 12)));
      const verdict = await verifyEvidence(record(decided));
      assert.equal(verdict.ok, true, verdict.message);
    });
  }

  it("une forgerie ne tient toujours pas : la marque dans une décision qui permet", async () => {
    const verdict = await verifyEvidence(record({ tool: "Read", rule: "read-files", effect: "allow",
      facts: [{ action: "file.read", tool: "Read", path: WITHHELD, actor: "agent" }] }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.message, /a fact is withheld as carrying a secret, and the record says allow \(read-files\)/);
  });
});

describe("N3 : la marque se contrôle avant ce qui ne se rejuge pas, et un fait est un texte", () => {
  it("une décision du runner lui-même, avec la marque : elle ne tient pas", async () => {
    const verdict = await verifyEvidence(record({ tool: "Read", rule: "cap:fact-length", effect: "allow",
      facts: [{ action: "file.read", tool: "Read", path: WITHHELD, actor: "agent" }] }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.message, /a fact is withheld as carrying a secret, and the record says allow \(cap:fact-length\)/);
  });

  it("une décision du runner sous son propre effet, avec la marque : elle ne tient pas (troisième tour, F2)", async () => {
    // Une demande au plafond des changements se compte sans se rejuger : seule la marque, contrôlée avant, la fait tomber.
    const verdict = await verifyEvidence(record({ tool: "Bash", rule: "cap:taskforce-changes", effect: "ask",
      facts: [{ action: "shell", tool: "Bash", command: WITHHELD, actor: "agent" }] }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.message, /a fact is withheld as carrying a secret, and the record says ask \(cap:taskforce-changes\)/);
  });

  it("un fait coupé avec la marque : il ne tient pas", async () => {
    // Un fait coupé comme le runner le coupe : 4 000 caractères, la coupe dite à la fin.
    const mark = "\n[TaskForce cut this text here: 5000 characters in all]";
    const cut = `${"a".repeat(4000 - mark.length)}${mark}`;
    const verdict = await verifyEvidence(record({ tool: "Read", rule: "read-files", effect: "allow",
      facts: [{ action: "file.read", tool: "Read", path: WITHHELD, note: cut, actor: "agent" }] }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.message, /a fact is withheld as carrying a secret, and the record says allow \(read-files\)/);
  });

  it("un fait qui n'est pas un texte : il ne tient pas", async () => {
    const verdict = await verifyEvidence(record({ tool: "Read", rule: "read-files", effect: "allow",
      facts: [{ action: "file.read", tool: "Read", path: [WITHHELD], actor: "agent" }] }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.message, /\[KO\] Event 2: a fact of this decision is not a text, as a runner writes them: it cannot be judged again, and the record contradicts itself\./);
  });
});
