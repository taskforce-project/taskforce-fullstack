import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { decideAll, type Rule, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";
import { hostOf } from "../src/harness/verifier/sources.js";

/**
 * La relecture R159 de #570, M2 : une règle de site se contournait par un point final. « Never read pastebin.com » laissait
 * lire `https://pastebin.com./raw/x` : l'URL standard garde le point final dans l'hôte (`pastebin.com.`), que le motif ne
 * couvrait pas, alors que le nom désigne le même site. L'hôte d'une adresse se donne sans ses points finaux, au runner et
 * au vérificateur, qui le recalcule avec la même fonction. Le moteur compare aussi un hôte sans la casse ni ses points
 * finaux (F4) : ses cas partagés sont dans contracts/rules/layer-cases.json.
 */

const DEFAULTS = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
const NO_PASTE = { id: "ws-no-paste", layer: "workspace", when: { action: "web.fetch", host: "{pastebin.com,*.pastebin.com}" },
  class: "read", effect: "deny", inverse: null, owner: "who:3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e", reason: "Never read pastebin.com.",
  review: "2027-05-11" } as unknown as Rule;
const BUNDLE: RulesBundle = { ...DEFAULTS, rules: [NO_PASTE, ...DEFAULTS.rules] };

describe("M2 : un point final ne change pas le site", () => {
  it("l'hôte d'une adresse se donne sans ses points finaux, en minuscules", () => {
    assert.equal(hostOf("https://pastebin.com./raw/x"), "pastebin.com");
    assert.equal(hostOf("https://WWW.Pastebin.com./raw/x"), "www.pastebin.com");
    assert.equal(hostOf("https://pastebin.com.:443/raw/x"), "pastebin.com");
    assert.equal(hostOf("https://docs.spring.io/x"), "docs.spring.io");
  });

  for (const url of ["https://pastebin.com./raw/x", "https://www.pastebin.com./raw/x", "https://pastebin.com.:443/raw/x"]) {
    it(`${url} : la règle du site la refuse, en première lecture`, () => {
      const facts = toolFacts("WebFetch", { url, prompt: "p" }, WORK, WORK, []).map((f) => ({ ...f, actor: "agent" }));
      const decision = decideAll(BUNDLE, facts);
      assert.equal(`${decision.effect}/${decision.rule?.id}`, "deny/ws-no-paste");
    });
  }

  it("un autre site reste lu", () => {
    const facts = toolFacts("WebFetch", { url: "https://docs.spring.io/spring-boot/", prompt: "p" }, WORK, WORK, [])
      .map((f) => ({ ...f, actor: "agent" }));
    assert.equal(decideAll(BUNDLE, facts).effect, "allow");
  });
});
