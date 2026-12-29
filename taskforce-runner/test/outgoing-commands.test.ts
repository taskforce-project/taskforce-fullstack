import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { agentEvent, DENIED_TOOLS, OUTSIDE_RULE } from "../src/agent.js";
import type { Approval } from "../src/api.js";
import { ApprovalServer, type ApprovalApi } from "../src/approvals.js";
import type { RulesBundle } from "../src/harness/engine/rules-engine.js";
import { Exposure } from "../src/harness/exposure.js";
import { toolFacts } from "../src/harness/facts.js";
import { CAN_LEAVE, canLeave, keptByTheirRules, KNOWN_TO_LEAVE, knownToLeave, leavesCopy, mayFetch, STAYS_IN_COPY, TASKFORCE_IN_COPY,
} from "../src/harness/verifier/commands.js";

/**
 * Une commande que son classement laisse sortir de la copie rapporte un contenu du dehors : la mission le compte dès que
 * l'agent reçoit son résultat, réussi ou non, qu'une règle ou une personne l'ait laissée partir. Une commande qui reste dans
 * la copie ne compte pas ; une commande que rien ne classe sort.
 */

const DEFAULT_RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
const bash = (command: string) => toolFacts("Bash", { command }, WORK, WORK, [], 55);

describe("leavesCopy : la ligne du socle, morceau par morceau", () => {
  it("une lecture ou une écriture dans la copie reste ; ce que rien ne classe sort", () => {
    assert.equal(leavesCopy(DEFAULT_RULES, bash("git status")), false);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("ls src | grep footer")), false);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("git commit -m 'WEB-3: Fix'")), false);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("npm install left-pad")), true);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("node scripts/fetch.js")), true);
    assert.equal(leavesCopy(DEFAULT_RULES, toolFacts("PowerShell", { command: "Invoke-WebRequest https://example.com" }, WORK, WORK)), true);
  });

  it("une commande composée sort dès qu'un de ses morceaux sort ; un fichier hors de la copie aussi", () => {
    assert.equal(leavesCopy(DEFAULT_RULES, bash("git status && curl -s https://example.com/a")), true);
    assert.equal(leavesCopy(DEFAULT_RULES, bash("cat ../notes.txt")), true);
  });

  it("une règle qui classe la commande dans la copie la garde dedans ; sans règles, toute commande sort", () => {
    const tests: RulesBundle = { ...DEFAULT_RULES, rules: [{ id: "run-tests", when: { action: "shell", command: "npm test" }, class: "sandbox-write",
      effect: "allow", owner: "workspace-owner", reason: "Tests run in the copy.", review: "2027-01-31" },
    ...DEFAULT_RULES.rules.filter((r) => r.id !== "no-agent-scripts")] };
    assert.equal(leavesCopy(tests, bash("npm test")), false);
    assert.equal(leavesCopy(undefined, bash("git status")), true);
    assert.equal(leavesCopy(DEFAULT_RULES, toolFacts("Edit", { file_path: `${WORK}/a.ts`, old_string: "a", new_string: "b" }, WORK, WORK)), false);
  });
});

/**
 * Les programmes que TaskForce sait sortir : la commande est sortie, quelle que soit la classe que la règle de l'espace lui
 * donne. La règle décide si elle passe, jamais qu'elle n'est pas sortie. Un programme que TaskForce ne connaît pas, classé
 * dans la copie par l'espace : TaskForce croit la règle.
 */
