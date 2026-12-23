import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { runAgent, unjudgedEvent } from "../src/agent.js";
import type { Claim, RunnerEvent } from "../src/api.js";
import type { ApprovalApi } from "../src/approvals.js";
import { parseRunnerConfigFile, type RunnerConfig } from "../src/config.js";
import { EventRelay, type EventSink } from "../src/events.js";
import { ConfigGuard, GATE_SILENT, SETTINGS_CHANGED } from "../src/guard.js";
import type { RulesBundle } from "../src/harness/engine/rules-engine.js";
import { run } from "../src/proc.js";

const RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;

const claim: Claim = {
  runId: 7, issueId: 55, issueKey: "WEB-12", title: "Fix the footer", description: "wait-for-nothing",
  projectId: 12, projectName: "Website", workspaceSlug: "acme", repoFullName: "acme/website", model: null, sessionExpiresAt: "",
};

const api: ApprovalApi & EventSink = {
  requestApproval: async () => { throw new Error("no approval expected"); },
  approvalStatus: async () => { throw new Error("no approval expected"); },
  events: async () => undefined,
};

/** Un lanceur à la place de `claude` : un `.cmd` sous Windows, un script ailleurs, comme ce qu'installe npm. */
function launcher(dir: string): string {
  const script = fileURLToPath(new URL("./fixtures/conversation-agent.mjs", import.meta.url));
  if (process.platform === "win32") {
    const path = join(dir, "agent.cmd");
    writeFileSync(path, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    return path;
  }
  const path = join(dir, "agent.sh");
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(path, 0o755);
  return path;
}

async function withAgent(body: (config: RunnerConfig, work: string) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "tf-conversation-"));
  try {
    const base = parseRunnerConfigFile({});
    await body({
      ...base, apiUrl: "http://localhost:1/api", clientId: "tf-runner-test", clientSecret: "s", home, gateHome: join(home, "gate"),
      agent: { ...base.agent, command: launcher(home), auth: "api-key" },
    }, home);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

const env = process.env;

describe("la conversation avec l'agent, par son vrai processus (R140)", () => {
  // `agent.auth: "api-key"` : le faux agent n'a besoin de rien, mais la configuration exige la variable.
  process.env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY ?? "test-key-not-used";

  it("le brief passe par l'entrée stream-json, l'entrée se ferme au résultat, l'écriture est signalée, la session revient", async () => {
    await withAgent(async (config, work) => {
      let writes = 0;
      const outcome = await runAgent(config, claim, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules: RULES, onWrite: () => { writes++; },
      }, api);
      assert.equal(outcome.ok, true, outcome.text);
      assert.match(outcome.text, /resume=none; prompt=You are working on a task delegated/);
      assert.equal(writes, 1);
      assert.equal(outcome.sessionId, "22222222-2222-4222-8222-222222222222");
    });
  });

  it("ce que l'agent lit sur le web part au dossier, à un serveur qui donne les sources de la mission, et seulement à lui (ADR-032)", async () => {
    await withAgent(async (config, work) => {
      const sent: Array<Record<string, unknown>> = [];
      const sink = { ...api, events: async (_run: number, events: Array<Record<string, unknown>>) => { sent.push(...events); } };
      const sources = [{ url: "https://docs.example.com/", from: "workspace" as const, by: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b" }];
      const outcome = await runAgent(config, { ...claim, title: "read-the-web", sources }, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules: RULES,
      }, sink);
      assert.equal(outcome.ok, true, outcome.text);
      const reads = sent.filter((e) => e.kind === "read");
      assert.equal(reads.length, 2, JSON.stringify(sent.map((e) => e.kind)));
      const [page, search] = reads as Array<{ tool: string; input?: string; read: Record<string, unknown> }>;
      assert.equal(page?.tool, "WebFetch");
      assert.match(page?.input ?? "", /^sha256:[0-9a-f]{64}$/);
      assert.deepEqual({ ...page?.read, at: "", received: "" }, {
        action: "web.fetch", ok: true, url: "https://docs.example.com/guide?v=2", source: "provided", status: 200, statusText: "OK",
        contentType: "text/html", pageChars: 1204, at: "", received: "",
      });
      assert.deepEqual(search?.read.results, ["https://docs.example.com/guide"]);
      assert.equal(search?.read.query, "example guide");

      // Un serveur d'avant ne donne pas de sources : il ne reçoit aucun événement de lecture, qui lui ferait refuser le lot.
      sent.length = 0;
      await runAgent(config, { ...claim, title: "read-the-web" }, work, "token", { mode: "repo", branch: "tf/web-12-r7", rules: RULES }, sink);
      assert.equal(sent.filter((e) => e.kind === "read").length, 0);
      assert.ok(sent.length > 0);
    });
  });

  it("une correction tapée pendant le travail arrive à l'agent, et le canal se referme à la fin", async () => {
    await withAgent(async (config, work) => {
      const told: boolean[] = [];
      let channel: ((text: string) => boolean) | null = null;
      const outcome = await runAgent(config, { ...claim, title: "wait-for-correction" }, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules: RULES,
        onWrite: () => { told.push(channel?.("use tabs") ?? false); },
        onConversation: (tell) => { channel = tell; },
      }, api);
      assert.equal(outcome.ok, true, outcome.text);
      assert.deepEqual(told, [true]);
      assert.match(outcome.text, /heard=use tabs/);
      assert.equal(channel, null);
    });
  });

  it("une session qui n'existe plus sur ce poste : l'agent repart du brief, sans elle", async () => {
    await withAgent(async (config, work) => {
      const followUp = {
        parentRunId: 6, worktreeRun: 6, branch: "tf/web-12-r6", base: "a".repeat(40),
        sessionId: "11111111-1111-4111-8111-111111111111", pullRequestUrl: null,
        comments: [{ path: "a.ts", line: 3, side: "new" as const, text: "Rename this" }],
      };
      const outcome = await runAgent(config, { ...claim, followUp }, work, "token", { mode: "repo", branch: followUp.branch, rules: RULES }, api);
      assert.equal(outcome.ok, true, outcome.text);
      assert.match(outcome.text, /resume=none; prompt=The person who delegated WEB-12/);
    });
  });

  it("une session qui existe : l'agent la continue", async () => {
    await withAgent(async (config, work) => {
      const followUp = {
        parentRunId: 6, worktreeRun: 6, branch: "tf/web-12-r6", base: "a".repeat(40),
        sessionId: "33333333-3333-4333-8333-333333333333", pullRequestUrl: null,
        comments: [{ path: "a.ts", line: 3, side: "new" as const, text: "Rename this" }],
      };
      const outcome = await runAgent(config, { ...claim, followUp }, work, "token", { mode: "repo", branch: followUp.branch, rules: RULES }, api);
      assert.match(outcome.text, /resume=33333333-3333-4333-8333-333333333333/);
    });
  });
});

