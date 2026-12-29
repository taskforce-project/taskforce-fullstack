import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { agentEnv, runAgent } from "../src/agent.js";
import type { Claim } from "../src/api.js";
import { changedPaths, commitsSince, repoChanges, trackedFiles } from "../src/changes.js";
import { parseRunnerConfigFile, type RepoConfig, type RunnerConfig } from "../src/config.js";
import { DeclaredHooksOff } from "../src/git-hooks.js";
import { finalizeCommits, openPullRequest, prepareWorktree, pushBranch, removeWorktree, reopenWorktree, revertFile, runSetup } from "../src/git.js";
import { decideAll, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { toolFacts } from "../src/harness/facts.js";
import { resolveCommand, run } from "../src/proc.js";
import { ApprovedTests, runProjectTests } from "../src/tests.js";

/**
 * Les hooks git du dépôt pendant une mission (README, « Git hooks ») : aucun, ni pour l'agent, ni pour le git du runner. Ce
 * que le projet lance garde les siens.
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

/** Depuis git 2.54, un hook se déclare aussi dans les réglages, sans fichier. Avant, git lit ces clés et n'en fait rien. */
const [major = 0, minor = 0] = (execFileSync("git", ["--version"], { encoding: "utf8" }).match(/\d+/g) ?? []).map(Number);
const DECLARED_HOOKS_RUN = major > 2 || (major === 2 && minor >= 54);

/** Où les hooks d'un dépôt se rangent : deux dossiers, et ses réglages. */
const PLACES = [".hooks", ".git/hooks", "settings"] as const;
const skipped = (where: (typeof PLACES)[number]) => ({ skip: where === "settings" && !DECLARED_HOOKS_RUN });

/** Un dépôt neuf, et de quoi y commiter. */
function newRepo(dir: string): void {
  execFileSync("git", ["init", "--quiet", "-b", "main", dir]);
  for (const [key, value] of [["user.email", "tester@example.test"], ["user.name", "Tester"], ["core.autocrlf", "false"]] as const) {
    git(dir, "config", key, value);
  }
}

/** Chaque hook note son passage dans `log`. */
function writeHooks(dir: string, log: string): void {
  mkdirSync(dir, { recursive: true });
  for (const name of HOOKS) {
    writeFileSync(join(dir, name), `#!/bin/sh\necho ${name} >> '${log}'\nexit 0\n`);
    chmodSync(join(dir, name), 0o755);
  }
}

/** Les mêmes, déclarés dans les réglages du dépôt. */
function declareHooks(dir: string, log: string): void {
  for (const name of HOOKS) {
    git(dir, "config", `hook.note-${name}.command`, `note() { echo ${name} >> '${log}'; }; note`);
    git(dir, "config", `hook.note-${name}.event`, name);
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
 * Un clone dont chaque hook note son passage, rangé dans `.git/hooks`, déclaré dans ses réglages ou, comme le font des outils
 * de développement, dans un dossier suivi que `core.hooksPath` désigne. Son origine a un commit d'avance : le fetch d'une
 * mission y trouve du neuf.
 */
async function withHooks(where: (typeof PLACES)[number], test: (repo: Hooked) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "tf-hooks-"));
  try {
    const [origin, dir, log] = [join(root, "origin.git"), join(root, "repo"), slashes(join(root, "hooks.log"))];
    execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
    newRepo(dir);
    git(dir, "remote", "add", "origin", origin);
    writeFileSync(join(dir, "a.txt"), "one\n");
    if (where === "settings") declareHooks(dir, log);
    else writeHooks(join(dir, where), log);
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

/** Le faux Claude Code de conversation.test.ts, lancé comme celui qu'installe npm. */
function fakeClaudeCode(dir: string): string {
  const script = fileURLToPath(new URL("./fixtures/conversation-agent.mjs", import.meta.url));
  const windows = process.platform === "win32";
  const path = join(dir, windows ? "agent.cmd" : "agent.sh");
  writeFileSync(path, windows ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(path, 0o755);
  return path;
}

/** L'environnement du git de l'agent, tel que `runAgent` le prépare dans `dir`. */
async function gitOfAgent({ root, dir }: Pick<Hooked, "root" | "dir">): Promise<NodeJS.ProcessEnv> {
  return agentEnv(config, process.env, undefined, await new DeclaredHooksOff(join(root, "hooks.gitconfig"), dir).update());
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
  assert.match(await step("pull request", () => openPullRequest(open, repo, claim, { title: "WEB-12: Fix", body: "Done." }, home)), /\/pull\/1$/);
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
  assert.deepEqual(ran().sort(), [...HOOKS, "fsmonitor"].sort());
}

describe("les hooks git du dépôt pendant une mission", () => {
  for (const where of PLACES) {
    it(`le git du runner, hooks dans \`${where}\` : aucun ne tourne, de la préparation à la reprise`, { timeout: 120_000, ...skipped(where) }, () => withHooks(where, (hooked) => withFakeGh(hooked.root, async () => {
      const { steps, copy } = await missionLife(hooked);
      assert.deepEqual(Object.entries(steps).filter(([, names]) => names.length > 0), []);
      byThePerson(hooked, copy);
    })));
  }

  it("un dépôt nu comme checkout : le dossier de la mission s'y crée, sans lancer ses hooks", () => withHooks(".git/hooks", async ({ root, dir, log, ran }) => {
    const bare = join(root, "bare.git");
    execFileSync("git", ["clone", "--quiet", "--bare", git(dir, "remote", "get-url", "origin"), bare], { stdio: "ignore" });
    git(bare, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
    writeHooks(join(bare, "hooks"), log);
    ran();
    const open = await prepareWorktree({ path: bare, baseBranch: "main", setup: [] }, claim, join(root, "home"));
    assert.ok(existsSync(join(open.path, "a.txt")));
    assert.deepEqual(ran(), []);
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

  it("un hook déclaré dans les réglages de git se coupe par son nom, pour le git du runner et pour celui de l'agent", () => withHooks(".hooks", async ({ root, dir }) => {
    // Lu dans l'environnement de chacun : la version de git n'y change rien.
    const names = ["lint", "Lint", "with.dot", "with space", "a=b", "quote\"d", "back\\slash", "é"];
    for (const name of names) git(dir, "config", `hook.${name}.command`, "true");
    git(dir, "config", "hook.lint.enabled", "true");
    const env = await gitOfAgent({ root, dir });
    for (const name of names) {
      const enabled = ["config", "--get", `hook.${name}.enabled`];
      assert.equal((await run("git", ["-C", dir, ...enabled])).stdout.trim(), "false", name);
      assert.equal((await run("git", enabled, { cwd: dir })).stdout.trim(), "false", name);
      assert.equal(spawnSync("git", enabled, { cwd: dir, env, encoding: "utf8" }).stdout.trim(), "false", name);
    }
  }));

  it("un hook déclaré pendant que l'agent travaille se coupe aussi, une fois l'action finie", () => withHooks(".hooks", async ({ root, dir }) => {
    git(dir, "config", "hook.lint.command", "true");
    const home = join(root, "home");
    const agent = { ...config.agent, command: fakeClaudeCode(root), auth: "api-key" as const };
    process.env.ANTHROPIC_API_KEY ??= "test-key-not-used";
    const outcome = await runAgent({ ...config, home, agent }, { ...claim, title: "declare-a-hook" }, dir, "token", { mode: "repo", branch: "main", rules: DEFAULTS }, {
      requestApproval: async () => { throw new Error("no approval expected"); },
      approvalStatus: async () => { throw new Error("no approval expected"); },
      events: async () => undefined,
    });
    assert.match(outcome.text, /heard=lint: false, late: false$/);
    assert.deepEqual(readdirSync(join(home, "tmp")), []);
  }));

  for (const where of PLACES) {
    it(`l'agent commite sans lancer les hooks de \`${where}\``, skipped(where), () => withHooks(where, async (hooked) => {
      const { dir, ran } = hooked;
      writeFileSync(join(dir, "a.txt"), "two\n");
      const commit = spawnSync("git", ["commit", "--quiet", "-am", "from the agent"], { cwd: dir, env: await gitOfAgent(hooked), encoding: "utf8" });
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

  it("le runner ne pousse que la branche de la mission : celle d'un dépôt imbriqué dans la copie reste là", () => withHooks(".hooks", async ({ root, dir, repo }) => {
    git(dir, "config", "push.recurseSubmodules", "on-demand");
    const open = await prepareWorktree(repo, claim, join(root, "home"));
    const [lib, origin] = [join(open.path, "lib"), join(root, "lib.git")];
    execFileSync("git", ["init", "--quiet", "--bare", origin]);
    newRepo(lib);
    git(lib, "checkout", "--quiet", "-b", open.branch);
    git(lib, "remote", "add", "origin", origin);
    git(lib, "commit", "--quiet", "--allow-empty", "-m", "first");
    git(lib, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    git(lib, "commit", "--quiet", "--allow-empty", "-m", "second");
    assert.equal(await finalizeCommits(open, claim), 1);
    // Témoin : avec les réglages de la personne, le même push enverrait les deux.
    assert.match(spawnSync("git", ["-C", open.path, "push", "--dry-run", "origin", open.branch], { encoding: "utf8" }).stderr, /Pushing submodule 'lib'/);
    await pushBranch(open, repo);
    assert.equal(git(origin, "for-each-ref", "--format=%(refname:short)"), "main");
  }));

  it("le commit que la carte a montré part, pas la branche telle qu'elle est au moment de pousser", () => withHooks(".hooks", async ({ root, repo }) => {
    const open = await prepareWorktree(repo, claim, join(root, "home"));
    writeFileSync(join(open.path, "a.txt"), "shown\n");
    assert.equal(await finalizeCommits(open, claim), 1);
    const shown = git(open.path, "rev-parse", "HEAD");
    git(open.path, "commit", "--quiet", "--allow-empty", "-m", "after the card");
    await pushBranch(open, repo, shown);
    assert.equal(git(join(root, "origin.git"), "rev-parse", `refs/heads/${open.branch}`), shown);
  }));

  it("la branche part à l'adresse vérifiée, même si `origin` pointe ailleurs entre le contrôle et l'envoi", () => withHooks(".hooks", async ({ root, repo }) => {
    const open = await prepareWorktree(repo, claim, join(root, "home"));
    writeFileSync(join(open.path, "a.txt"), "shown\n");
    assert.equal(await finalizeCommits(open, claim), 1);
    const shown = git(open.path, "rev-parse", "HEAD");
    const address = git(open.path, "remote", "get-url", "--push", "origin");
    const elsewhere = join(root, "elsewhere.git");
    execFileSync("git", ["init", "--quiet", "--bare", elsewhere]);
    git(open.path, "remote", "set-url", "origin", elsewhere);
    await pushBranch(open, repo, shown, address);
    assert.equal(git(join(root, "origin.git"), "rev-parse", `refs/heads/${open.branch}`), shown);
    assert.equal(git(elsewhere, "for-each-ref"), "");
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
        "git -c core.hooksPath=.hooks commit -m \"Fix the footer\"",
        "git --config-env=core.hooksPath=HOOKS commit -m \"Fix the footer\"",
        "git -C . commit -m \"Fix the footer\"",
        "git -C ../elsewhere commit -m \"Fix the footer\"",
        "GIT_CONFIG_COUNT=0 git commit -m \"Fix the footer\"",
        "env -u GIT_CONFIG_COUNT git commit -m \"Fix the footer\"",
        "export GIT_CONFIG_COUNT=0 && git commit -m \"Fix the footer\"",
        "unset GIT_CONFIG_COUNT; git commit -m \"Fix the footer\"",
        "git config core.hooksPath .hooks && git commit -m \"Fix the footer\"",
        "git init --template=hooks",
      ]) {
        assert.equal(effect(command), "ask", command);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
