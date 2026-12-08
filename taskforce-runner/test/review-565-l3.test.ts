import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { briefEvent } from "../src/agent.js";

/**
 * La relecture R159 de #565, L3 : une personne a pu coller un jeton dans l'issue. L'agent reçoit le brief tel quel ; le
 * dossier, qui garde son texte à côté de la chaîne, le garde sans le secret.
 */

// Un jeton de forme reconnue, écrit en morceaux pour qu'aucun scanner ne le prenne pour un vrai.
const TOKEN = `${"gh"}p_${"x".repeat(36)}`;

describe("L3 : le brief gardé au dossier ne porte pas de secret", () => {
  it("le secret est masqué, le reste du brief gardé", () => {
    const event = briefEvent(`Fix the deploy. The old key was ${TOKEN}, rotate it.`);
    assert.ok(!JSON.stringify(event).includes(TOKEN.slice(0, 12)));
    assert.equal(event.kind, "brief");
    assert.equal(event.body, "Fix the deploy. The old key was [TaskForce withheld a secret here], rotate it.");
  });
});
