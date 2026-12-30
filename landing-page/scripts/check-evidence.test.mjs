// L'essai du contrôle des dossiers de preuve : une adresse se refuse, un paquet et sa version non.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { findings } from "./check-evidence.mjs";

describe("check-evidence", () => {
  it("refuse une vraie adresse, internationale comprise, et laisse passer les domaines réservés aux exemples", () => {
    assert.deepEqual(findings("written by someone@company.fr"), ["an email address at company.fr"]);
    assert.deepEqual(findings("contact: a.b@mail.sub.org."), ["an email address at mail.sub.org"]);
    assert.deepEqual(findings("ana@xn--80ak6aa92e.xn--p1ai"), ["an email address at xn--80ak6aa92e.xn--p1ai"]);
    assert.deepEqual(findings("ada@example.com, bob@team.example, eve@x.test"), []);
  });

  it("refuse une adresse collée à des chiffres ou à un tiret", () => {
    assert.deepEqual(findings("by x@gmail.com2025"), ["an email address at gmail.com2025"]);
    assert.deepEqual(findings("by x@gmail.com-old"), ["an email address at gmail.com-old"]);
  });

  it("ne prend pas un paquet et sa version, la ligne de npm dans la sortie des tests, pour une adresse", () => {
    assert.deepEqual(findings("> demo-lims@0.1.0 test\n> node --test"), []);
    assert.deepEqual(findings("added left-pad@1.3.0 and @scope/pkg@10.2.3-beta.1"), []);
  });
});
