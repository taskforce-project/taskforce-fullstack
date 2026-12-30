import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * Les textes du runner que la page de vérification et la carte de résultat reconnaissent à la lettre
 * (`frontend/lib/delivery/verification.ts`) : un écart d'un seul mot leur ferait perdre leur phrase. Le même essai vit des
 * deux côtés, pour qu'un changement de l'un ou de l'autre le fasse tourner.
 */

const runner = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const page = readFileSync(new URL("../../frontend/lib/delivery/verification.ts", import.meta.url), "utf8");

function said(source: string, name: string): string | undefined {
  return new RegExp(`(?:export )?const ${name} = "([^"]*)"`).exec(source)?.[1];
}

describe("les textes du runner que la page reconnaît sont les siens, à la lettre", () => {
  for (const name of ["BRANCH_MOVED", "BRANCH_DRIFTED"]) {
    it(`${name} : le même texte dans le runner et sur la page`, () => {
      const written = said(runner, name);
      assert.ok(written, `${name} is not in the runner`);
      assert.equal(said(page, name), written);
    });
  }
});