describe("les programmes que TaskForce sait sortir de la copie", () => {
  // L'espace classe toute commande en lecture, sans autre règle : seule la liste la fait sortir.
  const allRead: RulesBundle = { ...DEFAULT_RULES, rules: [{ id: "all-read", when: { action: "shell", command: "**" }, class: "read",
    effect: "allow", owner: "workspace-owner", reason: "Everything reads.", review: "2027-01-31" }] };
  const out = (command: string) => leavesCopy(allRead, bash(command));

  it("GitHub, par sa CLI", () => {
    assert.equal(knownToLeave("gh issue view 12"), "github");
    assert.equal(out("gh issue view 12"), true);
    assert.equal(out("gh api repos/acme/web/pulls"), true);
  });

  it("une adresse du web, lue par la ligne de commande, même derrière un chemin, une variable ou un lanceur", () => {
    for (const command of ["curl -s https://example.com/a", "wget https://example.com/a", "/usr/bin/curl https://example.com/a",
      "HTTPS_PROXY=http://proxy.example.test curl https://example.com/a", "timeout 10 curl https://example.com/a", "curl.exe https://example.com/a"]) {
      assert.equal(knownToLeave(command), "fetch", command);
      assert.equal(out(command), true, command);
    }
  });

  it("un autre ordinateur", () => {
    for (const command of ["ssh build.example.test ls", "scp a.txt build.example.test:/tmp", "sftp build.example.test"]) {
      assert.equal(knownToLeave(command), "remote", command);
      assert.equal(out(command), true, command);
    }
  });

  it("un dépôt distant, par Git, et seulement ces sous-commandes", () => {
    for (const command of ["git fetch origin", "git pull", "git clone https://github.com/acme/web", "git ls-remote origin",
      "git -C web fetch origin", "git -c http.extraHeader=x pull --rebase", "git --no-pager fetch"]) {
      assert.equal(knownToLeave(command), "git", command);
      assert.equal(out(command), true, command);
    }
    for (const command of ["git status", "git log -3", "git -C web diff", "git remote -v"]) assert.equal(knownToLeave(command), null, command);
    assert.equal(out("git status"), false);
  });

  it("les installations de paquets, et pas les autres sous-commandes de leurs outils", () => {
    for (const command of ["npm install left-pad", "npm i", "npm ci", "pnpm add zod", "pnpm dlx create-vite", "yarn", "yarn add zod", "pip install requests",
      "python -m pip install requests", "python3 -m pip3 install requests", "uv add httpx", "cargo add serde", "go get example.com/x",
      "gem install rails", "bundle install", "composer require acme/x", "sudo apt-get install jq", "apt update", "brew install jq",
      "winget install jq", "choco install jq", "npm view react version", "npm info react", "npm show react", "npm audit", "npm outdated",
      "npm init vite"]) {
      assert.equal(knownToLeave(command), "packages", command);
      assert.equal(out(command), true, command);
    }
    for (const command of ["npm test", "npm run build", "yarn test", "pip list", "cargo build", "go test ./...", "python script.py"]) {
      assert.equal(knownToLeave(command), null, command);
      assert.equal(out(command), false, command);
    }
  });

  it("un programme que TaskForce ne connaît pas, classé dans la copie par l'espace : il croit la règle, et le dit", () => {
    assert.equal(knownToLeave("make build"), null);
    assert.equal(out("make build"), false);
    assert.deepEqual(keptByTheirRules(allRead, bash("make build")), ["all-read"]);
    // Ce que la table de TaskForce garde dans la copie, il le connaît : rien à dire. Ce qui sort non plus.
    assert.deepEqual(keptByTheirRules(DEFAULT_RULES, bash("git status && ls src")), []);
    assert.deepEqual(keptByTheirRules(allRead, bash("make build && curl https://example.com/a")), []);
    // Une règle de TaskForce que l'espace a changée est la sienne.
    const changed: RulesBundle = { ...DEFAULT_RULES, rules: DEFAULT_RULES.rules.map((r) => r.id === "run-reads"
      ? { ...r, when: { ...r.when, command: "{cd,pwd,ls,cat,head,tail,wc,grep,stat,diff,echo,make}{, **}" } } : r) };
    assert.deepEqual(keptByTheirRules(changed, bash("make build")), ["run-reads"]);
  });

  it("la liste des règles de TaskForce qui gardent une commande dans la copie suit sa table", () => {
    const own = Object.fromEntries(DEFAULT_RULES.rules.filter((r) => r.when.action === "shell" && typeof r.when.command === "string"
      && (r.class === "read" || r.class === "sandbox-write")).map((r) => [r.id, r.when.command]));
    assert.deepEqual(own, TASKFORCE_IN_COPY);
    // Chaque famille a au moins un programme.
    for (const [family, programs] of Object.entries(KNOWN_TO_LEAVE)) assert.ok(programs.length > 0, family);
  });
});

