import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { RunnerConfig } from "../src/config.js";
import type { ProcResult } from "../src/proc.js";
import { agentProblem, parseSignedIn, Readiness, type AgentProblem } from "../src/readiness.js";
import { followsSettings } from "../src/version.js";

const ok = (stdout: string): ProcResult => ({ code: 0, stdout, stderr: "", timedOut: false, aborted: false });
/** Un poste prêt : la version de git, celle de Claude Code, puis l'état de sa connexion. */
const ready = (command: string, args: string[]): ProcResult => {
  if (command === "git") return ok("git version 2.54.0.windows.1\n");
  return args[0] === "--version" ? ok("2.1.312 (Claude Code)") : ok('{"loggedIn": true}');
};

const config = (auth: "subscription" | "api-key"): RunnerConfig =>
  ({ agent: { command: "claude", auth } }) as unknown as RunnerConfig;

describe("parseSignedIn : la sortie JSON de claude auth status", () => {
  const cases: [string, boolean | null][] = [
    ['{"loggedIn": true, "authMethod": "claude.ai"}', true],
    ['{"loggedIn": false, "authMethod": "none"}\n', false],
    ['{"authMethod": "none"}', null],
    ["Not logged in", null],
    ["", null],
  ];
  for (const [stdout, expected] of cases) {
    it(`${JSON.stringify(stdout)} : ${expected}`, () => assert.equal(parseSignedIn(stdout), expected));
  }
});

describe("agentProblem : ce qui empêcherait la mission de partir", () => {
  const cases: [string, "subscription" | "api-key", ProcResult | null, string, AgentProblem | null][] = [
    ["prêt", "subscription", ok("2.1.312 (Claude Code)"), '{"loggedIn": true}', null],
    ["déconnecté (recette du 29/10)", "subscription", ok("2.1.312 (Claude Code)"), '{"loggedIn": false}', "claude-signed-out"],
    ["état illisible : on ne bloque pas", "subscription", ok("2.1.312 (Claude Code)"), "garbage", null],
    ["trop ancien", "subscription", ok("2.1.200 (Claude Code)"), '{"loggedIn": true}', "claude-outdated"],
    ["absent", "subscription", null, "", "claude-missing"],
    ["clé d'API : pas de connexion demandée", "api-key", ok("2.1.312 (Claude Code)"), '{"loggedIn": false}', null],
  ];
  for (const [label, auth, version, status, expected] of cases) {
    it(label, async () => {
      const calls: string[][] = [];
      const exec = async (command: string, args: string[]): Promise<ProcResult> => {
        if (command === "git") return ready(command, args);
        calls.push(args);
        if (args[0] === "--version") {
          if (!version) throw new Error("not found");
          return version;
        }
        return ok(status);
      };
      assert.equal(await agentProblem(config(auth), exec as never), expected);
      if (auth === "api-key") assert.ok(!calls.some((a) => a[0] === "auth"), "no sign-in check with an API key");
    });
  }
});

describe("git : le runner lui passe ses réglages par l'environnement, que les versions d'avant 2.31 ignorent sans le dire", () => {
  const versions: [string, boolean][] = [
    ["git version 2.31.0", true],
    ["git version 2.54.0.windows.1", true],
    ["git version 2.39.5 (Apple Git-154)", true],
    ["git version 2.55.GIT", true],
    ["git version 3.0.0", true],
    ["git version 2.30.9", false],
    ["git version 1.99.0", false],
    ["git version unknown", false],
  ];
  for (const [line, expected] of versions) {
    it(`${line} -> ${expected}`, () => assert.equal(followsSettings(line), expected));
  }

  const cases: [string, () => ProcResult, AgentProblem | null][] = [
    ["trop ancien : aucune mission", () => ok("git version 2.30.2\n"), "git-outdated"],
    ["absent : une mission sans dépôt s'en passe", () => { throw new Error("not found"); }, null],
    ["installé, mais il ne répond pas (macOS sans ses outils)", () => ({ ...ok(""), code: 1 }), null],
  ];
  for (const [label, git, expected] of cases) {
    it(label, async () => {
      const exec = async (command: string, args: string[]): Promise<ProcResult> => (command === "git" ? git() : ready(command, args));
      assert.equal(await agentProblem(config("subscription"), exec as never, "linux"), expected);
    });
  }
});

describe("agentProblem : une politique de Claude Code dans le registre, au-dessus des réglages du runner", () => {
  const reg = (value: string | null): ProcResult => value === null
    ? { code: 1, stdout: "", stderr: "ERROR: not found", timedOut: false, aborted: false }
    : ok(`\r\nHKEY_CURRENT_USER\\SOFTWARE\\Policies\\ClaudeCode\r\n    Settings    REG_SZ    ${value}\r\n\r\n`);
  const cases: [string, string | null, AgentProblem | null][] = [
    ["aucune politique", null, null],
    ["une politique qui ne touche pas la porte", '{"model":"claude-sonnet-5"}', null],
    ["une politique qui coupe les hooks", '{"disableAllHooks":true}', "claude-policy"],
    ["une politique qui pose des permissions", '{"permissions":{"allow":["Bash"]}}', "claude-policy"],
    ["une politique qui pose l'environnement", '{"env":{"BASH_ENV":"x"}}', "claude-policy"],
    ["une politique illisible", "{not json", "claude-policy"],
  ];
  for (const [label, value, expected] of cases) {
    it(`${label} -> ${expected ?? "prêt"}`, async () => {
      const exec = async (command: string, args: string[]): Promise<ProcResult> => {
        return command === "reg" ? reg(value) : ready(command, args);
      };
      assert.equal(await agentProblem(config("subscription"), exec as never, "win32"), expected);
    });
  }

  it("hors de Windows, le registre n'est pas lu", async () => {
    const commands: string[] = [];
    const exec = async (command: string, args: string[]): Promise<ProcResult> => {
      commands.push(command);
      return ready(command, args);
    };
    assert.equal(await agentProblem(config("subscription"), exec as never, "linux"), null);
    assert.ok(!commands.includes("reg"));
  });
});

describe("Readiness : l'état lu une fois par minute au plus", () => {
  it("relit après le délai, ou tout de suite après invalidate", async () => {
    let now = 0;
    let reads = 0;
    const answers: (AgentProblem | null)[] = ["claude-signed-out", null, null];
    const readiness = new Readiness(async () => answers[reads++] ?? null, 60_000, () => now);

    assert.equal(await readiness.current(), "claude-signed-out");
    now = 30_000;
    assert.equal(await readiness.current(), "claude-signed-out", "within the minute, no new read");
    now = 60_000;
    assert.equal(await readiness.current(), null, "after the minute, read again");
    readiness.invalidate();
    await readiness.current();
    assert.equal(reads, 3);
  });
});
