import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { decideAll, type Effect, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";

/**
 * Le travail de l'agent, ce sont les fichiers de la copie et son dépôt à elle. Un dossier `.git`, où qu'il soit, et une
 * commande git lancée sous un autre `HEAD` que celui de la copie reviennent à la personne, avec les règles par défaut.
 */

const RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WINDOWS = process.platform === "win32";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tf-git-folder-")));
const work = join(root, "copy");
const lib = join(work, "lib");
const other = join(work, "other");

before(() => {
  // Un dossier nommé `HEAD` (ou `Head`, où la casse ne compte pas) n'est qu'un dossier.
  for (const dir of [join(work, "src", "HEAD"), join(lib, "deep"), other]) mkdirSync(dir, { recursive: true });
  // Le dépôt de la copie, un worktree ; un `HEAD` à côté n'y change rien.
  for (const file of [join(work, ".git"), join(work, "HEAD"), join(lib, "HEAD")]) writeFileSync(file, "note\n");
  symlinkSync(join(root, "nowhere"), join(other, "HEAD"), "junction");
});
after(() => rmSync(root, { recursive: true, force: true }));

const file = (tool: string, path: string): Effect =>
  decideAll(RULES, toolFacts(tool, { [tool === "NotebookEdit" ? "notebook_path" : "file_path"]: join(work, path) }, work)).effect;
const bash = (command: string, cwd = work): Effect => decideAll(RULES, toolFacts("Bash", { command }, work, cwd)).effect;

describe("un dossier .git de la copie se demande, où qu'il soit", () => {
  for (const path of [".git", ".GIT", "lib/.git/config", "lib/.GIT/config", "src/a/b/.Git/note", "lib/.git"]) {
    it(`écrire et lire ${path}`, () => {
      for (const tool of ["Write", "Edit", "NotebookEdit", "Read"]) assert.equal(file(tool, path), "ask", tool);
    });
  }

  it("une recherche dans un tel dossier", () => {
    const search = (path: string): Effect => decideAll(RULES, toolFacts("Grep", { pattern: "x", path }, work)).effect;
    assert.equal(search("lib/.git"), "ask");
    assert.equal(search("lib/.GIT/hooks"), "ask");
    assert.equal(search("lib"), "allow");
  });

  it("les fichiers dont le nom commence de même restent le travail de l'agent", () => {
    for (const path of ["src/.gitignore", ".gitattributes", ".github/workflows/ci.yml", "src/a.git/note", "src/.gitkeep"]) {
      assert.equal(file("Write", path), "allow", path);
    }
  });

  it("un mot d'une commande, quelle que soit la casse", () => {
    for (const command of ["git add .git", "git add .GIT", "cat .Git", "cat lib/.git/config", "git add lib/.GIT"]) {
      assert.equal(bash(command), "ask", command);
    }
    for (const command of ["git add .gitignore", "cat src/.gitignore"]) assert.equal(bash(command), "allow", command);
  });

  it("sous Windows : un nom que Windows lit comme .git", { skip: !WINDOWS }, () => {
    for (const name of [".git.", ".git ", ".git::$DATA", "lib\\.git.\\config", "lib\\.git::$INDEX_ALLOCATION\\config"]) {
      // Sans `join`, qui ne garde pas toujours ces noms tels quels.
      const input = { file_path: `${work}\\${name}`, content: "x" };
      assert.equal(decideAll(RULES, toolFacts("Write", input, work)).effect, "ask", name);
    }
  });

  it("sous Windows : le nom court d'un .git qui existe", { skip: !WINDOWS }, (t) => {
    if (!existsSync(join(work, "GIT~1"))) {
      t.skip("ce disque ne donne pas de noms courts");
      return;
    }
    assert.equal(file("Write", "GIT~1"), "ask");
    assert.equal(toolFacts("Write", { file_path: join(work, "GIT~1") }, work)[0]?.path, ".git");
  });
});

describe("une commande git travaille sur le dépôt de la copie", () => {
  it("sous un dossier qui porte un HEAD, elle se demande", () => {
    for (const command of ["cd lib && git add x", "cd lib/deep && git status", "cd lib && git commit -m x", "cd other && git add x"]) {
      assert.equal(bash(command), "ask", command);
    }
  });

  it("aussi quand un cd d'avant y a mené", () => {
    assert.equal(bash("git add x", lib), "ask");
    assert.equal(bash("git diff", join(lib, "deep")), "ask");
    assert.equal(bash("cd .. && git add x", lib), "allow");
  });

  it("ailleurs dans la copie, elle suit les règles", () => {
    for (const command of ["git add x", "git add lib/x", "cd src && git add x", "cd src && git commit -m x"]) {
      assert.equal(bash(command), "allow", command);
    }
    // Une autre commande que git n'en dépend pas.
    assert.equal(bash("cd lib && cat x"), "allow");
  });
});