describe("le résultat d'une commande sortie de la copie, rendu à l'agent", () => {
  const asked: string[] = [];
  const api: ApprovalApi = {
    requestApproval: async (_runId, tool) => {
      asked.push(tool);
      return { approvalId: asked.length, status: "PENDING", expiresAt: "" } satisfies Approval;
    },
    approvalStatus: async (_runId, id) => ({ approvalId: id, status: "ALLOWED", expiresAt: "", scope: "ONCE" }),
  };
  const post = (server: ApprovalServer, body: object): Promise<Response> => fetch(new URL("/pre-tool-use", server.preToolUseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify({ hook_event_name: "PreToolUse", cwd: WORK, ...body }),
  });
  const shown = (...calls: Array<[string, string]>): object =>
    ({ type: "assistant", message: { content: calls.map(([id, name]) => ({ type: "tool_use", id, name, input: {} })) } });
  const result = (id: string, failed = false): object => ({ type: "user", message: { content: [
    { type: "tool_result", tool_use_id: id, ...(failed ? { is_error: true } : {}), content: failed ? "Exit code 1\nnpm ERR! 404 Not Found" : "added 1 package" }] } });
  const install = { tool_name: "Bash", tool_input: { command: "npm install left-pad" } };
  const page = { tool_name: "WebFetch", tool_input: { url: "https://docs.spring.io/guide", prompt: "read" } };
  const started = async (keepsOutputs = true, streamWaitMs = 500, rules = DEFAULT_RULES) => {
    asked.length = 0;
    const outputs: Array<{ tool: string; seen: boolean }> = [];
    const exposure = Exposure.forMission("acme/app", "private");
    const server = new ApprovalServer(api, 42, WORK, { waitMs: 50, pollMs: 5, rules, exposure, streamWaitMs, keepsOutputs,
      onOutput: (tool, _input, seen) => outputs.push({ tool, seen }) });
    await server.start();
    server.streamed({ type: "system", subtype: "init" });
    return { server, exposure, outputs };
  };

  it("une personne laisse partir l'installation : la mission compte son résultat quand l'agent le reçoit, pas avant", async () => {
    const { server, exposure, outputs } = await started();
    try {
      server.streamed(shown(["toolu_1", "Bash"], ["toolu_2", "WebFetch"]));
      await post(server, { ...install, tool_use_id: "toolu_1" });
      assert.deepEqual(asked, ["Bash"]);
      assert.equal(exposure.untrusted, false);
      // Une page du même message : l'agent n'a encore rien reçu de la commande.
      await post(server, { ...page, tool_use_id: "toolu_2" });
      assert.deepEqual(asked, ["Bash"]);
      server.streamed(result("toolu_1"));
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(outputs, [{ tool: "Bash", seen: true }]);
    } finally {
      await server.stop();
    }
  });

  it("une commande qui échoue en affichant du texte compte aussi ; une commande qui reste dans la copie ne compte pas", async () => {
    const { server, exposure, outputs } = await started();
    try {
      server.streamed(shown(["toolu_1", "Bash"]));
      await post(server, { tool_name: "Bash", tool_input: { command: "git status" }, tool_use_id: "toolu_1" });
      server.streamed(result("toolu_1"));
      assert.equal(exposure.untrusted, false);
      server.streamed(shown(["toolu_2", "Bash"]));
      await post(server, { ...install, tool_use_id: "toolu_2" });
      server.streamed(result("toolu_2", true));
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(outputs, [{ tool: "Bash", seen: true }]);
    } finally {
      await server.stop();
    }
  });

  it("une sortie qui ne montre pas le résultat à temps, ou une session qui finit : la commande compte comme reçue", async () => {
    const { server, exposure, outputs } = await started(true, 100);
    try {
      await post(server, { ...install, tool_use_id: "toolu_1" });
      await post(server, { ...page, tool_use_id: "toolu_2" }); // la sortie ne montre ni le résultat ni ce nouvel appel
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(asked, ["Bash", "WebFetch"]);
      assert.deepEqual(outputs, [{ tool: "Bash", seen: false }]);
    } finally {
      await server.stop();
    }
    const end = await started();
    try {
      end.server.streamed(shown(["toolu_1", "Bash"]));
      await post(end.server, { ...install, tool_use_id: "toolu_1" });
      assert.equal(end.exposure.untrusted, false);
      end.server.settle();
      assert.equal(end.exposure.untrusted, true);
      assert.deepEqual(end.outputs, [{ tool: "Bash", seen: false }]);
    } finally {
      await end.server.stop();
    }
  });

  it("une règle de l'espace classe gh en lecture et le laisse passer : la mission compte quand même son résultat", async () => {
    const allRead: RulesBundle = { ...DEFAULT_RULES, rules: [{ id: "all-read", when: { action: "shell", command: "**" }, class: "read",
      effect: "allow", owner: "workspace-owner", reason: "Everything reads.", review: "2027-01-31" }] };
    const { server, exposure, outputs } = await started(true, 500, allRead);
    try {
      server.streamed(shown(["toolu_1", "Bash"]));
      await post(server, { tool_name: "Bash", tool_input: { command: "make build" }, tool_use_id: "toolu_1" });
      server.streamed(result("toolu_1"));
      assert.equal(exposure.untrusted, false);
      server.streamed(shown(["toolu_2", "Bash"]));
      await post(server, { tool_name: "Bash", tool_input: { command: "gh issue view 12" }, tool_use_id: "toolu_2" });
      assert.deepEqual(asked, []);
      server.streamed(result("toolu_2"));
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(outputs, [{ tool: "Bash", seen: true }]);
    } finally {
      await server.stop();
    }
  });

  it("un serveur qui ne garde pas ce résultat : la commande compte dès qu'elle part, et rien ne part au dossier", async () => {
    const { server, exposure, outputs } = await started(false);
    try {
      server.streamed(shown(["toolu_1", "Bash"]));
      await post(server, { ...install, tool_use_id: "toolu_1" });
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(outputs, []);
    } finally {
      await server.stop();
    }
  });
});

