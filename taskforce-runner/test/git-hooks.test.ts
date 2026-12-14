import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { agentEnv } from "../src/agent.js";
import type { Claim } from "../src/api.js";
import { parseRunnerConfigFile, type RunnerConfig } from "../src/config.js";
import { finalizeCommits, revertFile } from "../src/git.js";
import { decideAll, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";
import { run } from "../src/proc.js";

/**
 * Les commits d'une mission ne lancent pas les hooks git du dépôt : ceux de l'agent, par son environnement, et ceux que
 * fait le runner, pour ce que l'agent a laissé et pour remettre un fichier comme avant.
 */

const DEFAULTS = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;

const config: RunnerConfig = {
  ...parseRunnerConfigFile({}), apiUrl: "http://127.0.0.1:1/api", clientId: "tf-runner-test", clientSecret: "s",
  home: "/tmp/tf", gateHome: "/tmp/tf-gate",
};

const claim: Claim = {
  runId: 7, issueId: 55, issueKey: "WEB-12", title: "Fix the footer", description: null, projectId: 12, projectName: "Website",
  workspaceSlug: "acme", repoFullName: "acme/website", model: null, sessionExpiresAt: "",
};

const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();

interface Hooked {
  dir: string;
  base: string;
  /** Les hooks qui ont tourné, dans l'ordre. */
  ran: () => string[];
}

/**
 * Un dépôt dont chaque hook de commit note son passage, rangé dans `.git/hooks` ou, comme le font des outils de
 * développement, dans un dossier du dépôt que `core.hooksPath` désigne.
 */
async function withHooks(where: ".git/hooks" | ".hooks", test: (repo: Hooked) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "tf-hooks-"));
  try {
    const dir = join(root, "repo");
    const log = join(root, "hooks.log");
    mkdirSync(dir);
    git(dir, "init", "--quiet", "-b", "main");
    for (const [key, value] of [["user.email", "tester@example.test"], ["user.name", "Tester"], ["core.autocrlf", "false"]] as const) {
      git(dir, "config", key, value);
    }
    writeFileSync(join(dir, "a.txt"), "one\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "first");
    const base = git(dir, "rev-parse", "HEAD");
    for (const name of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"]) {
      const hook = join(dir, where, name);
      mkdirSync(join(dir, where), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\necho ${name} >> '${log.split("\\").join("/")}'\n`);
      chmodSync(hook, 0o755);
    }
    if (where === ".hooks") git(dir, "config", "core.hooksPath", ".hooks");
    await test({ dir, base, ran: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []) });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

describe("les commits d'une mission : sans les hooks git du dépôt", () => {
  it("l'environnement de l'agent : `core.hooksPath` vers un chemin vide, à la suite des réglages git de la personne", () => {
    const own = agentEnv(config, { PATH: "/bin" });
    assert.deepEqual([own.GIT_CONFIG_COUNT, own.GIT_CONFIG_KEY_0, own.GIT_CONFIG_VALUE_0], ["1", "core.hooksPath", "/dev/null"]);
    const added = agentEnv(config, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Ada" });
    assert.deepEqual([added.GIT_CONFIG_COUNT, added.GIT_CONFIG_KEY_0, added.GIT_CONFIG_VALUE_0], ["2", "user.name", "Ada"]);
    assert.deepEqual([added.GIT_CONFIG_KEY_1, added.GIT_CONFIG_VALUE_1], ["core.hooksPath", "/dev/null"]);
  });

  for (const where of [".git/hooks", ".hooks"] as const) {
    it(`l'agent commite sans lancer les hooks de \`${where}\``, () => withHooks(where, async ({ dir, ran }) => {
      writeFileSync(join(dir, "a.txt"), "two\n");
      const commit = await run("git", ["-C", dir, "commit", "--quiet", "-am", "from the agent"], { env: agentEnv(config, process.env) });
      assert.equal(commit.code, 0, commit.stderr);
      assert.equal(git(dir, "log", "-1", "--format=%s"), "from the agent");
      assert.deepEqual(ran(), []);
      // Témoin : avec l'environnement de la personne, les mêmes hooks tournent.
      writeFileSync(join(dir, "a.txt"), "three\n");
      git(dir, "commit", "--quiet", "-am", "from the person");
      assert.deepEqual(ran(), ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"]);
    }));

    it(`le runner commite ce que l'agent a laissé, et remet un fichier, sans lancer les hooks de \`${where}\``, () => withHooks(where, async ({ dir, base, ran }) => {
      writeFileSync(join(dir, "a.txt"), "two\n");
      assert.equal(await finalizeCommits({ path: dir, branch: "main", base, baseSha: base }, claim), 1);
      const reverted = await revertFile(dir, base, "a.txt");
      assert.equal(git(dir, "rev-parse", "HEAD"), reverted.commit);
      assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "one\n");
      assert.deepEqual(ran(), []);
    }));
  }

  it("les règles par défaut : `git commit` tel quel s'autorise ; avec une autre configuration ou un autre dossier, il se demande", () => {
    const work = mkdtempSync(join(tmpdir(), "tf-rules-"));
    try {
      const effect = (command: string): string => decideAll(DEFAULTS, toolFacts("Bash", { command }, work)).effect;
      assert.equal(effect("git commit -m \"Fix the footer\""), "allow");
      for (const command of [
        "git -c core.hooksPath=.husky commit -m \"Fix the footer\"",
        "git --config-env=core.hooksPath=HOOKS commit -m \"Fix the footer\"",
        "git -C . commit -m \"Fix the footer\"",
        "git -C ../elsewhere commit -m \"Fix the footer\"",
        "GIT_CONFIG_COUNT=0 git commit -m \"Fix the footer\"",
        "env -u GIT_CONFIG_COUNT git commit -m \"Fix the footer\"",
        "export GIT_CONFIG_COUNT=0 && git commit -m \"Fix the footer\"",
        "unset GIT_CONFIG_COUNT; git commit -m \"Fix the footer\"",
        "git config core.hooksPath .husky && git commit -m \"Fix the footer\"",
      ]) {
        assert.equal(effect(command), "ask", command);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
