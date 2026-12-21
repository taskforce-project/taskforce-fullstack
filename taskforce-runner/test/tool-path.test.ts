import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { elsewhere, place, toolPath, type Machine } from "../src/harness/tool-path.js";

/**
 * Le chemin qu'un outil de Claude Code utilise, lu comme la CLI 2.1.312 le lit (vérifié sous Windows, dans des dossiers
 * jetables). Les deux façons d'écrire un chemin se jouent sur chaque poste.
 */

const WINDOWS: Machine = { home: "C:\\Users\\ada", windows: true };
const UNIX: Machine = { home: "/home/ada", windows: false };

describe("le chemin qu'un outil utilise, sous Windows", () => {
  const cases: Array<[string, string, string, boolean]> = [
    // écrit, depuis, utilisé, sûr
    ["src", "C:\\work", "C:\\work\\src", true],
    ["src/app.ts", "C:\\work", "C:\\work\\src\\app.ts", true],
    ["src", "C:\\work\\docs", "C:\\work\\docs\\src", true],
    ["..", "C:\\work\\docs", "C:\\work", true],
    ["", "C:\\work\\docs", "C:\\work\\docs", true],
    ["  ", "C:\\work\\docs", "C:\\work\\docs", true],
    // Les blancs autour ne comptent pas, quels qu'ils soient.
    [" src ", "C:\\work", "C:\\work\\src", true],
    ["\tD:\\notes\n", "C:\\work", "D:\\notes", true],
    ["\u00a0\ufeffD:/notes", "C:\\work", "D:\\notes", true],
    [".. ", "C:\\work", "C:\\", true],
    // Le dossier personnel.
    ["~", "C:\\work", "C:\\Users\\ada", true],
    ["~/", "C:\\work", "C:\\Users\\ada", true],
    ["~/notes", "C:\\work", "C:\\Users\\ada\\notes", true],
    [" ~/notes/../drafts ", "C:\\work", "C:\\Users\\ada\\drafts", true],
    // Un lecteur, comme Git Bash l'écrit ; sans lecteur, celui du dossier courant.
    ["/c/notes", "C:\\work", "C:\\notes", true],
    ["/d/notes/2026", "C:\\work", "D:\\notes\\2026", true],
    ["/notes", "C:\\work", "C:\\notes", true],
    ["\\notes\\", "D:\\work", "D:\\notes", true],
    // Une variable d'environnement n'est pas remplacée : c'est un nom.
    ["$types/app.d.ts", "C:\\work", "C:\\work\\$types\\app.d.ts", true],
    ["%TEMP%\\app", "C:\\work", "C:\\work\\%TEMP%\\app", true],
    ["docs/a.b/c d.txt", "C:\\work", "C:\\work\\docs\\a.b\\c d.txt", true],
    // Ce que Windows ou un autre programme lirait autrement n'est pas sûr.
    ["src.", "C:\\work", "C:\\work\\src.", false],
    ["src /app.ts", "C:\\work", "C:\\work\\src \\app.ts", false],
    ["src.../app.ts", "C:\\work", "C:\\work\\src...\\app.ts", false],
    ["src:notes", "C:\\work", "C:\\work\\src:notes", false],
    ["app.ts::$DATA", "C:\\work", "C:\\work\\app.ts::$DATA", false],
    ["~/notes.", "C:\\work", "C:\\Users\\ada\\notes.", false],
    ["~notes", "C:\\work", "C:\\work\\~notes", false],
    ["~\\notes", "C:\\work", "C:\\work\\~\\notes", false],
    ["src\0", "C:\\work", "C:\\work\\src\0", false],
    // Depuis le dossier courant d'un lecteur, que chaque programme garde à part.
    ["C:src", "C:\\work", "C:\\work\\src", false],
    ["C:..\\notes", "C:\\work", "C:\\notes", false],
    // Un caractère que personne ne voit.
    ["no\u200ctes", "C:\\work", "C:\\work\\no\u200ctes", false],
  ];
  for (const [given, cwd, path, sure] of cases) {
    it(`${JSON.stringify(given)} depuis ${cwd} -> ${JSON.stringify(path)}${sure ? "" : ", pas sûr"}`, () => {
      assert.deepEqual(toolPath(given, cwd, WINDOWS), { path, sure });
    });
  }
});

