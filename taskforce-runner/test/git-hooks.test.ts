import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, it } from "node:test";

import { agentEnv } from "../src/agent.js";
import type { Claim } from "../src/api.js";
import { changedPaths, commitsSince, repoChanges, trackedFiles } from "../src/changes.js";
import { parseRunnerConfigFile, type RepoConfig, type RunnerConfig } from "../src/config.js";
import { finalizeCommits, openPullRequest, prepareWorktree, pushBranch, removeWorktree, reopenWorktree, revertFile, runSetup } from "../src/git.js";
import { decideAll, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";
import { resolveCommand, run } from "../src/proc.js";
import { ApprovedTests, runProjectTests } from "../src/tests.js";

/**
 * Les hooks git du dépôt pendant une mission (README, « Git hooks ») : aucun pour l'agent, aucun pour le git du runner, sauf
 * ceux du dossier `.git` du clone à la création du dossier de travail et au push. Ce que le projet lance garde les siens.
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

const HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-checkout", "post-index-change", "reference-transaction", "pre-push"];

const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const slashes = (path: string): string => path.split("\\").join("/");

/** Un dépôt neuf, et de quoi y commiter. */
function newRepo(dir: string): void {
  execFileSync("git", ["init", "--quiet", "-b", "main", dir]);
  for (const [key, value] of [["user.email", "tester@example.test"], ["user.name", "Tester"], ["core.autocrlf", "false"]] as const) {
    git(dir, "config", key, value);
  }
}

/** Chaque hook note son passage dans `log` ; `reference-transaction`, aussi les branches qu'il voit changer (`ref: …`). */
function writeHooks(dir: string, log: string): void {
  mkdirSync(dir, { recursive: true });
  for (const name of HOOKS) {
    const refs = name === "reference-transaction" ? `[ "$1" = committed ] && while read -r old new ref; do echo "ref: $ref" >> '${log}'; done\n` : "";
    writeFileSync(join(dir, name), `#!/bin/sh\necho ${name} >> '${log}'\n${refs}exit 0\n`);
    chmodSync(join(dir, name), 0o755);
  }
}

/** Un programme pour `core.fsmonitor`, que git lance en lisant l'index : il note son passage, et rend la valeur à régler. */
function fsmonitor(path: string, name: string, log: string): string {
  writeFileSync(path, `#!/bin/sh\necho ${name} >> '${log}'\nexit 1\n`);
  chmodSync(path, 0o755);
  return `'${slashes(path)}'`;
}

interface Hooked {
  root: string;
  /** Le clone, son dossier `.git` compris. */
  dir: string;
  repo: RepoConfig;
  base: string;
  log: string;
  /** Ce qui a tourné depuis le dernier appel, une fois chacun. */
  ran: () => string[];
}

/**
 * Un clone dont chaque hook note son passage, rangé dans `.git/hooks` ou, comme le font des outils de développement, dans un
 * dossier suivi que `core.hooksPath` désigne. Son origine a un commit d'avance : le fetch d'une mission y trouve du neuf.
 */
async function withHooks(where: ".git/hooks" | ".hooks", test: (repo: Hooked) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "tf-hooks-"));
  try {
    const [origin, dir, log] = [join(root, "origin.git"), join(root, "repo"), slashes(join(root, "hooks.log"))];
    execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
    newRepo(dir);
    git(dir, "remote", "add", "origin", origin);
    writeFileSync(join(dir, "a.txt"), "one\n");
    writeHooks(join(dir, where), log);
    const quiet = ["-c", `core.hooksPath=${devNull}`];
    git(dir, "add", "-A");
    git(dir, ...quiet, "commit", "--quiet", "-m", "first");
    git(dir, ...quiet, "push", "--quiet", "origin", "main");
    const base = git(dir, "rev-parse", "HEAD");
    const ahead = git(dir, "commit-tree", "-p", base, "-m", "from someone else", `${base}^{tree}`);
    git(dir, ...quiet, "push", "--quiet", "origin", `${ahead}:refs/heads/main`);
    git(dir, ...quiet, "update-ref", "refs/remotes/origin/main", base);
    if (where === ".hooks") git(dir, "config", "core.hooksPath", ".hooks");
    git(dir, "config", "core.fsmonitor", fsmonitor(join(root, "fsmonitor"), "fsmonitor", log));
    rmSync(log, { force: true });
    await test({
      root, dir, base, log, repo: { path: dir, baseBranch: "main", setup: [] },
      ran: () => {
        const names = existsSync(log) ? [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean))] : [];
        rmSync(log, { force: true });
        return names;
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * Un faux `gh`, trouvé avant celui de cet ordinateur : il change une branche par git, dans le dossier où on le lance, et
 * rend une adresse.
 */
async function withFakeGh(root: string, test: () => Promise<void>): Promise<void> {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const url = "https://github.com/acme/website/pull/1";
  writeFileSync(join(bin, "gh.cmd"), `@echo off\r\ngit update-ref refs/gh/seen HEAD\r\necho ${url}\r\n`);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\ngit update-ref refs/gh/seen HEAD\necho ${url}\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const before = process.env.PATH ?? "";
  process.env.PATH = [bin, ...before.split(delimiter).filter((folder) => !existsSync(join(folder, "gh.exe")))].join(delimiter);
  try {
    if (process.platform === "win32") assert.equal(resolveCommand("gh").file, join(bin, "gh.cmd"));
    await test();
  } finally {
    process.env.PATH = before;
  }
}

/** La vie d'une mission, par les fonctions du runner ; rend ce que chaque étape a lancé, et le dossier rouvert à la fin. */
async function missionLife({ root, repo, ran }: Hooked): Promise<{ steps: Record<string, string[]>; copy: string }> {
  const home = join(root, "home");
  const steps: Record<string, string[]> = {};
  const step = async <T>(name: string, what: () => Promise<T>): Promise<T> => {
    const value = await what();
    steps[name] = ran();
    return value;
  };
  const open = await step("prepare", () => prepareWorktree(repo, claim, home));
  writeFileSync(join(open.path, "a.txt"), "two\n");
  writeFileSync(join(open.path, "new.txt"), "new\n");
  const live = await step("live changes", () => repoChanges(open.path, open.baseSha, join(home, "tmp", "index")));
  assert.deepEqual(live.files.map((file) => file.path), ["a.txt", "new.txt"]);
  assert.equal(await step("commit", () => finalizeCommits(open, claim)), 1);
  await step("final state", async () => {
    assert.equal((await repoChanges(open.path, open.baseSha)).files.length, 2);
    assert.deepEqual(await changedPaths(open.path, open.baseSha), ["a.txt", "new.txt"]);
    assert.ok((await trackedFiles(open.path)).includes("new.txt"));
  });
  await step("a file put back", () => revertFile(open.path, open.baseSha, "a.txt"));
  await step("a new file put back", () => revertFile(open.path, open.baseSha, "new.txt"));
  await step("push", () => pushBranch(open, repo));
  assert.match(await step("pull request", () => openPullRequest(open, repo, claim, { facts: [], summary: "Done." }, home)), /\/pull\/1$/);
  await step("folder removed", () => removeWorktree(repo, open));
  const again = await step("reopen", () => reopenWorktree(repo, claim.runId, open.branch, open.baseSha, home));
  assert.equal(await step("read back", () => commitsSince(again.path, open.baseSha)), 3);
  return { steps, copy: again.path };
}

/** Témoin : lancés par la personne, dans le même dossier, les mêmes hooks tournent tous. */
function byThePerson({ root, dir, ran }: Hooked, copy: string): void {
  ran();
  writeFileSync(join(copy, "a.txt"), "three\n");
  git(copy, "commit", "--quiet", "-am", "from the person");
  git(copy, "push", "--quiet", "origin", "HEAD:refs/heads/by-the-person");
  git(dir, "worktree", "add", "--quiet", "--detach", join(root, "another"));
  assert.deepEqual(ran().filter((name) => !name.startsWith("ref: ")).sort(), [...HOOKS, "fsmonitor"].sort());
}

describe("les hooks git du dépôt pendant une mission", () => {
  it("le git du runner, hooks dans un dossier suivi : aucun ne tourne, de la préparation à la reprise", { timeout: 120_000 }, () => withHooks(".hooks", (hooked) => withFakeGh(hooked.root, async () => {
    const { steps, copy } = await missionLife(hooked);
    assert.deepEqual(Object.entries(steps).filter(([, names]) => names.length > 0), []);
    byThePerson(hooked, copy);
  })));

  it("le git du runner, hooks dans `.git/hooks` : seulement à la création du dossier et au push", { timeout: 120_000 }, () => withHooks(".git/hooks", (hooked) => withFakeGh(hooked.root, async () => {
    const { steps: { prepare = [], reopen = [], push = [], ...others }, copy } = await missionLife(hooked);
    assert.deepEqual(Object.entries(others).filter(([, names]) => names.length > 0), []);
    for (const names of [prepare, reopen]) {
      assert.ok(names.includes("post-checkout"), names.join(", "));
      assert.deepEqual(names.filter((name) => !/^(post-checkout|post-index-change|reference-transaction|ref: .*)$/.test(name)), []);
      // Le fetch qui précède a mis `origin/main` à jour sans lancer de hook.
      assert.ok(!names.includes("ref: refs/remotes/origin/main"), names.join(", "));
    }
    assert.ok(push.includes("pre-push"), push.join(", "));
    assert.deepEqual(push.filter((name) => !/^(pre-push|reference-transaction|ref: refs\/remotes\/origin\/tf\/.*)$/.test(name)), []);
    byThePerson(hooked, copy);
  })));

  it("un dépôt nu comme checkout : le dossier de la mission s'y crée, et les hooks du clone tournent", () => withHooks(".git/hooks", async ({ root, dir, log, ran }) => {
    const bare = join(root, "bare.git");
    execFileSync("git", ["clone", "--quiet", "--bare", git(dir, "remote", "get-url", "origin"), bare], { stdio: "ignore" });
    git(bare, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
    writeHooks(join(bare, "hooks"), log);
    ran();
    const open = await prepareWorktree({ path: bare, baseBranch: "main", setup: [] }, claim, join(root, "home"));
    assert.ok(existsSync(join(open.path, "a.txt")));
    assert.ok(ran().includes("post-checkout"));
  }));

  it("`setup` et les tests du projet gardent les hooks du dépôt : leur usage de git est l'affaire du projet", () => withHooks(".hooks", async ({ root, dir, base, ran }) => {
    await runSetup({ path: dir, branch: "main", base, baseSha: base }, [["git", "commit", "--allow-empty", "-m", "from setup"]]);
    assert.ok(ran().includes("pre-commit"));
    const tests = await runProjectTests("git commit --allow-empty -m tests", "acme/website", dir, 60_000, { ask: async () => true, approved: ApprovedTests.in(root) });
    assert.equal(tests.passed, true, tests.tail);
    assert.ok(ran().includes("pre-commit"));
  }));

  it("l'environnement de l'agent : trois réglages de git, à la suite de ceux de la personne", () => {
    const pairs = (env: NodeJS.ProcessEnv): Array<[string | undefined, string | undefined]> =>
      Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
    const own = [["core.hooksPath", devNull], ["core.fsmonitor", "false"], ["safe.bareRepository", "explicit"]];
    assert.deepEqual(pairs(agentEnv(config, { PATH: "/bin" })), own);
    assert.deepEqual(pairs(agentEnv(config, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Ada" })), [["user.name", "Ada"], ...own]);
  });

  for (const where of [".git/hooks", ".hooks"] as const) {
    it(`l'agent commite sans lancer les hooks de \`${where}\``, () => withHooks(where, async (hooked) => {
      const { dir, ran } = hooked;
      writeFileSync(join(dir, "a.txt"), "two\n");
      const commit = spawnSync("git", ["commit", "--quiet", "-am", "from the agent"], { cwd: dir, env: agentEnv(config, process.env), encoding: "utf8" });
      assert.equal(commit.status, 0, commit.stderr);
      assert.deepEqual(ran(), []);
      assert.equal(git(dir, "log", "-1", "--format=%s"), "from the agent");
      byThePerson(hooked, dir);
    }));
  }

  it("sous Windows, l'agent commite par Git Bash : git y lit le même réglage", { skip: process.platform !== "win32" }, () => withHooks(".hooks", async ({ dir }) => {
    const bash = join(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "..", "..", "..", "bin", "bash.exe");
    const seen = spawnSync(bash, ["-c", "git config core.hooksPath"], { cwd: dir, env: agentEnv(config, process.env), encoding: "utf8" });
    assert.equal(seen.stdout.trim(), devNull, seen.stderr);
  }));

  it("un dépôt imbriqué dans la copie : les mêmes réglages y valent, pour le git du runner et pour celui de l'agent", () => withHooks(".git/hooks", async ({ root, dir, log, ran }) => {
    const lib = join(dir, "lib");
    newRepo(lib);
    git(lib, "commit", "--quiet", "--allow-empty", "-m", "first");
    writeFileSync(join(lib, "b.txt"), "one\n");
    git(lib, "add", "-A");
    git(dir, "add", "lib");
    writeHooks(join(lib, ".git", "hooks"), log);
    git(lib, "config", "core.fsmonitor", fsmonitor(join(root, "lib-fsmonitor"), "lib-fsmonitor", log));
    for (const args of [["status"], ["diff"], ["add", "-A"]]) {
      ran();
      const own = await run("git", ["-C", dir, ...args]);
      assert.equal(own.code, 0, own.stderr);
      const agent = spawnSync("git", args, { cwd: dir, env: agentEnv(config, process.env), encoding: "utf8" });
      assert.equal(agent.status, 0, agent.stderr);
      assert.deepEqual(ran(), [], args.join(" "));
      // Témoin : lancée par la personne, la même commande suit les réglages du dépôt imbriqué.
      git(dir, ...args);
      assert.ok(ran().includes("lib-fsmonitor"), args.join(" "));
    }
  }));

  it("un dossier de la copie qui ressemble à un dépôt nu : le git de l'agent ne le prend pas pour un dépôt", () => withHooks(".hooks", async ({ dir }) => {
    const lib = join(dir, "lib");
    execFileSync("git", ["init", "--quiet", "--bare", lib]);
    const status = (env: NodeJS.ProcessEnv) => spawnSync("git", ["rev-parse", "--git-dir"], { cwd: lib, env, encoding: "utf8" });
    assert.match(status(agentEnv(config, process.env)).stderr, /cannot use bare repository/);
    assert.equal(status(process.env).stdout.trim(), ".");
  }));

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
        "git init --template=hooks",
      ]) {
        assert.equal(effect(command), "ask", command);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