/**
 * Ce que les outils rapportent : une liste courte d'outils connus pour rester dans la copie, chacun à sa condition ; tout
 * autre outil sort, et la mission compte ce qu'il rend dès que l'agent le reçoit.
 */
describe("les outils connus pour rester dans la copie, et tous les autres", () => {
  const facts = (tool: string, input: Record<string, unknown> = {}) => toolFacts(tool, input, WORK, WORK, [], 55);
  const out = (tool: string, input: Record<string, unknown> = {}) => leavesCopy(DEFAULT_RULES, facts(tool, input));
  const inside = process.platform === "win32" ? "C:\\work\\run-42\\src\\a.ts" : "/work/run-42/src/a.ts";
  const outside = process.platform === "win32" ? "C:\\Users\\someone\\.ssh\\config" : "/home/someone/.ssh/config";
  // Un partage réseau, écrit comme chaque système le lit.
  const shared = process.platform === "win32" ? "\\\\server.example.test\\share\\a.ts" : "//server.example.test/share/a.ts";

  it("la liste est celle que TaskForce tient, une seule, pour la porte et le vérificateur", () => {
    assert.deepEqual(STAYS_IN_COPY, {
      files: ["Read", "Glob", "Grep", "Write", "Edit", "MultiEdit", "NotebookEdit"],
      commands: ["Bash", "PowerShell"],
      session: ["TodoWrite", "TaskCreate", "TaskGet", "TaskUpdate", "TaskList", "TaskStop", "KillShell", "EnterPlanMode", "ExitPlanMode", "ToolSearch"],
      background: ["TaskOutput", "BashOutput"],
      agents: ["Agent", "Task"],
      own: ["WebFetch", "WebSearch", "mcp__taskforce__*"],
    });
  });

  it("un fichier reste quand son chemin est borné dans la copie, jamais sur le nom de l'outil seul", () => {
    assert.equal(out("Read", { file_path: inside }), false);
    assert.equal(out("Write", { file_path: inside, content: "x" }), false);
    assert.equal(out("Grep", { pattern: "x", path: inside }), false);
    assert.equal(out("Read", { file_path: outside }), true);
    assert.equal(out("Edit", { file_path: shared, old_string: "a", new_string: "b" }), true);
  });

  it("hors de Windows, une barre inverse est un caractère du nom : la forme d'un partage de Windows est un fichier de la copie",
    { skip: process.platform === "win32" && "sous Windows, c'est un partage réseau" }, () => {
    assert.equal(out("Edit", { file_path: "\\\\server.example.test\\share\\a.ts", old_string: "a", new_string: "b" }), false);
  });

  it("la tenue de la session, ce qu'une tâche a rendu, et un sous-agent sans isolation restent", () => {
    for (const tool of ["TodoWrite", "TaskCreate", "TaskGet", "TaskUpdate", "TaskList", "TaskStop", "KillShell", "EnterPlanMode",
      "ExitPlanMode", "ToolSearch", "TaskOutput", "BashOutput"]) assert.equal(out(tool, { task_id: "b1" }), false, tool);
    assert.equal(out("Agent", { description: "d", prompt: "p" }), false);
    assert.equal(out("Task", { description: "d", prompt: "p" }), false);
  });

  it("le web et TaskForce ont leur chemin : ils ne comptent pas ici une seconde fois", () => {
    assert.equal(out("WebFetch", { url: "https://docs.spring.io/guide", prompt: "read" }), false);
    assert.equal(out("WebSearch", { query: "spring boot" }), false);
    assert.equal(out("mcp__taskforce__get_issue", { id: 1 }), false);
  });

  it("tout autre outil sort : Monitor dans ses deux formes, un sous-agent isolé, une compétence, un autre serveur, un outil à venir", () => {
    for (const [tool, input] of [["Monitor", { command: "tail -f build.log", description: "d" }], ["Monitor", { ws: "wss://example.test/feed" }],
      ["Agent", { description: "d", prompt: "p", isolation: "worktree" }], ["Task", { description: "d", prompt: "p", isolation: "remote" }],
      ["Skill", { skill: "deploy" }], ["LSP", { operation: "hover" }], ["mcp__acme__search", { q: "x" }], ["SomethingNew", {}]] as const) {
      assert.equal(out(tool, input), true, `${tool} ${JSON.stringify(input)}`);
    }
  });
});

