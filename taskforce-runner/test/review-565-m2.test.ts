import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { exactAction } from "../src/approvals.js";
import { decideAll, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { inputCarriesSecret, toolFacts, WITHHELD } from "../src/harness/facts.js";

/**
 * La relecture R159 de #565, M2 : un secret ne part nulle part, ni par un chemin, ni par un motif. Chaque texte d'un fait
 * passe par `withhold`, l'appel qui en porte un le dit (`secret: "true"`) et le socle le refuse ; l'empreinte de son
 * entrée n'est pas gardée.
 */

// Un jeton de forme reconnue, écrit en morceaux pour qu'aucun scanner ne le prenne pour un vrai.
const TOKEN = `${"gh"}p_${"x".repeat(36)}`;
const DEFAULTS = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";

/** Rien de ce qui part ne porte le jeton, ni même son début. */
function noToken(value: unknown): void {
  const text = JSON.stringify(value);
  assert.ok(!text.includes(TOKEN.slice(0, 12)), `the secret left in ${text.slice(0, 300)}`);
}

describe("M2 : un jeton dans un chemin ou un motif ne part pas, et l'entrée n'a pas d'empreinte", () => {
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ["une écriture dans un fichier nommé d'après un jeton", "Write", { file_path: `notes/${TOKEN}.txt`, content: "hello" }],
    ["une lecture de ce fichier", "Read", { file_path: `notes/${TOKEN}.txt` }],
    ["un motif de Glob qui porte un jeton", "Glob", { pattern: `/tmp/${TOKEN}/**` }],
  ];
  for (const [label, tool, input] of cases) {
    it(`${label} : le fait est retenu, l'appel le dit, le socle le refuse, ni empreinte ni chemin en clair`, () => {
      const facts = toolFacts(tool, input, WORK);
      noToken(facts);
      assert.ok(facts.length > 0);
      assert.ok(facts.some((f) => Object.values(f).includes(WITHHELD)));
      assert.ok(facts.every((f) => f.secret === "true"));
      assert.equal(decideAll(DEFAULTS, facts).rule?.id, "floor-no-secret");
      const exact = exactAction(tool, input, WORK);
      noToken(exact);
      assert.equal(exact.input, undefined);
    });
  }

  it("un motif de Grep qui porte un jeton : la recherche reste locale et passe, sans empreinte de son entrée", () => {
    const input = { pattern: TOKEN, path: "src" };
    const facts = toolFacts("Grep", input, WORK);
    noToken(facts);
    assert.ok(facts.every((f) => f.secret === undefined));
    assert.equal(inputCarriesSecret(input), true);
    assert.deepEqual(exactAction("Grep", input, WORK), {});
  });

  it("un jeton dans un argument d'un outil, quelle que soit sa ligne : l'appel le dit", () => {
    const facts = toolFacts("mcp__acme__send", { text: `Done.\n${TOKEN}` }, WORK);
    assert.ok(facts.every((f) => f.secret === "true"));
  });

  it("un appel sans secret garde ses faits et l'empreinte de son entrée", () => {
    const input = { file_path: "notes/plain.txt" };
    assert.equal(toolFacts("Read", input, WORK)[0]?.secret, undefined);
    assert.match(exactAction("Read", input, WORK).input ?? "", /^sha256:/);
  });
});
