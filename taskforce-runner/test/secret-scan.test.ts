import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { exactAction } from "../src/approvals.js";
import { maskSecrets, secretIn } from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";
import { outputTail } from "../src/tests.js";

/**
 * Le moteur compilé cherche un secret dans un long texte en un temps raisonnable, et y trouve exactement ce que trouvaient
 * les bornes écrites dans le motif (R159 de #573). Les cas écrits à la main sont dans contracts/rules/layer-cases.json ; le
 * serveur fait la même comparaison avec son ancien motif (SecretScanBoundsTest).
 */

const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";

/** Large pour une machine chargée, mais loin de ce que demandait le moteur qui relisait le texte à chaque place. */
const LIMIT_MS = 2_000;

/** Du code ordinaire, sans secret. */
function code(length: number): string {
  let text = "";
  for (let i = 0; text.length < length; i++) {
    text += `export async function load${i}(path: string, retries = ${i % 7}): Promise<Config> {\n`
      + `  const raw = await readFile(join(root, path), "utf8"); // step ${i}: read, then parse\n`
      + `  return { ...defaults, ...JSON.parse(raw), name: \`config-${i}\` };\n}\n\n`;
  }
  return text.slice(0, length);
}

function timed(label: string, run: () => void): void {
  const started = performance.now();
  run();
  const ms = performance.now() - started;
  assert.ok(ms < LIMIT_MS, `${label} took ${Math.round(ms)} ms, more than ${LIMIT_MS} ms`);
}

describe("un long texte se lit vite", () => {
  it("chercher un secret dans 20 000 caractères de code", () => {
    const text = code(20_000);
    timed("secretIn", () => assert.equal(secretIn(text), false));
  });

  it("juger l'écriture d'un fichier de 10 000 caractères", () => {
    const input = { file_path: "src/config.ts", content: code(10_000) };
    timed("the gate", () => {
      assert.ok(toolFacts("Write", input, WORK).every((fact) => fact.secret === undefined));
      assert.ok(exactAction("Write", input, WORK).input);
    });
  });

  it("garder la fin d'une sortie de tests de plus de 20 000 caractères", () => {
    const stdout = Array.from({ length: 400 }, (_, i) => `ok ${i + 1} - reads the configuration of project ${i} (${i % 9} ms)`).join("\n");
    timed("outputTail", () => assert.ok(outputTail({ stdout, stderr: "" }).endsWith("(3 ms)")));
  });
});

/** L'ancien motif, ses bornes comprises, lu par V8 : le témoin. */
const BEFORE = "(?<![A-Za-z0-9_])";
const AFTER = "(?![A-Za-z0-9_])";
const WITNESS = new RegExp([
  `${BEFORE}tf[adpr]_[A-Za-z0-9_-]{40,}`,
  `${BEFORE}whsec_[A-Za-z0-9_-]{30,}`,
  `${BEFORE}gh[pousr]_[A-Za-z0-9]{36,}`,
  `${BEFORE}github_pat_[A-Za-z0-9_]{50,}`,
  `${BEFORE}glpat-[A-Za-z0-9_-]{20,}`,
  `${BEFORE}xox[abposr]-[A-Za-z0-9-]{10,}`,
  `${BEFORE}sk-[A-Za-z0-9_-]{32,}`,
  `${BEFORE}gsk_[A-Za-z0-9]{40,}`,
  `${BEFORE}(?:sk|rk)_live_[A-Za-z0-9]{20,}`,
  `${BEFORE}AKIA[0-9A-Z]{16}${AFTER}`,
  `${BEFORE}AIza[0-9A-Za-z_-]{35}`,
  `${BEFORE}npm_[A-Za-z0-9]{36}`,
  `${BEFORE}hf_[A-Za-z0-9]{34,}`,
  `${BEFORE}lin_api_[A-Za-z0-9]{40}`,
  `${BEFORE}(?:secret|ntn)_[A-Za-z0-9]{40,}`,
  "-----BEGIN [A-Z ]*PRIVATE KEY-----",
  `${BEFORE}eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}`,
].join("|"), "g");

const WITHHELD = "[TaskForce withheld a secret here]";

/** Ce que l'ancien moteur retenait d'un texte sans échappement : `SecretScan.maskRaw`, avec l'ancien motif. */
function witnessMask(text: string): string {
  let out = "";
  let last = 0;
  WITNESS.lastIndex = 0;
  for (let match = WITNESS.exec(text); match; match = WITNESS.exec(text)) {
    if (match.index < last) continue;
    let end = match.index + match[0].length;
    if (match[0].startsWith("-----BEGIN")) {
      const tag = text.indexOf("-----END", end);
      const close = tag < 0 ? -1 : text.indexOf("-----", tag + 8);
      end = close < 0 ? text.length : close + 5;
    } else {
      while (end < text.length && /[A-Za-z0-9_-]/.test(text[end]!)) end++;
    }
    out += text.slice(last, match.index) + WITHHELD;
    last = end;
  }
  return out + text.slice(last);
}

/** Des morceaux de jetons, entiers ou coupés, collés ou non à leurs voisins ; sans échappement, que le témoin ne lit pas. */
function randomTexts(count: number, seed: number): string[] {
  let state = seed;
  const below = (n: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
  const pick = (from: readonly string[] | string): string => from[below(from.length)]!;
  const starts = ["tfa_", "tfr_", "tfx_", "whsec_", "ghp_", "github_pat_", "glpat-", "xoxb-", "sk-", "sk_live_", "gsk_", "AKIA", "AIza",
    "npm_", "hf_", "lin_api_", "secret_", "ntn_", "eyJ", "-----BEGIN RSA PRIVATE KEY-----", "-----END RSA PRIVATE KEY-----", "-----", ""];
  const neighbours = ["", "", " ", "\n", "a", "Z", "7", "_", "-", ".", ".eyJ", "/", "\"", "=", "é", "😀"];
  const lengths = [0, 9, 10, 16, 17, 20, 34, 35, 36, 40, 50];
  const alphabets = ["ABCDEFGH01234567", "abcXYZ0189", "abcXYZ0189_-"];
  return Array.from({ length: count }, () => {
    let text = "";
    for (let pieces = 1 + below(4); pieces > 0; pieces--) {
      const alphabet = pick(alphabets);
      text += pick(neighbours) + pick(starts);
      for (let n = lengths[below(lengths.length)]!; n > 0; n--) text += pick(alphabet);
      text += pick(neighbours);
    }
    return text;
  });
}

describe("les bornes lues hors du motif trouvent ce que trouvait le motif", () => {
  it("même verdict et même texte retenu, sur des textes tirés au hasard", () => {
    const texts = randomTexts(20_000, 573);
    let carrying = 0;
    for (const text of texts) {
      WITNESS.lastIndex = 0;
      const expected = WITNESS.test(text);
      carrying += expected ? 1 : 0;
      assert.equal(secretIn(text), expected, `secretIn(${JSON.stringify(text)})`);
      assert.equal(maskSecrets(text), witnessMask(text), `maskSecrets(${JSON.stringify(text)})`);
    }
    // Le tirage couvre les deux réponses : sinon la comparaison ne dirait rien.
    assert.ok(carrying > texts.length / 5 && carrying < (texts.length * 4) / 5, `${carrying} of ${texts.length} carry a secret`);
  });
});
