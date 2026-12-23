import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { bundleDigest, canonicalJson, chain, type EventInput, type Json, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { WITHHELD } from "../src/harness/facts.js";
import { headerOf, pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "../src/harness/verifier/dossier.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * La relecture R159 de #565, M3 : la marque d'un fait retenu n'est admise que dans le refus du socle qui la justifie
 * (`floor-no-secret`), sur des faits qui disent le secret. Un runner modifié qui retiendrait un texte pour cacher une
 * action permise ne passe pas la vérification, même si la décision se rejuge à l'identique.
 */

const DEFAULTS = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;

/** Un dossier exporté, scellé, avec une décision que l'on écrit ici : celle d'un runner honnête, ou d'un runner modifié. */
function record(decision: { rule: string; effect: string; facts: Array<Record<string, string>> }): string {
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
    { seq: 2, at: "2026-12-07T10:01:00.000Z", type: "action.decided", actor: { kind: "rule", id: decision.rule },
      data: { kind: "decision", tool: "Read", effect: decision.effect, facts: decision.facts } as Json },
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

describe("M3 : la marque d'un fait retenu n'est admise que dans le refus du socle qui la justifie", () => {
  it("le refus de floor-no-secret, sur un fait marqué qui dit le secret : le cas honnête tient", async () => {
    const verdict = await verifyEvidence(record({ rule: "floor-no-secret", effect: "deny",
      facts: [{ action: "file.read", tool: "Read", path: WITHHELD, secret: "true", actor: "agent" }] }));
    assert.equal(verdict.ok, true, verdict.message);
  });

  it("une lecture permise dont le chemin porte la marque : la décision ne tient pas, même rejugée à l'identique", async () => {
    const verdict = await verifyEvidence(record({ rule: "read-files", effect: "allow",
      facts: [{ action: "file.read", tool: "Read", path: WITHHELD, actor: "agent" }] }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.message, /\[KO\] Event 2: a fact is withheld as carrying a secret, and the record says allow \(read-files\): only a refusal, on facts that say they carry a secret, withholds one\./);
  });

  it("un refus de floor-no-secret dont le fait marqué ne dit pas le secret : de même", async () => {
    const verdict = await verifyEvidence(record({ rule: "floor-no-secret", effect: "deny",
      facts: [{ action: "file.read", tool: "Read", path: WITHHELD, actor: "agent" }] }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.message, /a fact is withheld as carrying a secret, and the record says deny \(floor-no-secret\)/);
  });
});
