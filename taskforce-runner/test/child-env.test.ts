import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { agentEnv } from "../src/agent.js";
import { withoutCdpath, withoutTaskforce } from "../src/child-env.js";
import { parseRunnerConfigFile } from "../src/config.js";
import { runSetup } from "../src/git.js";
import { resolveCommand, run } from "../src/proc.js";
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