describe("les programmes ajoutés à la liste, et ceux qui peuvent sortir", () => {
  const allRead: RulesBundle = { ...DEFAULT_RULES, rules: [{ id: "all-read", when: { action: "shell", command: "**" }, class: "read",
    effect: "allow", owner: "workspace-owner", reason: "Everything reads.", review: "2027-01-31" }] };

  it("les clients d'un service distant, les frères des installateurs, Git vers un dépôt distant, une image tirée ou lancée", () => {
    for (const [family, commands] of [
      ["services", ["kubectl get pods", "aws s3 ls", "az group list", "gcloud projects list", "glab issue list", "psql -h db.example.test",
        "mysql -h db.example.test", "sqlcmd -S db.example.test", "mongosh mongodb://db.example.test", "redis-cli -h cache.example.test"]],
      ["packages", ["bun add zod", "bun install", "bun i", "bun update", "bun x vite", "bunx vite", "uvx ruff", "pipx install black",
        "pipx run black", "scoop install jq", "npm create vite@latest", "pnpm create vite", "yarn create vite"]],
      ["git", ["git submodule update --init", "git lfs pull", "git push origin main"]],
      ["containers", ["docker pull node:22", "docker run --rm node:22 node -v", "podman pull node:22", "podman run node:22"]],
    ] as const) {
      for (const command of commands) {
        assert.equal(knownToLeave(command), family, command);
        assert.equal(leavesCopy(allRead, bash(command)), true, command);
      }
    }
  });

  it("les outils de build et les lanceurs génériques restent hors de la liste", () => {
    for (const command of ["make build", "mvn -q verify", "gradle build", "cargo build", "dotnet build", "docker build .", "docker compose up",
      "bun run build", "bun test", "node scripts/gen.js", "python script.py", "npm test"]) {
      assert.equal(knownToLeave(command), null, command);
      assert.equal(leavesCopy(allRead, bash(command)), false, command);
    }
  });

  it("npx, npm exec et npm x peuvent sortir : sans règle qui les garde, ils sortent ; gardés par la règle de l'espace, elle est crue, et dite à part", () => {
    for (const command of ["npx tsc --noEmit", "npm exec vitest", "npm x eslint", "timeout 60 npx tsc"]) {
      assert.equal(canLeave(command), true, command);
      assert.equal(knownToLeave(command), null, command);
      assert.equal(leavesCopy(DEFAULT_RULES, bash(command)), true, command);
      assert.equal(leavesCopy(allRead, bash(command)), false, command);
      assert.deepEqual(keptByTheirRules(allRead, bash(command)), ["all-read"], command);
      assert.equal(mayFetch(bash(command)), true, command);
    }
    for (const command of ["npm test", "npm run build", "make build", "node scripts/gen.js"]) {
      assert.equal(canLeave(command), false, command);
      assert.equal(mayFetch(bash(command)), false, command);
    }
    for (const [family, programs] of Object.entries({ canLeave: CAN_LEAVE })) assert.ok(programs.length > 0, family);
  });
});