describe("le chemin qu'un outil utilise, ailleurs", () => {
  const cases: Array<[string, string, boolean]> = [
    ["src", "/work/src", true],
    [" /srv/notes\n", "/srv/notes", true],
    [".. ", "/", true],
    ["~", "/home/ada", true],
    ["~/notes", "/home/ada/notes", true],
    // Ni lecteur, ni nom que le système lirait autrement.
    ["/c/notes", "/c/notes", true],
    ["src./a:b", "/work/src./a:b", true],
    ["$types", "/work/$types", true],
    ["~notes", "/work/~notes", false],
    ["no\u200etes", "/work/no\u200etes", false],
  ];
  for (const [given, path, sure] of cases) {
    it(`${JSON.stringify(given)} -> ${JSON.stringify(path)}${sure ? "" : ", pas sûr"}`, () => {
      assert.deepEqual(toolPath(given, "/work", UNIX), { path, sure });
    });
  }
});

describe("où tombe un fichier", () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tf-place-")));
  const work = join(root, "copy");
  const other = join(root, "other");
  const windows = process.platform === "win32";
  before(() => {
    mkdirSync(join(work, "src", "longfoldername"), { recursive: true });
    mkdirSync(other);
    writeFileSync(join(work, "src", "app.ts"), "");
    symlinkSync(other, join(work, "src", "linked"), "junction");
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it("dans la copie, son chemin relatif ; la copie elle-même, « . »", () => {
    assert.deepEqual(place(join(work, "src", "app.ts"), work), { path: "src/app.ts", inside: true });
    assert.deepEqual(place(join(work, "src", "new", "file.ts"), work), { path: "src/new/file.ts", inside: true });
    assert.deepEqual(place(work, work), { path: ".", inside: true });
  });

  it("un chemin trop long pour un dépôt ne se suit pas : il n'est pas dans la copie", () => {
    const long = join(work, "a/".repeat(2_100));
    assert.deepEqual(place(long, work), { path: long, inside: false });
    assert.equal(place(join(work, "a/".repeat(300)), work).inside, true);
    // En octets, Linux s'arrête à 4 095, et macOS à 1 023 ; Windows lit celui-ci.
    assert.equal(place(join(work, "é/".repeat(1_900)), work).inside, windows);
  });

  it("une suite de liens sans fin ne se suit pas", (t) => {
    try {
      symlinkSync(join(work, "there"), join(work, "here"), "junction");
      symlinkSync(join(work, "here"), join(work, "there"), "junction");
    } catch {
      t.skip("liens non permis sur ce poste");
      return;
    }
    for (const file of [join(work, "here"), join(work, "here", "a.txt")]) assert.deepEqual(place(file, work), { path: file, inside: false });
  });

  it("dehors, son chemin réel entier, aussi par un lien de la copie", () => {
    assert.deepEqual(place(other, work), { path: other, inside: false });
    assert.deepEqual(place(join(work, "src", "linked", "a.txt"), work), { path: join(other, "a.txt"), inside: false });
    assert.deepEqual(place(`${work}-2`, work), { path: `${work}-2`, inside: false });
  });

  it("par un lien où rien n'existe encore : là où il mène", (t) => {
    const missing = join(other, "missing");
    try {
      symlinkSync(missing, join(work, "later"), "junction");
    } catch {
      t.skip("liens non permis sur ce poste");
      return;
    }
    assert.deepEqual(place(join(work, "later"), work), { path: missing, inside: false });
    assert.deepEqual(place(join(work, "later", "a.txt"), work), { path: join(missing, "a.txt"), inside: false });
  });

  it("sous Windows, la casse et le nom court ne changent pas le dossier", { skip: !windows }, () => {
    assert.deepEqual(place(join(work.toUpperCase(), "SRC", "APP.TS"), work), { path: "src/app.ts", inside: true });
    if (existsSync(join(work, "src", "LONGFO~1"))) {
      assert.deepEqual(place(join(work, "src", "LONGFO~1"), work), { path: "src/longfoldername", inside: true });
    }
  });

  it("un chemin du réseau est ailleurs, et ne se suit pas, sauf sur le partage de la copie", () => {
    // 203.0.113.7 : une adresse de documentation (RFC 5737), où personne ne répond.
    const remote = "\\\\203.0.113.7\\share\\notes";
    if (windows) {
      const start = performance.now();
      assert.deepEqual(place(remote, work), { path: remote, inside: false });
      assert.ok(performance.now() - start < 2_000, "le réseau n'est pas attendu");
      assert.equal(elsewhere(`\\\\?\\${work}`, work), true);
      assert.equal(elsewhere("\\\\nas\\team\\copy\\src", "\\\\NAS\\team\\copy"), false);
    }
    assert.equal(elsewhere(remote, work), windows);
    assert.equal(elsewhere(join(work, "src"), work), false);
  });
});
