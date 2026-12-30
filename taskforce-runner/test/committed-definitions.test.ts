import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import { committedTestDefinitions } from "../src/changes.js";
import { CHANGES_UNREAD } from "../src/test-definitions.js";

/** Un dépôt de l'essai : un commit de base, puis un commit de la branche ; rend le dossier et les deux SHA. */
function repo(base: Record<string, string>, branch: Record<string, string>): { dir: string; start: string; head: string } {
  const dir = mkdtempSync(join(tmpdir(), "tf-defs-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Ada Example", "-c", "user.email=ada@example.test", "-C", dir, ...args], { encoding: "utf8" }).trim();
  const write = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  git("init", "-q", "-b", "main");
  write(base);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const start = git("rev-parse", "HEAD");
  write(branch);
  git("add", "-A");
  git("commit", "-q", "-m", "branch");
  return { dir, start, head: git("rev-parse", "HEAD") };
}

const PACKAGE = JSON.stringify({ scripts: { test: "node scripts/run-tests.js" } });

describe("ce qui définit les tests se lit dans les commits, et ce qui ne se lit pas se dit", () => {
  it("lit package.json tel qu'il est commité, quel que soit le disque", async () => {
    const { dir, start, head } = repo({ "package.json": PACKAGE, "scripts/run-tests.js": "a\n" }, { "scripts/run-tests.js": "b\n" });
    try {
      writeFileSync(join(dir, "package.json"), "{");
      rmSync(join(dir, ".git", "index"));
      assert.deepEqual(await committedTestDefinitions(dir, start, head, "npm test"),
        { definitions: ["package.json", "scripts/run-tests.js"], definitionChanged: ["scripts/run-tests.js"] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("un package.json commité qui ne se lit pas donne le repère, jamais une liste vide", async () => {
    const { dir, start, head } = repo({ "package.json": PACKAGE, "scripts/run-tests.js": "a\n" }, { "package.json": "{", "src/a.js": "x\n" });
    try {
      assert.deepEqual((await committedTestDefinitions(dir, start, head, "npm test")).definitionChanged, [CHANGES_UNREAD, "package.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("des commits qui ne se lisent pas donnent le repère", async () => {
    const { dir, start } = repo({ "package.json": PACKAGE }, { "src/a.js": "x\n" });
    try {
      assert.deepEqual(await committedTestDefinitions(dir, start, "0".repeat(40), "npm test"), { definitions: [], definitionChanged: [CHANGES_UNREAD] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("plus de vingt package.json : celui de la racine d'abord, et une liste coupée se dit", () => {
  it("le script de la racine se lit, et le repère dit que les autres ne l'ont pas été", async () => {
    const apps = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`apps/a${String(i).padStart(2, "0")}/package.json`, "{}"]));
    const { dir, start, head } = repo({ ...apps, "package.json": PACKAGE, "scripts/run-tests.js": "a\n" }, { "scripts/run-tests.js": "b\n" });
    try {
      assert.deepEqual((await committedTestDefinitions(dir, start, head, "npm test")).definitionChanged, [CHANGES_UNREAD, "scripts/run-tests.js"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("les réglages du gestionnaire de paquets définissent les tests", () => {
  for (const name of [".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs"]) {
    it(`${name}, à la racine et dans un paquet`, async () => {
      const { dir, start, head } = repo({ "package.json": PACKAGE }, { [name]: "x\n", [`packages/web/${name}`]: "x\n" });
      try {
        assert.deepEqual((await committedTestDefinitions(dir, start, head, "npm test")).definitionChanged, [name, `packages/web/${name}`].sort());
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
