import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { after, before, describe, it } from "node:test";

import { decideAll, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";
import { approvalText, describeToolInput } from "../src/stream.js";

/**
 * Un chemin hors de la copie se juge, et se montre, sans être lu : la personne décide avant que le disque ou le réseau ne soient
 * touchés. Un partage du réseau est hors de la copie : un appel qui le vise se demande sans qu'on attende le poste qui le porte.
 */

process.env.CLAUDE_CODE_SHELL = "/bin/zsh";
process.env.LC_ALL = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";

const defaults = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const windows = process.platform === "win32";
const root = realpathSync(mkdtempSync(join(tmpdir(), "tf-outside-")));
const copy = join(root, "copy");
mkdirSync(copy);
writeFileSync(join(copy, "a.txt"), "x\n");
after(() => rmSync(root, { recursive: true, force: true }));

type Call = [tool: string, input: Record<string, unknown>];

/** Des appels qui lisent `far`, un dossier hors de la copie : des commandes permises dans la copie, et les outils de fichiers. */
function callsTo(far: string): Call[] {
  const lines = [`cat ${far}/notes`, `ls ${far}`, `cd ${far} && ls`, `cat -n${far}/notes`, `cat ${far}/*.txt`, `ls --color=${far}`,
    `git diff --no-index ${far}/notes a.txt`, `grep -r x ${far}`];
  return [
    ...lines.map((command): Call => ["Bash", { command }]),
    ["Read", { file_path: `${far}/notes` }],
    ["Write", { file_path: `${far}/notes`, content: "x\n" }],
    ["Grep", { pattern: "x", path: far }],
    ["Glob", { pattern: "*.txt", path: far }],
  ];
}

/** L'effet d'un appel, après ce que la demande et la chronologie en montrent : les trois lisent le chemin. */
function judged([tool, input]: Call): string {
  approvalText(tool, input, copy);
  describeToolInput(tool, input, copy);
  return decideAll(defaults, toolFacts(tool, input, copy, copy)).effect;
}

const label = ([tool, input]: Call): string => `${tool} ${JSON.stringify(input)}`;

describe("un appel vers un partage du réseau se demande sans qu'on l'attende", () => {
  // 203.0.113.7 : une adresse de documentation (RFC 5737), où personne ne répond. Sous Windows, `//poste/partage` est un partage
  // du réseau ; sur un Mac, `/net/poste` aussi.
  const far = process.platform === "darwin" ? "/net/203.0.113.7/share" : "//203.0.113.7/share";
  const calls = callsTo(far);
  if (windows) calls.push(["Bash", { command: "cat '\\\\203.0.113.7\\share\\notes'" }], ["Read", { file_path: "\\\\203.0.113.7\\share\\notes" }]);

  it("chaque appel, en moins de deux secondes", () => {
    const timed = calls.map((call) => {
      const start = performance.now();
      const effect = judged(call);
      return [label(call), effect, performance.now() - start < 2_000 ? "vite" : `${Math.round(performance.now() - start)} ms`];
    });
    assert.deepEqual(timed, calls.map((call) => [label(call), "ask", "vite"]));
  });

  it("par un lien de la copie aussi, sans suivre le lien", (t) => {
    const target = windows ? "\\\\203.0.113.7\\share" : far;
    try {
      symlinkSync(target, join(copy, "far"), "dir");
    } catch {
      t.skip("liens non permis sur ce poste");
      return;
    }
    const linked: Call[] = [["Bash", { command: "cat far/notes" }], ["Bash", { command: "ls far" }], ["Bash", { command: "cd far && ls" }],
      ["Read", { file_path: join(copy, "far", "notes") }], ["Grep", { pattern: "x", path: join(copy, "far") }]];
    const timed = linked.map((call) => {
      const start = performance.now();
      const effect = judged(call);
      return [label(call), effect, performance.now() - start < 2_000 ? "vite" : `${Math.round(performance.now() - start)} ms`];
    });
    assert.deepEqual(timed, linked.map((call) => [label(call), "ask", "vite"]));
    rmSync(join(copy, "far"));
  });
});

describe("un chemin hors de la copie se juge et se montre sans être lu", () => {
  // Chaque chemin que la porte donne au système se note : tous doivent être dans la copie.
  const fs = createRequire(import.meta.url)("node:fs") as Record<string, unknown>;
  const LOOKS = ["lstatSync", "statSync", "realpathSync", "readdirSync", "readlinkSync", "existsSync", "opendirSync", "accessSync"];
  const own = new Map<string, unknown>();
  const looked: string[] = [];
  const noted = (look: (...args: unknown[]) => unknown) => (...args: unknown[]): unknown => {
    looked.push(String(args[0]));
    return look(...args);
  };
  before(() => {
    for (const name of LOOKS) {
      const look = fs[name] as ((...args: unknown[]) => unknown) & { native?: (...args: unknown[]) => unknown };
      own.set(name, look);
      fs[name] = Object.assign(noted(look), look.native ? { native: noted(look.native) } : {});
    }
    syncBuiltinESMExports();
  });
  after(() => {
    for (const [name, look] of own) fs[name] = look;
    syncBuiltinESMExports();
  });

  // `.invalid` ne désigne aucun poste (RFC 2606).
  const calls = ["//host.invalid/share", ...(process.platform === "darwin" ? ["/net/host.invalid/share"] : [])].flatMap(callsTo);
  if (windows) calls.push(["Bash", { command: "cat '\\\\host.invalid\\share\\notes'" }], ["Read", { file_path: "\\\\host.invalid\\share\\notes" }]);
  // Au-dessus de la copie aussi : le dossier qui la porte est dehors.
  calls.push(...["cat ../elsewhere/notes", "ls ..", "cd .. && ls", "cd ../elsewhere && ls", "cat a.txt/../../elsewhere/notes"].map((command): Call => ["Bash", { command }]),
    ["Read", { file_path: join(copy, "..", "elsewhere", "notes") }]);
  const roots = [copy, realpathSync.native(copy)];
  const inside = (file: string): boolean => roots.some((at) => file === at || file.startsWith(at + sep));

  it("chaque appel se demande, et la porte ne lit que la copie", () => {
    looked.length = 0;
    assert.deepEqual(calls.map((call) => [label(call), judged(call)]), calls.map((call) => [label(call), "ask"]));
    assert.deepEqual(looked.filter((file) => !inside(file)), []);
    assert.ok(looked.length > 0, "la porte lit bien la copie");
  });

  it("un appel dans la copie se lit comme avant", () => {
    looked.length = 0;
    const calls: Call[] = [["Bash", { command: "cat a.txt" }], ["Read", { file_path: join(copy, "a.txt") }], ["Grep", { pattern: "x", path: copy }]];
    assert.deepEqual(calls.map(judged), ["allow", "allow", "allow"]);
    assert.deepEqual(looked.filter((file) => !inside(file)), []);
    assert.ok(looked.length > 0, "la porte lit bien la copie");
  });
});