describe("la porte cède pendant la mission : le runner arrête l'agent, et le dossier de preuve le dit", () => {
  /** Un faux TaskForce qui garde les événements reçus. */
  function recording(): { api: ApprovalApi & EventSink; events: RunnerEvent[] } {
    const events: RunnerEvent[] = [];
    return { events, api: { ...api, events: async (_runId, batch) => { events.push(...batch); } } };
  }

  it("une action lancée sans passer par la porte : l'agent s'arrête, le run finit en échec avec la raison", async () => {
    await withAgent(async (config, work) => {
      const { api: recorder, events } = recording();
      const outcome = await runAgent(config, { ...claim, title: "skip-the-gate" }, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules: RULES,
      }, recorder);
      assert.equal(outcome.ok, false);
      assert.equal(outcome.alarm, true);
      assert.match(outcome.text, /^Claude Code tried to run Write without passing it to the mission's rules first/);
      const decision = events.find((e) => e.kind === "decision" && e.rule === GATE_SILENT);
      assert.equal(decision?.effect, "deny");
      assert.equal(decision?.tool, "Write");
      assert.ok(events.some((e) => e.kind === "error" && e.text === outcome.text));
    });
  });

  /** Une chronologie qui ne sait pas dire un genre d'événement : elle lève une erreur. */
  class FailingRelay extends EventRelay {
    constructor(sink: EventSink, private readonly kind: RunnerEvent["kind"]) {
      super(sink, claim.runId);
    }

    override push(events: RunnerEvent[]): void {
      if (events.some((e) => e.kind === this.kind)) throw new Error(`cannot say a ${this.kind} event`);
      super.push(events);
    }
  }

  /** Les fichiers de la mission, dont celui qui porte son jeton : il n'en reste rien après elle. */
  const left = (config: RunnerConfig): string[] => readdirSync(join(config.home, "tmp"));

  it("la même action, que la chronologie ne sait pas dire : l'alarme part quand même, et le dossier marque l'étape", async () => {
    await withAgent(async (config, work) => {
      const { api: recorder, events } = recording();
      const relay = new FailingRelay(recorder, "tool");
      const outcome = await runAgent(config, { ...claim, title: "skip-the-gate" }, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules: RULES, relay,
      }, recorder);
      await relay.close();
      assert.equal(outcome.alarm, true, outcome.text);
      assert.ok(events.some((e) => e.kind === "decision" && e.rule === GATE_SILENT && e.tool === "Write"));
      assert.ok(events.some((e) => e.kind === "error" && e.text.startsWith("The runner could not read one step of Claude Code")));
      assert.deepEqual(left(config), []);
    });
  });

  it("un jugement qui lève une erreur : l'action est refusée, le dossier le dit, et l'alarme part quand même", async () => {
    await withAgent(async (config, work) => {
      const { api: recorder, events } = recording();
      // Une règle sans conditions : le moteur refuse de juger.
      const rules = { ...RULES, rules: [{ id: "no-when", effect: "allow" }] } as unknown as RulesBundle;
      const outcome = await runAgent(config, { ...claim, title: "skip-the-gate" }, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules,
      }, recorder);
      assert.equal(outcome.alarm, true, outcome.text);
      const decisions = events.filter((e) => e.kind === "decision").map(({ n: _n, ...event }) => event);
      assert.deepEqual(decisions[0], unjudgedEvent("Write"));
      assert.equal(decisions[1]?.rule, GATE_SILENT);
      assert.deepEqual(left(config), []);
    });
  });

  it("un départ qui échoue (le brief n'entre pas au dossier) : l'erreur se dit, et rien ne reste de la mission", async () => {
    await withAgent(async (config, work) => {
      await assert.rejects(runAgent(config, claim, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules: RULES, relay: new FailingRelay(api, "brief"),
      }, api), /cannot say a brief event/);
      assert.deepEqual(left(config), []);
    });
  });

  it("des réglages de la personne qui changent sur une clé de la porte : refusés, et la mission s'arrête", async () => {
    await withAgent(async (config, work) => {
      let user: Record<string, string> = {};
      const guard = await ConfigGuard.begin({ readUser: () => user, readPolicy: async () => null });
      user = { hooks: "[...]" };
      const { api: recorder, events } = recording();
      const outcome = await runAgent(config, { ...claim, title: "settings-change" }, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules: RULES, guard,
      }, recorder);
      assert.equal(outcome.ok, false);
      assert.equal(outcome.alarm, true);
      assert.match(outcome.text, /settings on this computer changed during the mission \(hooks in /);
      assert.ok(events.some((e) => e.kind === "decision" && e.rule === SETTINGS_CHANGED && e.effect === "deny"));
    });
  });

  it("après l'alarme, le hook refuse toute action, le temps que Claude Code s'arrête (R159, revue de la porte, M2 b)", async () => {
    await withAgent(async (config, work) => {
      let user: Record<string, string> = {};
      const guard = await ConfigGuard.begin({ readUser: () => user, readPolicy: async () => null });
      user = { hooks: "[...]" };
      const outcome = await runAgent(config, { ...claim, title: "settings-change then-act" }, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules: RULES, guard,
      }, api);
      assert.equal(outcome.alarm, true);
      // Une lecture dans la copie, que les règles laissent passer d'ordinaire : refusée, la mission s'arrêtant.
      const after = JSON.parse(readFileSync(join(work, "after-alarm.json"), "utf8")) as { permissionDecision?: string; permissionDecisionReason?: string };
      assert.equal(after.permissionDecision, "deny");
      assert.match(after.permissionDecisionReason ?? "", /stopped this mission/);
    });
  });

  it("des réglages qui changent hors de la porte (le modèle, le thème) : refusés pour la mission, qui continue", async () => {
    await withAgent(async (config, work) => {
      const guard = await ConfigGuard.begin({ readUser: () => ({}), readPolicy: async () => null });
      const outcome = await runAgent(config, { ...claim, title: "settings-change" }, work, "token", {
        mode: "repo", branch: "tf/web-12-r7", rules: RULES, guard,
      }, api);
      assert.equal(outcome.ok, true, outcome.text);
      assert.equal(outcome.alarm, undefined);
    });
  });
});

