import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";

import { exactAction } from "../src/approvals.js";
import { maskSecrets, secretIn } from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";
import { outputTail } from "../src/tests.js";

/**
 * Le moteur compilé lit un long texte en entier, en un temps qui suit sa taille, et y trouve exactement ce que trouvaient les
 * bornes écrites dans le motif (R159 de #573). Les cas écrits à la main sont dans contracts/rules/layer-cases.json ; le
 * serveur fait la même comparaison avec son ancien motif (SecretScanBoundsTest).
 */

const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";

const WITHHELD = "[TaskForce withheld a secret here]";

/** Assez pour qu'un temps qui suit le carré de la taille se voie, et qu'une suite de caractères soit vraiment longue. */
const LONG = 100_000;

/** Large pour une machine chargée, mais loin de ce que demande un moteur qui relit le texte à chaque place. */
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

/** Coupé à la limite : un moteur qui relit tout à chaque place se ferait attendre des minutes avant d'échouer. */
function timed(run: () => void): void {
  runInNewContext("run()", { run }, { timeout: LIMIT_MS });
}

/** Un fichier compilé qui finit par sa carte des sources, en base64 : une seule suite de caractères, « eyJ » devant. */
function sourceMap(length: number): string {
  const names = Array.from({ length: Math.ceil(length / 10) }, (_, i) => `name${i}`);
  const map = Buffer.from(JSON.stringify({ version: 3, sources: ["a.ts"], names })).toString("base64");
  return `export const a = 1;\n//# sourceMappingURL=data:application/json;base64,${map.slice(0, length)}`;
}

describe("un long texte se lit en entier, et vite", () => {
  /** Des textes longs sans secret : ni le verdict ni le masque n'y changent rien. */
  const harmless: Array<[label: string, text: string]> = [
    ["du code", code(LONG)],
    ["une carte des sources", sourceMap(LONG)],
    ["un début de jeton répété", "-eyJ".repeat(LONG / 4)],
    ["des échappements d'adresse", "a%2DeyJ ".repeat(LONG / 8)],
  ];
  for (const [label, text] of harmless) {
    it(`${label} de ${text.length} caractères : aucun secret, le texte reste tel quel`, () => {
      timed(() => {
        assert.equal(secretIn(text), false);
        assert.equal(maskSecrets(text), text);
      });
    });
  }

  it("un jeton de chaque format, suivi de 100 000 caractères : vu, et retenu jusqu'au bout", () => {
    const run = "a1".repeat(LONG / 2);
    const starts = ["tfa_", "tfd_", "tfp_", "tfr_", "whsec_", "ghp_", "github_pat_", "glpat-", "xoxb-", "sk-", "gsk_", "sk_live_",
      "rk_live_", `AKIA${"A".repeat(16)}-`, "AIza", "npm_", "hf_", "lin_api_", "secret_", "ntn_", "eyJ0123456789.eyJ0123456789."];
    timed(() => {
      for (const start of starts) {
        assert.equal(secretIn(`key=${start}${run}`), true, start);
        assert.equal(maskSecrets(`key=${start}${run}.`), `key=${WITHHELD}.`, start);
      }
    });
  });

  it("des milliers de jetons collés par un tiret : retenus en une seule fois", () => {
    const text = "xoxb-aaaaaaaaaa-".repeat(LONG / 16);
    timed(() => assert.equal(maskSecrets(`keys: ${text}.`), `keys: ${WITHHELD}.`));
  });

  it("des milliers de clés privées sans fin, puis une fin : retenues jusqu'à elle", () => {
    const key = "-----BEGIN PRIVATE KEY-----\n";
    // Quatre fois plus long que les autres textes : chercher la fin de chaque clé va vite, la chercher à chacune se voit ici.
    const text = `${key.repeat(Math.ceil((4 * LONG) / key.length))}-----END PRIVATE KEY-----`;
    timed(() => assert.equal(maskSecrets(`keys: ${text}.`), `keys: ${WITHHELD}.`));
  });

  it("juger l'écriture d'un fichier de 100 000 caractères, sa carte des sources comprise", () => {
    const input = { file_path: "src/config.js", content: code(LONG / 2) + sourceMap(LONG / 2) };
    timed(() => {
      assert.ok(toolFacts("Write", input, WORK).every((fact) => fact.secret === undefined));
      assert.ok(exactAction("Write", input, WORK).input);
    });
  });

  it("garder la fin d'une sortie de tests de plus de 100 000 caractères", () => {
    const line = (i: number): string => `ok ${i + 1} - reads the configuration of project ${i} (${i % 9} ms)`;
    const stdout = Array.from({ length: 2_000 }, (_, i) => line(i)).join("\n");
    assert.ok(stdout.length > LONG);
    timed(() => assert.ok(outputTail({ stdout, stderr: "" }).endsWith("(1 ms)")));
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

/** Ce que retient d'un texte sans échappement chaque secret que trouve l'ancien motif, essayé à chaque place : leur union. */
function witnessMask(text: string): string {
  let out = "";
  let last = 0;
  WITNESS.lastIndex = 0;
  for (let match = WITNESS.exec(text); match; match = WITNESS.exec(text)) {
    WITNESS.lastIndex = match.index + 1;
    let end = match.index + match[0].length;
    if (match[0].startsWith("-----BEGIN")) {
      const tag = text.indexOf("-----END", end);
      const close = tag < 0 ? -1 : text.indexOf("-----", tag + 8);
      end = close < 0 ? text.length : close + 5;
    } else {
      while (end < text.length && /[A-Za-z0-9_-]/.test(text[end]!)) end++;
    }
    if (match.index >= last) out += text.slice(last, match.index) + WITHHELD;
    last = Math.max(last, end);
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
  it("même verdict, et tout ce que ses secrets retiennent, sur des textes tirés au hasard", () => {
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