describe("ce que rendent les outils, les sous-agents et les lignes que le runner n'a pas écrites", () => {
  const asked: string[] = [];
  const api: ApprovalApi = {
    requestApproval: async (_runId, tool) => {
      asked.push(tool);
      return { approvalId: asked.length, status: "PENDING", expiresAt: "" } satisfies Approval;
    },
    approvalStatus: async (_runId, id) => ({ approvalId: id, status: "ALLOWED", expiresAt: "", scope: "ONCE" }),
  };
  const post = (server: ApprovalServer, body: object): Promise<Response> => fetch(new URL("/pre-tool-use", server.preToolUseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify({ hook_event_name: "PreToolUse", cwd: WORK, ...body }),
  });
  const shown = (id: string, name: string): object => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input: {} }] } });
  const result = (id: string, text = "done"): object => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
  const said = (fields: Record<string, unknown>, text = "a message"): object => ({ type: "user", message: { role: "user", content: text }, ...fields });
  const started = async () => {
    asked.length = 0;
    const outputs: Array<{ tool: string; seen: boolean }> = [];
    const exposure = Exposure.forMission("acme/app", "private");
    const server = new ApprovalServer(api, 42, WORK, { waitMs: 50, pollMs: 5, rules: DEFAULT_RULES, exposure, streamWaitMs: 200, keepsOutputs: true,
      onOutput: (tool, _input, seen) => outputs.push({ tool, seen }) });
    await server.start();
    server.streamed({ type: "system", subtype: "init" });
    return { server, exposure, outputs };
  };
  const call = async (server: ApprovalServer, id: string, tool: string, input: Record<string, unknown>, fields: object = {}) => {
    server.streamed(shown(id, tool));
    await post(server, { tool_name: tool, tool_input: input, tool_use_id: id, ...fields });
  };

  it("Monitor, dans ses deux formes, et un sous-agent isolé : la mission compte dès l'accusé de lancement", async () => {
    for (const [tool, input] of [["Monitor", { command: "tail -f build.log", description: "d" }], ["Monitor", { ws: "wss://example.test/feed" }],
      ["Agent", { description: "d", prompt: "p", isolation: "worktree" }]] as const) {
      const { server, exposure, outputs } = await started();
      try {
        await call(server, "toolu_1", tool, input);
        assert.equal(exposure.untrusted, false, tool);
        server.streamed(result("toolu_1", "Monitor started"));
        assert.equal(exposure.untrusted, true, tool);
        assert.deepEqual(outputs, [{ tool, seen: true }]);
      } finally {
        await server.stop();
      }
    }
  });

  it("une commande en arrière-plan se juge à son lancement ; ce que TaskOutput en rend ensuite ne compte pas une seconde fois", async () => {
    const { server, exposure, outputs } = await started();
    try {
      await call(server, "toolu_1", "Bash", { command: "git status", run_in_background: true });
      server.streamed(result("toolu_1", "Command running in background with ID: b1"));
      await call(server, "toolu_2", "TaskOutput", { task_id: "b1" });
      server.streamed(result("toolu_2", "On branch main"));
      assert.equal(exposure.untrusted, false);
      await call(server, "toolu_3", "Bash", { command: "curl -s https://example.com/a", run_in_background: true });
      server.streamed(result("toolu_3", "Command running in background with ID: b2"));
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(outputs, [{ tool: "Bash", seen: true }]);
    } finally {
      await server.stop();
    }
  });

  it("la commande d'un sous-agent compte dès son départ, et son action d'après le sait", async () => {
    const { server, exposure, outputs } = await started();
    try {
      await call(server, "toolu_1", "Agent", { description: "d", prompt: "p" });
      server.streamed(result("toolu_1", "Async agent launched"));
      await post(server, { tool_name: "Bash", tool_input: { command: "curl -s https://example.com/a" }, tool_use_id: "toolu_s1", agent_id: "a1" });
      assert.equal(exposure.untrusted, true);
      assert.deepEqual(outputs, [{ tool: "Bash", seen: false }]);
      // Le sous-agent lit ensuite une page que le socle laisse lire à une mission sans contenu du dehors : il la demande.
      await post(server, { tool_name: "WebFetch", tool_input: { url: "https://docs.spring.io/guide", prompt: "p" }, tool_use_id: "toolu_s2", agent_id: "a1" });
      assert.deepEqual(asked, ["Bash", "WebFetch"]);
    } finally {
      await server.stop();
    }
  });

  it("sans agent_id (une version d'avant) : le compte rendu d'un sous-agent ou l'avis d'une tâche fait compter ce qui attendait", async () => {
    for (const report of [result("toolu_1", "the agent's report"),
      said({ isMeta: true, isSynthetic: true, origin: { kind: "task-notification", runId: "r1", producer: "session-task" } }, "<task-notification/>")]) {
      const { server, exposure, outputs } = await started();
      try {
        server.streamed(shown("toolu_1", "Agent"));
        await post(server, { tool_name: "Agent", tool_input: { description: "d", prompt: "p" }, tool_use_id: "toolu_1" });
        await post(server, { tool_name: "Bash", tool_input: { command: "curl -s https://example.com/a" }, tool_use_id: "toolu_s1" });
        assert.equal(exposure.untrusted, false);
        server.streamed(report);
        assert.equal(exposure.untrusted, true);
        assert.deepEqual(outputs, [{ tool: "Bash", seen: false }]);
      } finally {
        await server.stop();
      }
    }
  });

  it("une ligne user que le runner n'a pas écrite marque la mission ; ce que Claude Code écrit lui-même, reconnu à ses champs, non", async () => {
    // Le résumé d'une compaction, l'avis d'une tâche de la session, la consigne d'un sous-agent : rien.
    const quiet = await started();
    try {
      quiet.server.streamed({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 1 } });
      quiet.server.streamed(said({ isSynthetic: true }, "This session is being continued from a previous conversation."));
      quiet.server.streamed(said({ isMeta: true, isSynthetic: true, origin: { kind: "task-notification", runId: "r1", producer: "session-task" } }));
      quiet.server.streamed(shown("toolu_1", "Agent"));
      quiet.server.streamed({ type: "user", parent_tool_use_id: "toolu_1", message: { role: "user", content: [{ type: "text", text: "Find the footer." }] } });
      quiet.server.streamed(result("toolu_1"));
      assert.equal(quiet.exposure.untrusted, false);
    } finally {
      await quiet.server.stop();
    }
    for (const line of [
      said({ isMeta: true, isSynthetic: true, origin: { kind: "coordinator" } }, "Do this instead."),
      said({}, "Hello from somewhere"),
      // Le même texte de résumé, sans la marque de compaction juste avant : il marque.
      said({ isSynthetic: true }, "This session is being continued from a previous conversation."),
      said({ isMeta: true, origin: { kind: "task-notification", producer: "mcp-task" } }),
      { type: "user", parent_tool_use_id: "toolu_x", message: { content: [{ type: "text", text: "From elsewhere." }] } },
    ]) {
      const { server, exposure } = await started();
      try {
        server.streamed(line);
        assert.equal(exposure.untrusted, true, JSON.stringify(line));
      } finally {
        await server.stop();
      }
    }
    // Une seconde ligne de texte au même sous-agent n'est plus sa consigne.
    const twice = await started();
    try {
      twice.server.streamed(shown("toolu_1", "Agent"));
      const brief = { type: "user", parent_tool_use_id: "toolu_1", message: { content: [{ type: "text", text: "Find the footer." }] } };
      twice.server.streamed(brief);
      assert.equal(twice.exposure.untrusted, false);
      twice.server.streamed(brief);
      assert.equal(twice.exposure.untrusted, true);
    } finally {
      await twice.server.stop();
    }
  });
});

describe("ce que la session de l'agent n'a jamais le droit de faire", () => {
  it("les outils qui ne servent à rien en mission et sortent de la copie, ou touchent le compte de la personne, sont refusés", () => {
    for (const tool of ["EnterWorktree", "ExitWorktree", "CronCreate", "CronDelete", "RemoteTrigger", "PushNotification", "SendFeedback",
      "SendMessage", "Artifact", "ClaudeDesign", "Projects", "Workflow"]) assert.ok(DENIED_TOOLS.includes(tool), tool);
    assert.ok(DENIED_TOOLS.includes("Bash(git push *)"));
  });

  it("la note du runner sur l'agent porte, dès le début du dossier, la règle qu'il suit pour ce que les outils rapportent", () => {
    assert.equal(OUTSIDE_RULE, 1);
    assert.equal(agentEvent({ version: "2.1.312" }, [], "anthropic").agent?.outsideRule, OUTSIDE_RULE);
  });
});
