import assert from "node:assert/strict";
import childProcess, { execFileSync, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { agentEnv } from "../src/agent.js";
import { repoChanges } from "../src/changes.js";
import { withoutCdpath, withoutTaskforce } from "../src/child-env.js";
import { parseRunnerConfigFile } from "../src/config.js";
import { revertFile, runSetup } from "../src/git.js";
import { killTree, resolveCommand, run } from "../src/proc.js";
import { ApprovedTests, runProjectTests } from "../src/tests.js";

/**
 * Chaque processus que le runner lance reçoit l'environnement de la personne, sans les variables du runner (child-env.ts).
 * Les variables d'ici sont factices, comme celles que l'app de bureau donne à son runner.
 */

const FAKE: Record<string, string> = {
  TASKFORCE_API_URL: "http://127.0.0.1:1/api", TASKFORCE_RUNNER_CLIENT_ID: "tf-runner-test", TASKFORCE_RUNNER_CLIENT_SECRET: "fake-for-the-test",
  TASKFORCE_RUNNER_HOME: "/tmp/tf-runner", TASKFORCE_GATE_HOME: "/tmp/tf-gate", TF_CHILD_ENV_WITNESS: "kept",
};
/** Les variables du runner que voit un processus, ou « none » ; et le témoin, une variable de la personne. */
const SEEN = "const own = Object.keys(process.env).filter((k) => /^TASKFORCE_/i.test(k)); console.log((own.join(' ') || 'none') + ' ' + process.env.TF_CHILD_ENV_WITNESS)";

describe("l'environnement des processus que le runner lance", () => {
  const previous = Object.fromEntries(Object.keys(FAKE).map((key) => [key, process.env[key]]));
  const home = mkdtempSync(join(tmpdir(), "tf-child-env-"));
  before(() => { Object.assign(process.env, FAKE); });
  after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });

  it("une variable du runner, quelle que soit sa casse, n'en fait pas partie ; celles de la personne, si", () => {
    assert.deepEqual(withoutTaskforce({ PATH: "/bin", taskforce_runner_home: "x", TASKFORCE_GATE_HOME: "y", MY_TASKFORCE_: "z" }),
      { PATH: "/bin", MY_TASKFORCE_: "z" });
  });

  it("un programme, git compris", async () => {
    assert.equal((await run("node", ["-e", SEEN])).stdout.trim(), "none kept");
    const git = await run("git", ["-c", "alias.seen=!env", "seen"]);
    assert.equal(git.code, 0, git.stderr);
    assert.deepEqual(git.stdout.split(/\r?\n/).filter((line) => /^TASKFORCE_/i.test(line)), []);
    // Témoin : donné tel quel, l'environnement du runner descendrait entier.
    assert.match((await run("node", ["-e", SEEN], { env: process.env })).stdout, /TASKFORCE_RUNNER_CLIENT_SECRET/);
  });

  it("git, quand le runner lui donne une variable de plus : le suivi en direct, et un fichier remis sans télécharger ses fichiers LFS", async () => {
    const [repo, trace] = [join(home, "repo"), join(home, "trace.json")];
    const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    execFileSync("git", ["init", "--quiet", repo]);
    git("config", "user.email", "t@example.test");
    git("config", "user.name", "T");
    for (const files of [{ "a.txt": "one\n" }, { "a.txt": "two\n", ".lfsconfig": "[lfs]\n\tlocksverify = false\n" }]) {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
      git("add", "-A");
      git("commit", "--quiet", "-m", "x");
    }
    const start = git("rev-parse", "HEAD~1");
    /** Parmi ces variables, celles que les commandes git de `what` ont reçues : git les dit dans sa trace. */
    const received = async (what: () => Promise<unknown>): Promise<string[]> => {
      process.env.GIT_TRACE2_EVENT = trace;
      process.env.GIT_TRACE2_ENV_VARS = [...Object.keys(FAKE), "GIT_INDEX_FILE", "GIT_LFS_SKIP_SMUDGE"].join(",");
      await what().finally(() => ["GIT_TRACE2_EVENT", "GIT_TRACE2_ENV_VARS"].forEach((name) => delete process.env[name]));
      const events = readFileSync(trace, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { event: string; param: string });
      rmSync(trace);
      return [...new Set(events.filter(({ event }) => event === "def_param").map(({ param }) => param))].sort();
    };
    assert.deepEqual(await received(() => repoChanges(repo, start, join(home, "live", "index"))), ["GIT_INDEX_FILE", "TF_CHILD_ENV_WITNESS"]);
    assert.deepEqual(await received(() => revertFile(repo, start, "a.txt")), ["GIT_LFS_SKIP_SMUDGE", "TF_CHILD_ENV_WITNESS"]);
  });

  it("`taskkill`, qui arrête un processus et ses descendants sous Windows", { skip: process.platform !== "win32" }, (t) => {
    const given: NodeJS.ProcessEnv[] = [];
    t.mock.method(childProcess, "spawn", (_file: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      given.push(options.env);
      return new EventEmitter();
    });
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    killTree({ exitCode: null, signalCode: null, pid: 1 } as ChildProcess);
    assert.deepEqual(given.map((env) => [Object.keys(env).filter((name) => /^TASKFORCE_/i.test(name)), env.TF_CHILD_ENV_WITNESS]), [[[], "kept"]]);
  });

  it("sous Windows, un programme se trouve quelle que soit la casse de PATH", { skip: process.platform !== "win32" }, () => {
    assert.equal(resolveCommand("node", { path: dirname(process.execPath) }).file.toLowerCase(), process.execPath.toLowerCase());
  });

  it("l'agent, sans `CDPATH` non plus : `cd src` entre dans le `src` du dossier où il est, pas dans celui d'un autre", () => {
    for (const folder of ["copy", "elsewhere"]) mkdirSync(join(home, folder, "src"), { recursive: true });
    const windows = process.platform === "win32";
    const shell = windows ? join(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "..", "..", "..", "bin", "bash.exe") : "sh";
    // Git Bash y lit des chemins à lui (`/c/…`).
    const elsewhere = join(home, "elsewhere").replace(/^([A-Za-z]):/, (_, disk: string) => `/${disk.toLowerCase()}`).split("\\").join("/");
    const person = { ...process.env, CDPATH: elsewhere };
    const entered = (env: NodeJS.ProcessEnv): string =>
      basename(dirname(execFileSync(shell, ["-c", "cd src > /dev/null && pwd"], { cwd: join(home, "copy"), env, encoding: "utf8" }).trim()));
    const config = { ...parseRunnerConfigFile({}), apiUrl: "http://127.0.0.1:1/api", clientId: "x", clientSecret: "s", home, gateHome: home };
    assert.equal(entered(agentEnv(config, person)), "copy");
    // Témoin : le même shell, avec l'environnement de la personne.
    assert.equal(entered(person), "elsewhere");
    assert.deepEqual(withoutCdpath({ PATH: "/bin", CDPATH: "/a", cdpath: "/b", MY_CDPATH: "/c" }), { PATH: "/bin", MY_CDPATH: "/c" });
  });

  it("la préparation du dépôt", async () => {
    const worktree = { path: home, branch: "tf/web-12-r7", base: "origin/main", baseSha: "0".repeat(40) };
    await runSetup(worktree, [["node", "-e", "process.exit(Object.keys(process.env).some((k) => /^TASKFORCE_/i.test(k)) ? 1 : 0)"]]);
  });

  it("les tests du projet, par le shell du système", async () => {
    const tests = await runProjectTests(`node -e "${SEEN}"`, "acme/website", home, 20_000,
      { ask: async () => true, approved: ApprovedTests.in(home) });
    assert.equal(tests.passed, true, tests.tail);
    assert.equal(tests.tail.trim(), "none kept");
  });
});
