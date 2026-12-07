import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { failureMessage } from "../src/failure.js";

/**
 * La relecture R159 de #565, L2 : le message d'échec d'un run part au résultat, à l'issue et à la notification ; il porte
 * souvent les dernières lignes de `git`, de `gh` ou des tests. Chaque secret y est masqué avant la coupe.
 */

// Un jeton de forme reconnue, écrit en morceaux pour qu'aucun scanner ne le prenne pour un vrai.
const TOKEN = `${"gh"}p_${"x".repeat(36)}`;

/** Rien de ce qui part ne porte le jeton, ni même son début. */
function noToken(value: unknown): void {
  const text = JSON.stringify(value);
  assert.ok(!text.includes(TOKEN.slice(0, 12)), `the secret left in ${text.slice(0, 300)}`);
}

describe("L2 : le message d'échec d'un run ne porte pas de secret", () => {
  it("chaque secret masqué, même au-delà de la coupe", () => {
    const message = `git push failed: remote: Invalid credentials for https://${TOKEN}@github.com/acme/app.git`;
    const kept = failureMessage(message);
    noToken(kept);
    assert.match(kept, /\[TaskForce withheld a secret here\]@github\.com/);
    noToken(failureMessage(`${"x".repeat(3890)} ${TOKEN}`));
  });

  it("un message sans secret part tel quel", () => {
    assert.equal(failureMessage("npm test failed: 2 tests"), "npm test failed: 2 tests");
  });
});
