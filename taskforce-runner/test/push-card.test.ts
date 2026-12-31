import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { Claim, RunResult } from "../src/api.js";
import { bundleDigest, decideAll, type Facts, type RulesBundle } from "../src/harness/engine/rules-engine.js";

/**
 * Une mission qui pousse, de bout en bout, par la vraie commande du runner (`--once`) : un faux TaskForce la remet et accorde
 * la carte, un faux Claude Code écrit un fichier, un faux `gh` et un faux `ssh` servent un dépôt nu de l'essai. Ce que l'essai
 * lit, c'est le corps JSON que le runner envoie à TaskForce, tel que le serveur le reçoit. Rien ne part hors de ce poste.
 */

const RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));

const claim: Claim = {
  runId: 7, issueId: 55, issueKey: "WEB-14", title: "Add the note write-the-file", description: null, projectId: 12,
  projectName: "Web", workspaceSlug: "acme", repoFullName: "acme/web", model: null, sessionExpiresAt: "",
  rules: { ...RULES, digest: bundleDigest(RULES) },
  // Importée de GitHub : la mission part avec un texte du dehors en main, et la poussée d'un dépôt privé se demande.
  importedFrom: "github",
};

interface Post {
  method: string;
  path: string;
  body: unknown;
}

/**
 * Un faux TaskForce : il remet la mission une fois, accorde chaque demande, la poussée avec la pull request, et garde tout.
 * `onPost` voit chaque requête avant la réponse, pendant que le runner l'attend.
 */
async function fakeTaskforce(mission: Claim = claim, onPost?: (post: Post) => void): Promise<{ url: string; posts: Post[]; close: () => Promise<void> }> {
  const posts: Post[] = [];
  let given = false;
  let approvals = 0;
  const server = createServer((request, response) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (text += chunk));
    request.on("end", () => {
      const path = (request.url ?? "").replace(/^\/api/, "");
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      posts.push({ method: request.method ?? "", path, body });
      onPost?.({ method: request.method ?? "", path, body });
      let data: unknown = null;
      if (path === "/auth/runner/token") data = { accessToken: "fake-token", expiresIn: 3600 };
      else if (path === "/delivery/runner/claim" && !given) {
        given = true;
        data = mission;
      } else if (request.method === "POST" && path === "/delivery/runner/runs/7/approvals") {
        approvals += 1;
        data = {
          approvalId: approvals, status: "ALLOWED", scope: "ONCE", expiresAt: "2026-12-31T00:00:00.000Z",
          summaryLength: String(body?.summary ?? "").length, ...(body?.covers ? { choice: "PUSH_AND_OPEN" } : {}),
        };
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

/** Un programme de l'essai dans `bin`, lancé par le Node de l'essai : `claude` (le faux agent), `gh`. */
function shim(bin: string, name: string, script: string, args: string[] = []): void {
  const node = process.execPath;
  if (process.platform === "win32") {
    writeFileSync(join(bin, `${name}.cmd`), `@"${node}" "${script}" ${args.map((arg) => `"${arg}"`).join(" ")} %*\r\n`);
    return;
  }
  writeFileSync(join(bin, name), `#!/bin/sh\nexec "${node}" "${script}" ${args.map((arg) => `"${arg}"`).join(" ")} "$@"\n`);
  chmodSync(join(bin, name), 0o755);
}

/** Un faux `claude`, à jour, connecté, qui donne la mission au faux agent de la conversation. */
function fakeClaude(bin: string): void {
  const agent = join(FIXTURES, "conversation-agent.mjs");
  if (process.platform === "win32") {
    writeFileSync(join(bin, "claude.cmd"), "@echo off\r\nif \"%1\"==\"--version\" (echo 2.1.312 ^(Claude Code^)& exit /b 0)\r\n"
      + "if \"%1\"==\"auth\" (echo {\"loggedIn\": true}& exit /b 0)\r\n"
      + `"${process.execPath}" "${agent}" %*\r\n`);
    return;
  }
  writeFileSync(join(bin, "claude"), "#!/bin/sh\ncase \"$1\" in\n  --version) echo \"2.1.312 (Claude Code)\" ;;\n"
    + "  auth) echo '{\"loggedIn\": true}' ;;\n"
    + `  *) exec "${process.execPath}" "${agent}" "$@" ;;\nesac\n`);
  chmodSync(join(bin, "claude"), 0o755);
}

/**
 * Le dossier du `git` de ce poste : le runner le trouve dans son PATH, avec les faux programmes de l'essai. Sous Windows, celui
 * que l'installation de Git met dans le PATH (`cmd`), qui trouve seul les programmes dont git a besoin.
 */
function gitDir(): string {
  const found = execFileSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8" })
    .split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return dirname(found.find((line) => /[\\/]cmd[\\/]git(\.exe)?$/i.test(line)) ?? found[0] ?? "git");
}

/** Le dépôt nu de l'essai : une branche `main` et son premier commit, qu'aucun réglage du poste ne touche. */
function bareRepo(root: string, files: Record<string, string> = {}): string {
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Ada Example", "-c", "user.email=ada@example.test", ...args]);
  git("init", "-q", "--bare", "-b", "main", origin);
  git("init", "-q", "-b", "main", seed);
  writeFileSync(join(seed, "README.md"), "# Web\n");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(seed, path)), { recursive: true });
    writeFileSync(join(seed, path), text);
  }
  git("-C", seed, "add", "-A");
  git("-C", seed, "commit", "-q", "-m", "First commit");
  git("-C", seed, "push", "-q", origin, "main");
  return origin;
}

/**
 * Le dossier du runner, profond comme celui d'un compte de l'app sous un long nom d'utilisateur : la copie de la mission y
 * fait près de 190 caractères. Un argument de git lu comme un chemin de plus dépasse alors ce que Windows accepte.
 */
function deepHome(root: string): string {
  const fixed = join(root, "accounts", "", "runner", "worktrees", "run-7").length;
  return join(root, "accounts", "k".repeat(Math.max(1, 190 - fixed)), "runner");
}

/** L'environnement du runner, tel que l'app de bureau le donne, sur des dossiers jetables et sans rien du poste. */
function runnerEnv(root: string, url: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TASKFORCE_.*|PATH|GIT_.*|GH_.*|GITHUB_TOKEN)$/i.test(name)));
  writeFileSync(join(root, "gitconfig"), "");
  return {
    ...env, PATH: [join(root, "bin"), gitDir()].join(process.platform === "win32" ? ";" : ":"), HOME: join(root, "home"),
    USERPROFILE: join(root, "home"), CLAUDE_CONFIG_DIR: join(root, "claude"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_TERMINAL_PROMPT: "0",
    TASKFORCE_API_URL: url, TASKFORCE_RUNNER_CLIENT_ID: "tf-runner-test", TASKFORCE_RUNNER_CLIENT_SECRET: "fake",
    TASKFORCE_RUNNER_HOME: deepHome(root), TASKFORCE_GATE_HOME: join(root, "gate"),
  };
}

