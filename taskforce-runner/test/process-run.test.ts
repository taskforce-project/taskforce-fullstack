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

/**
 * Un faux TaskForce : il remet la mission une fois, et garde ce que le runner lui envoie. Une demande d'accord, il la
 * refuse.
 */
async function fakeTaskforce(handed: Claim = claim): Promise<{ url: string; posts: Post[]; close: () => Promise<void> }> {
  const posts: Post[] = [];
  let given = false;
  const server = createServer((request, response) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (text += chunk));
    request.on("end", () => {
      const path = (request.url ?? "").replace(/^\/api/, "");
      posts.push({ path, body: text ? (JSON.parse(text) as unknown) : null });
      let data: unknown = null;
      if (path === "/auth/runner/token") data = { accessToken: "fake-token", expiresIn: 3600 };
      else if (path === "/delivery/runner/claim" && !given) {
        given = true;
        data = handed;
      } else if (/^\/delivery\/runner\/runs\/7\/approvals/.test(path)) {
        data = { approvalId: 1, status: "DENIED", expiresAt: "2026-12-23T00:00:00.000Z" };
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

/** Le faux agent des essais de la conversation : il fait juger chaque action par le hook du runner, comme Claude Code. */
const AGENT = fileURLToPath(new URL("./fixtures/conversation-agent.mjs", import.meta.url));

/**
 * Un faux `claude` dans `dir`, le seul programme du PATH : à jour, connecté. Une mission, il la donne au faux agent si
 * `works`, sinon il échoue.
 */
function fakeClaude(dir: string, works = false): void {
  mkdirSync(dir);
  if (process.platform === "win32") {
    writeFileSync(join(dir, "claude.cmd"), "@echo off\r\nif \"%1\"==\"--version\" (echo 2.1.312 ^(Claude Code^)& exit /b 0)\r\n"
      + "if \"%1\"==\"auth\" (echo {\"loggedIn\": true}& exit /b 0)\r\n"
      + (works ? `"${process.execPath}" "${AGENT}" %*\r\n` : "exit /b 3\r\n"));
    return;
  }
  writeFileSync(join(dir, "claude"), "#!/bin/sh\ncase \"$1\" in\n  --version) echo \"2.1.312 (Claude Code)\" ;;\n"
    + "  auth) echo '{\"loggedIn\": true}' ;;\n"
    + (works ? `  *) exec "${process.execPath}" "${AGENT}" "$@" ;;\n` : "  *) exit 3 ;;\n") + "esac\n");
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

/**
 * Une mission sans dépôt, donc sur des données de l'entreprise, jusqu'à son résultat : l'agent écrit un fichier, puis lit
 * une page qu'aucune personne n'a donnée, et une recherche. Rend ce que le runner a envoyé au dossier. Sans dépôt, rien
 * ne passe par git ni par GitHub : le chemin de la mission jusqu'à la porte est le même.
 */
async function missionThatReadsTheWeb(handed: Claim): Promise<RunnerEvent[]> {
  const root = mkdtempSync(join(tmpdir(), "tf-process-run-"));
  const taskforce = await fakeTaskforce(handed);
  try {
    fakeClaude(join(root, "bin"), true);
    const { code, output } = await runOnce(runnerEnv(root, taskforce.url));
    assert.equal(code, 0, output);
    const result = taskforce.posts.find((post) => post.path === "/delivery/runner/runs/7/result")?.body as RunResult | undefined;
    assert.equal(result?.status, "DONE", output);
    return taskforce.posts.filter((post) => post.path === "/delivery/runner/runs/7/events")
      .flatMap((post) => (post.body as { events: RunnerEvent[] }).events);
  } finally {
    await taskforce.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** La décision de la porte sur le premier appel de cet outil : la règle, l'effet, et `untrusted`. */
function decided(events: RunnerEvent[], tool: string): string {
  const decision = events.find((event) => event.kind === "decision" && event.tool === tool);
  assert.ok(decision, JSON.stringify(events.map((event) => `${event.kind} ${event.tool ?? ""}`)));
  return `${decision.effect}/${decision.rule} untrusted=${decision.facts?.[0]?.untrusted ?? "-"}`;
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

  it("une mission neuve : sa première action ne porte rien du dehors, et la première page qu'elle trouve part (ADR-032)", { timeout: 90_000 }, async () => {
    const events = await missionThatReadsTheWeb({ ...claim, title: "read-the-web" });
    assert.equal(decided(events, "Write"), "allow/write-sandbox-files untrusted=-");
    assert.equal(decided(events, "WebFetch"), "allow/fetch-web untrusted=-");
  });

  it("une issue importée d'un outil de l'entreprise : sa première action porte `untrusted`, et sa première page attend une personne (R159 de #570, F10)", { timeout: 90_000 }, async () => {
    const events = await missionThatReadsTheWeb({ ...claim, title: "read-the-web", importedFrom: "notion" });
    assert.equal(decided(events, "Write"), "allow/write-sandbox-files untrusted=true");
    assert.equal(decided(events, "WebFetch"), "ask/floor-three-at-once untrusted=true");
  });

  it("une tâche qu'un agent a écrite par TaskForce : sa première action porte `untrusted`, et sa première page attend une personne (ADR-032)", { timeout: 90_000 }, async () => {
    const events = await missionThatReadsTheWeb({ ...claim, title: "read-the-web", writtenByAgent: true });
    assert.equal(decided(events, "Write"), "allow/write-sandbox-files untrusted=true");
    assert.equal(decided(events, "WebFetch"), "ask/floor-three-at-once untrusted=true");
  });

  it("une tâche dont un agent a écrit un commentaire par TaskForce : sa première action porte `untrusted`, et sa première page attend une personne (ADR-032)", { timeout: 90_000 }, async () => {
    const events = await missionThatReadsTheWeb({ ...claim, title: "read-the-web", commentByAgent: true });
    assert.equal(decided(events, "Write"), "allow/write-sandbox-files untrusted=true");
    assert.equal(decided(events, "WebFetch"), "ask/floor-three-at-once untrusted=true");
  });

  it("une reprise qui reprend sa session : sa première action porte `untrusted`, et sa première page attend une personne (R159 de #570, B3)", { timeout: 90_000 }, async () => {
    const followUp = { parentRunId: 6, worktreeRun: 6, branch: "tf/web-13-r6", base: "a".repeat(40), sessionId: "79b0a053-7a97-4bc5-9b64-628da46559e3",
      comments: [], outside: ["session"] };
    const events = await missionThatReadsTheWeb({ ...claim, title: "read-the-web", followUp });
    assert.equal(decided(events, "Write"), "allow/write-sandbox-files untrusted=true");
    assert.equal(decided(events, "WebFetch"), "ask/floor-three-at-once untrusted=true");
  });
});