describe("la sortie d'un processus", () => {
  it("un caractère coupé entre deux morceaux de la sortie reste entier", async () => {
    // « é » (2 octets) écrit en deux morceaux séparés dans le temps.
    const split = "process.stdout.write(Buffer.from([0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9, 0x0a])), 100);";
    const result = await run(process.execPath, ["-e", split], { timeoutMs: 30_000 });
    assert.equal(result.stdout, "é\n");
  });

  it("une ligne que l'appelant ne sait pas lire : le processus s'arrête, puis l'erreur lui revient", async () => {
    const heard: number[] = [];
    const started = performance.now();
    await assert.rejects(run(process.execPath, ["-e", "setInterval(() => console.log(process.pid), 5);"], {
      timeoutMs: 60_000,
      onStdoutLine: (line) => { heard.push(Number(line)); throw new Error("not readable"); },
    }), /not readable/);
    assert.ok(performance.now() - started < 45_000, "stopped by the error, not by the time limit");
    assert.equal(heard.length, 1); // plus rien ne lui passe après l'erreur
    assert.throws(() => process.kill(heard[0] ?? 0, 0), { code: "ESRCH" });
  });
});

describe("l'entrée d'un processus qui travaille encore", () => {
  it("les écritures passent, et la fermeture termine le processus", async () => {
    const echo = "process.stdin.pipe(process.stdout);";
    let stdin: { write(text: string): boolean; end(): void } | null = null;
    const finished = run(process.execPath, ["-e", echo], { onStdin: (channel) => { stdin = channel; }, timeoutMs: 30_000 });
    assert.ok(stdin);
    const channel = stdin as { write(text: string): boolean; end(): void };
    assert.equal(channel.write("first\n"), true);
    assert.equal(channel.write("second\n"), true);
    channel.end();
    assert.equal(channel.write("too late\n"), false);
    channel.end(); // une seconde fermeture ne fait rien
    const result = await finished;
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "first\nsecond\n");
  });
});
