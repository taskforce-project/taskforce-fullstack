import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { Claim, RunnerEvent, RunResult } from "../src/api.js";
import { fingerprint, holdFile, readHold, type GateHold } from "../src/checkpoints.js";
import { SETTINGS_CHANGED } from "../src/guard.js";
import { bundleDigest, type RulesBundle } from "../src/harness/engine/rules-engine.js";

/**
 * Une mission de bout en bout, par la vraie commande du runner (`--once`) : un faux TaskForce la remet, un faux Claude
 * Code répond, et l'alerte du compte tient. Tout est dans un dossier jetable, rien ne part hors de ce poste.
 */

const RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;

const claim: Claim = {
  runId: 7, issueId: 55, issueKey: "WEB-13", title: "Sort the notes", description: null, projectId: 12, projectName: "Notes",
  workspaceSlug: "acme", repoFullName: null, model: null, sessionExpiresAt: "", rules: { ...RULES, digest: bundleDigest(RULES) },
};

interface Post {
  path: string;
  body: unknown;
}

/** Un faux TaskForce : il remet la mission une fois, et garde ce que le runner lui envoie. */
async function fakeTaskforce(): Promise<{ url: string; posts: Post[]; close: () => Promise<void> }> {
  const posts: Post[] = [];
  let handed = false;
  const server = createServer((request, response) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (text += chunk));
    request.on("end", () => {
      const path = (request.url ?? "").replace(/^\/api/, "");
      posts.push({ path, body: text ? (JSON.parse(text) as unknown) : null });
      let data: unknown = null;
      if (path === "/auth/runner/token") data = { accessToken: "fake-token", expiresIn: 3600 };
      else if (path === "/delivery/runner/claim" && !handed) {
        handed = true;
        data = claim;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ data }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`, posts,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/** Un faux `claude` dans `dir`, le seul programme du PATH : à jour, connecté, et il échoue si on lui donne une mission. */
function fakeClaude(dir: string): void {
  mkdirSync(dir);
  if (process.platform === "win32") {
    writeFileSync(join(dir, "claude.cmd"), "@echo off\r\nif \"%1\"==\"--version\" (echo 2.1.312 ^(Claude Code^)& exit /b 0)\r\n"
      + "if \"%1\"==\"auth\" (echo {\"loggedIn\": true}& exit /b 0)\r\nexit /b 3\r\n");
    return;
  }
  writeFileSync(join(dir, "claude"), "#!/bin/sh\ncase \"$1\" in\n  --version) echo \"2.1.312 (Claude Code)\" ;;\n"
    + "  auth) echo '{\"loggedIn\": true}' ;;\n  *) exit 3 ;;\nesac\n");
  chmodSync(join(dir, "claude"), 0o755);
}

/** Un faux `git` dans `dir`, qui ne sait dire que sa version. */
function fakeGit(dir: string, version: string): void {
  writeFileSync(join(dir, "git.cmd"), `@echo git version ${version}\r\n`);
  writeFileSync(join(dir, "git"), `#!/bin/sh\necho git version ${version}\n`);
  chmodSync(join(dir, "git"), 0o755);
}

/** L'environnement du runner, tel que l'app de bureau le donne, sur des dossiers jetables et sans rien du poste. */
function runnerEnv(root: string, url: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TASKFORCE_.*|PATH)$/i.test(name)));
  return {
    ...env, PATH: join(root, "bin"), HOME: join(root, "home"), USERPROFILE: join(root, "home"), CLAUDE_CONFIG_DIR: join(root, "claude"),
    TASKFORCE_API_URL: url, TASKFORCE_RUNNER_CLIENT_ID: "tf-runner-test", TASKFORCE_RUNNER_CLIENT_SECRET: "fake",
    TASKFORCE_RUNNER_HOME: join(root, "accounts", "kc-bob", "runner"), TASKFORCE_GATE_HOME: join(root, "gate"),
  };
}

/** Le runner, lancé comme l'app le lance, jusqu'à sa sortie. */
async function runOnce(env: NodeJS.ProcessEnv, mode: "--once" | "--check" = "--once"): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../src/index.ts", import.meta.url)), mode], {
    cwd: fileURLToPath(new URL("..", import.meta.url)), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += String(chunk)));
  child.stderr.on("data", (chunk) => (output += String(chunk)));
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  return { code, output };
}

describe("processRun : la mission que TaskForce remet au runner", () => {
  it("l'alerte du compte refuse la mission avant toute préparation, quel que soit le dossier du runner", { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "tf-process-run-"));
    const taskforce = await fakeTaskforce();
    try {
      fakeClaude(join(root, "bin"));
      const settings = join(root, "claude", "settings.json");
      mkdirSync(join(root, "claude"));
      writeFileSync(settings, JSON.stringify({ enabledPlugins: { "b@m": true } }));
      // L'alerte posée par le runner d'un autre profil : les réglages de Claude Code valaient autre chose.
      const hold: GateHold = {
        run: 42, issue: "WEB-12", rule: SETTINGS_CHANGED, at: "2026-12-14T10:00:00.000Z", home: join(root, "accounts", "kc-ada", "runner"),
        settings: { [settings]: { enabledPlugins: fingerprint("{\"a@m\":true}") } },
      };
      const file = holdFile(join(root, "gate"));
      mkdirSync(join(root, "gate"));
      writeFileSync(file, JSON.stringify(hold));

      const env = runnerEnv(root, taskforce.url);
      const { code, output } = await runOnce(env);
      assert.equal(code, 0, output);

      const results = taskforce.posts.filter((post) => post.path === "/delivery/runner/runs/7/result").map((post) => post.body as RunResult);
      assert.equal(results.length, 1, output);
      assert.equal(results[0]?.status, "FAILED");
      assert.match(results[0]?.error ?? "", /still differ from before the mission that stopped \(enabledPlugins in .*claude\/settings\.json\), so the runner does not start this mission\./);
      const events = taskforce.posts.filter((post) => post.path === "/delivery/runner/runs/7/events")
        .flatMap((post) => (post.body as { events: RunnerEvent[] }).events);
      assert.ok(events.some((event) => event.kind === "decision" && event.rule === SETTINGS_CHANGED), JSON.stringify(events));
      // Rien n'a été préparé dans le dossier du runner, et l'alerte tient toujours.
      assert.ok(!existsSync(join(env.TASKFORCE_RUNNER_HOME ?? "", "scratch")), "no scratch folder");
      assert.deepEqual(readHold(file), hold);
    } finally {
      await taskforce.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("un git trop ancien : `--check` et TaskForce le savent, et une mission remise quand même ne part pas", { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "tf-process-run-"));
    const taskforce = await fakeTaskforce();
    try {
      fakeClaude(join(root, "bin"));
      fakeGit(join(root, "bin"), "2.30.1");
      const env = runnerEnv(root, taskforce.url);
      const checked = await runOnce(env, "--check");
      assert.equal(checked.code, 1, checked.output);
      assert.match(checked.output, /\[KO\] git: git version 2\.30\.1\. Git 2\.31 or later is needed/);

      const { output } = await runOnce(env);
      assert.match(JSON.stringify(taskforce.posts.find((post) => post.path === "/delivery/runner/claim")?.body), /"git-outdated"/);
      const result = taskforce.posts.find((post) => post.path === "/delivery/runner/runs/7/result")?.body as RunResult | undefined;
      assert.equal(result?.status, "FAILED", output);
      assert.match(result.error ?? "", /^Git 2\.31 or later is needed on this computer/);
    } finally {
      await taskforce.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