/** Le même environnement, la copie sous le dossier personnel : ce que le runner envoie ne porte pas ce dossier. */
function homeEnv(root: string, url: string): NodeJS.ProcessEnv {
  return { ...runnerEnv(root, url), HOME: root, USERPROFILE: root };
}

/** Aucun envoi à TaskForce ne porte le dossier personnel, donc le nom du compte de l'ordinateur. */
function assertNoHome(posts: readonly Post[], root: string): void {
  const home = root.replace(/\\/g, "/").toLowerCase();
  for (const post of posts) {
    const sent = (JSON.stringify(post.body) ?? "").replace(/\\+/g, "/").toLowerCase();
    assert.ok(!sent.includes(home), `${post.path}: ${sent.slice(Math.max(0, sent.indexOf(home) - 120), sent.indexOf(home) + 160)}`);
  }
}

/** Le runner, lancé comme l'app le lance, jusqu'à sa sortie. */
async function runOnce(env: NodeJS.ProcessEnv): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../src/index.ts", import.meta.url)), "--once"], {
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

describe("la carte de la poussée, telle que le runner l'envoie à TaskForce", () => {
  it("dit combien de fichiers la pull request change, la copie sous un chemin long", { timeout: 120_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "tf-push-card-"));
    const taskforce = await fakeTaskforce();
    try {
      const bin = join(root, "bin");
      mkdirSync(bin);
      mkdirSync(join(root, "home"));
      const origin = bareRepo(root);
      const ssh = `'${process.execPath.replace(/\\/g, "/")}' '${join(FIXTURES, "fake-ssh.mjs").replace(/\\/g, "/")}' '${origin.replace(/\\/g, "/")}'`;
      writeFileSync(join(root, "case.json"), JSON.stringify({ origin, ssh, state: join(root, "prs.json") }));
      fakeClaude(bin);
      shim(bin, "gh", join(FIXTURES, "fake-gh.mjs"), [join(root, "case.json")]);

      const { code, output } = await runOnce(runnerEnv(root, taskforce.url));
      assert.equal(code, 0, output);
      const result = taskforce.posts.find((post) => post.path === "/delivery/runner/runs/7/result")?.body as RunResult | undefined;
      assert.equal(result?.status, "DONE", output);
      assert.match(result?.resultUrl ?? "", /^https:\/\/github\.com\/acme\/web\/pull\/1$/, output);

      // La demande de la poussée, telle que TaskForce la reçoit : la pull request qui partira, ses fichiers compris.
      const asked = taskforce.posts.filter((post) => post.method === "POST" && post.path === "/delivery/runner/runs/7/approvals")
        .map((post) => post.body as { action?: string; delivery?: { files?: unknown; filesUnknown?: unknown; commits?: unknown[] } });
      const push = asked.find((body) => body.action === "git.push");
      assert.ok(push?.delivery, JSON.stringify(asked));
      assert.equal(push.delivery.commits?.length, 1);
      assert.equal(push.delivery.files, 1, JSON.stringify(push.delivery));
      assert.equal(push.delivery.filesUnknown, undefined);

      // La décision du démarrage porte ce que les règles ont jugé, le texte du dehors compris : le dossier la rejuge pareil.
      const start = taskforce.posts.filter((post) => post.path === "/delivery/runner/runs/7/events")
        .flatMap((post) => (post.body as { events: Array<{ kind: string; tool?: string; effect?: string; rule?: string; facts?: Facts[] }> }).events)
        .find((event) => event.kind === "decision" && event.tool === "mission.start");
      assert.equal(start?.facts?.[0]?.action, "mission.start", JSON.stringify(start));
      assert.equal(start?.facts?.[0]?.untrusted, "true", JSON.stringify(start));
      const again = decideAll(claim.rules as RulesBundle, start?.facts ?? []);
      assert.deepEqual([again.effect, again.rule?.id], [start?.effect, start?.rule]);
    } finally {
      await taskforce.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("ce qui définit les tests se lit dans les commits, avant que les tests tournent", () => {
  it("un script de test qui réécrit package.json ne change pas ce que le dossier en dit", { timeout: 120_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "tf-test-defs-"));
    // Les tests du projet : `npm test`, dont le script nomme le fichier que la mission écrit. Le faux `npm` casse package.json
    // sur le disque pendant qu'il tourne, comme un script de test peut le faire.
    const taskforce = await fakeTaskforce({ ...claim, testCommand: "npm test" });
    try {
      const bin = join(root, "bin");
      mkdirSync(bin);
      mkdirSync(join(root, "home"));
      const origin = bareRepo(root, {
        "package.json": JSON.stringify({ scripts: { test: "node scripts/run-tests.js ./a.txt" } }),
        "scripts/run-tests.js": "console.log('1 passing');\n",
      });
      const ssh = `'${process.execPath.replace(/\\/g, "/")}' '${join(FIXTURES, "fake-ssh.mjs").replace(/\\/g, "/")}' '${origin.replace(/\\/g, "/")}'`;
      writeFileSync(join(root, "case.json"), JSON.stringify({ origin, ssh, state: join(root, "prs.json") }));
      fakeClaude(bin);
      shim(bin, "gh", join(FIXTURES, "fake-gh.mjs"), [join(root, "case.json")]);
      writeFileSync(join(root, "npm.mjs"), "import { writeFileSync } from 'node:fs';\nwriteFileSync('package.json', '{');\nconsole.log('1 passing');\n");
      shim(bin, "npm", join(root, "npm.mjs"));

      const { code, output } = await runOnce(runnerEnv(root, taskforce.url));
      assert.equal(code, 0, output);
      const tests = taskforce.posts.filter((post) => post.path === "/delivery/runner/runs/7/events")
        .flatMap((post) => (post.body as { events: Array<{ kind: string; test?: { ran?: boolean; definitions?: string[]; definitionChanged?: string[] } }> }).events)
        .find((event) => event.kind === "test")?.test;
      assert.equal(tests?.ran, true, output);
      assert.deepEqual(tests?.definitions, ["a.txt", "package.json", "scripts/run-tests.js"], JSON.stringify(tests));
      assert.deepEqual(tests?.definitionChanged, ["a.txt"], JSON.stringify(tests));
    } finally {
      await taskforce.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("le commit testé est celui qui part", () => {
  it("des tests qui commitent : rien ne part, le travail reste dans la copie, le dossier et la mission le disent", { timeout: 120_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "tf-tested-head-"));
    const taskforce = await fakeTaskforce({ ...claim, testCommand: "npm test" });
    try {
      const bin = join(root, "bin");
      mkdirSync(bin);
      mkdirSync(join(root, "home"));
      const origin = bareRepo(root, { "package.json": JSON.stringify({ scripts: { test: "node test.js" } }) });
      const ssh = `'${process.execPath.replace(/\\/g, "/")}' '${join(FIXTURES, "fake-ssh.mjs").replace(/\\/g, "/")}' '${origin.replace(/\\/g, "/")}'`;
      writeFileSync(join(root, "case.json"), JSON.stringify({ origin, ssh, state: join(root, "prs.json") }));
      fakeClaude(bin);
      shim(bin, "gh", join(FIXTURES, "fake-gh.mjs"), [join(root, "case.json")]);
      // Les tests du projet commitent dans la copie pendant qu'ils tournent : ce commit n'a été ni lu ni testé.
      writeFileSync(join(root, "npm.mjs"), "import { execFileSync } from 'node:child_process';\nimport { writeFileSync } from 'node:fs';\n"
        + "writeFileSync('from-the-tests.txt', 'x\\n');\nexecFileSync('git', ['add', 'from-the-tests.txt']);\n"
        + "execFileSync('git', ['-c', 'user.name=Tests', '-c', 'user.email=tests@example.test', 'commit', '-q', '--no-verify', '-m', 'From the tests']);\n"
        + "console.log('1 passing');\n");
      shim(bin, "npm", join(root, "npm.mjs"));

      const { code, output } = await runOnce(homeEnv(root, taskforce.url));
      assert.equal(code, 0, output);
      const result = taskforce.posts.find((post) => post.path === "/delivery/runner/runs/7/result")?.body as RunResult | undefined;
      assert.equal(result?.status, "DONE", output);
      assert.match(result?.summary ?? "", /The branch changed while the tests ran, so TaskForce pushed nothing\. The work stays committed in ~\//);
      assertNoHome(taskforce.posts, root);
      assert.equal(result?.resultUrl, undefined);
      // Rien n'est parti : le dépôt n'a que sa branche de départ, et aucune carte n'a été demandée pour la poussée.
      assert.equal(execFileSync("git", ["-C", origin, "for-each-ref", "--format=%(refname)", "refs/heads"], { encoding: "utf8" }).trim(), "refs/heads/main");
      const asked = taskforce.posts.filter((post) => post.method === "POST" && post.path === "/delivery/runner/runs/7/approvals")
        .map((post) => (post.body as { action?: string }).action);
      assert.ok(!asked.includes("git.push"), JSON.stringify(asked));
      // Le dossier le dit : la poussée refusée par TaskForce, avec sa raison ; le résultat nomme le commit testé, pas celui des tests.
      const events = taskforce.posts.filter((post) => post.path === "/delivery/runner/runs/7/events")
        .flatMap((post) => (post.body as { events: Array<{ kind: string; tool?: string; text?: string; effect?: string }> }).events);
      const exit = events.find((event) => event.kind === "exit" && event.tool === "git push");
      assert.deepEqual({ effect: exit?.effect, text: exit?.text },
        { effect: "deny", text: "the branch changed while the tests ran, so TaskForce pushed nothing" }, JSON.stringify(events));
      assert.match(result?.summary ?? "", /If the project's test command makes commits, change it in the project's settings, under “Tests after an agent's work”, then run the task again\./);
      const kept = (/The work stays committed in (.+?)\. If the project's/.exec(result?.summary ?? "")?.[1] ?? "").replace(/^~/, () => root);
      assert.equal(execFileSync("git", ["-C", kept, "log", "-1", "--format=%s", "HEAD"], { encoding: "utf8" }).trim(), "From the tests");
      assert.equal(result?.head, execFileSync("git", ["-C", kept, "rev-parse", "HEAD~1"], { encoding: "utf8" }).trim());
    } finally {
      await taskforce.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  // Un commit qui arrive après la relecture d'après les tests, avant la réécriture des messages : il ne part pas, même au même
  // arbre. L'essai le pose pendant que le runner attend la réponse à l'envoi du résultat des tests, sans délai à deviner.
  for (const [what, sameTree] of [["au même arbre", true], ["qui change l'arbre", false]] as const) {
    it(`un commit ajouté après la relecture, ${what} : rien ne part, le dossier et la mission le disent`, { timeout: 120_000 }, async () => {
      const root = mkdtempSync(join(tmpdir(), "tf-late-commit-"));
      let added = false;
      const taskforce = await fakeTaskforce({ ...claim, testCommand: "npm test" }, (post) => {
        const events = post.path === "/delivery/runner/runs/7/events" ? (post.body as { events: Array<{ kind: string }> }).events : [];
        if (added || !events.some((event) => event.kind === "test")) return;
        added = true;
        const copy = readFileSync(join(root, "copy.txt"), "utf8").trim();
        const as = ["-c", "user.name=Late", "-c", "user.email=late@example.test"];
        if (sameTree) execFileSync("git", ["-C", copy, ...as, "commit", "-q", "--allow-empty", "--no-verify", "-m", "Late"]);
        else {
          writeFileSync(join(copy, "late.txt"), "late\n");
          execFileSync("git", ["-C", copy, "add", "late.txt"]);
          execFileSync("git", ["-C", copy, ...as, "commit", "-q", "--no-verify", "-m", "Late"]);
        }
      });
      try {
        const bin = join(root, "bin");
        mkdirSync(bin);
        mkdirSync(join(root, "home"));
        const origin = bareRepo(root, { "package.json": JSON.stringify({ scripts: { test: "node test.js" } }) });
        const ssh = `'${process.execPath.replace(/\\/g, "/")}' '${join(FIXTURES, "fake-ssh.mjs").replace(/\\/g, "/")}' '${origin.replace(/\\/g, "/")}'`;
        writeFileSync(join(root, "case.json"), JSON.stringify({ origin, ssh, state: join(root, "prs.json") }));
        fakeClaude(bin);
        shim(bin, "gh", join(FIXTURES, "fake-gh.mjs"), [join(root, "case.json")]);
        // Les tests ne commitent pas : ils disent seulement où est la copie, pour que l'essai y ajoute son commit ensuite.
        writeFileSync(join(root, "npm.mjs"), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(join(root, "copy.txt"))}, process.cwd());\n`
          + "console.log('1 passing');\n");
        shim(bin, "npm", join(root, "npm.mjs"));

        const { code, output } = await runOnce(homeEnv(root, taskforce.url));
        assert.equal(code, 0, output);
        assert.ok(added, output);
        const result = taskforce.posts.find((post) => post.path === "/delivery/runner/runs/7/result")?.body as RunResult | undefined;
        assert.equal(result?.status, "DONE", output);
        assert.match(result?.summary ?? "", /not pushed: the branch changed after TaskForce read it, so TaskForce pushed nothing\. The work stays committed in ~\//);
        assertNoHome(taskforce.posts, root);
        assert.equal(result?.resultUrl, undefined);
        assert.equal(execFileSync("git", ["-C", origin, "for-each-ref", "--format=%(refname)", "refs/heads"], { encoding: "utf8" }).trim(), "refs/heads/main");
        const asked = taskforce.posts.filter((post) => post.method === "POST" && post.path === "/delivery/runner/runs/7/approvals")
          .map((post) => (post.body as { action?: string }).action);
        assert.ok(!asked.includes("git.push"), JSON.stringify(asked));
        const events = taskforce.posts.filter((post) => post.path === "/delivery/runner/runs/7/events")
          .flatMap((post) => (post.body as { events: Array<{ kind: string; tool?: string; text?: string; effect?: string }> }).events);
        const exit = events.find((event) => event.kind === "exit" && event.tool === "git push");
        assert.deepEqual({ effect: exit?.effect, text: exit?.text },
          { effect: "deny", text: "the branch changed after TaskForce read it, so TaskForce pushed nothing" }, JSON.stringify(events));
        // Le résultat nomme le commit testé ; le commit venu après reste dans la copie, sans réécriture.
        const copy = readFileSync(join(root, "copy.txt"), "utf8").trim();
        assert.equal(execFileSync("git", ["-C", copy, "log", "-1", "--format=%s|%an", "HEAD"], { encoding: "utf8" }).trim(), "Late|Late");
        assert.equal(result?.head, execFileSync("git", ["-C", copy, "rev-parse", "HEAD~1"], { encoding: "utf8" }).trim());
      } finally {
        await taskforce.close();
        rmSync(root, { recursive: true, force: true, maxRetries: 5 });
      }
    });
  }
});
