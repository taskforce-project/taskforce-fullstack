import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { agentEnv, agentSettings, runAgent } from "../src/agent.js";
import type { Approval, Claim, MissionUsage, Ruling, RunnerEvent, WorkPlace } from "../src/api.js";
import { ApprovalServer, TOOL_TIME, type ApprovalApi, type ApprovalServerOptions } from "../src/approvals.js";
import { parseRunnerConfigFile, type RunnerConfig } from "../src/config.js";
import type { EventSink } from "../src/events.js";
import type { RulesBundle } from "../src/harness/engine/rules-engine.js";
import { describeToolInput, toEvents } from "../src/stream.js";
import { TREE_RULE, WorkTree } from "../src/work-tree.js";

/**
 * L'arbre du travail (contracts/README.md, « The work tree ») : de quel appel et de quel sous-agent vient chaque événement. Les
 * `fixtures/sub-agents-*.json` sont de vraies sessions de la CLI 2.1.312, face à une fausse API : deux sous-agents en
 * parallèle, dont le premier en lance un troisième.
 */

const RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";

type Line = Record<string, unknown>;
interface Recorded {
  steps: Array<{ line?: Line; hook?: string; body?: Line }>;
  transcripts: Record<string, Line[]>;
}
const recorded = (name: string): Recorded =>
  JSON.parse(readFileSync(new URL(`./fixtures/sub-agents${name}-2.1.312.json`, import.meta.url), "utf8")) as Recorded;

function withFolder<T>(body: (folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), "tf-tree-"));
  const clean = (): void => rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  let result: T;
  try {
    result = body(folder);
  } catch (e) {
    clean();
    throw e;
  }
  if (result instanceof Promise) return result.finally(clean) as T;
  clean();
  return result;
}

/** Range les conversations des sous-agents comme Claude Code, sous `projects`, et rend celle de la mission. */
function keep(projects: string, transcripts: Recorded["transcripts"]): string {
  const folder = join(projects, "-work", "session", "subagents");
  mkdirSync(folder, { recursive: true });
  for (const [id, lines] of Object.entries(transcripts)) {
    writeFileSync(join(folder, `agent-${id}.jsonl`), lines.map((line) => JSON.stringify(line)).join("\n"));
  }
  return join(projects, "-work", "session.jsonl");
}

/** Rejoue une session dans l'arbre, comme le runner la lit : les hooks jugés, la sortie dans l'ordre ; chaque ligne dure 1 s. */
function replay(session: Recorded, projects: string, transcript: string | null): { tree: WorkTree; events: RunnerEvent[] } {
  let clock = 0;
  const tree = new WorkTree({ projects, now: () => clock });
  const events: RunnerEvent[] = [];
  if (transcript) tree.keptIn(transcript);
  for (const { line, hook, body } of session.steps) {
    clock += 1_000;
    if (hook === "PreToolUse") {
      events.push({ kind: "decision", text: "", work: tree.judged({ id: String(body?.tool_use_id), tool: String(body?.tool_name),
        ...(body?.agent_id ? { agent: String(body.agent_id) } : {}) }) });
    } else if (hook) {
      if (typeof body?.duration_ms === "number") tree.took(String(body.tool_use_id), body.duration_ms);
    } else {
      events.push(...toEvents(line, WORK, tree), ...tree.read(line));
    }
  }
  events.push(...tree.settle());
  return { tree, events };
}

const of = (events: RunnerEvent[], kind: string): RunnerEvent[] => events.filter((e) => e.kind === kind);
const works = (events: RunnerEvent[], kind: string): WorkPlace[] => of(events, kind).map((e) => e.work ?? {});
const ended = (events: RunnerEvent[], agent: number): NonNullable<WorkPlace["ended"]> => {
  const found = works(events, "agent-ended").filter((work) => work.agent === agent);
  assert.equal(found.length, 1);
  return found[0]!.ended!;
};

/** Ce que les vérificateurs exigent d'un dossier : aucun appel à deux sous-agents, aucun résultat sans demande ni jugement. */
function holdsTogether(events: RunnerEvent[]): void {
  const launched = new Set(works(events, "agent-started").map((work) => work.agent));
  const said = new Set<number>();
  const by = new Map<number, number | undefined>();
  for (const { kind, work } of events) {
    if (work?.agent !== undefined) assert.ok(launched.has(work.agent), `agent ${work.agent} was launched`);
    if (work?.call === undefined || kind === "agent-started") continue;
    if (by.has(work.call)) assert.equal(by.get(work.call), work.agent, `call ${work.call} is of one agent`);
    by.set(work.call, work.agent);
    if (["done", "error", "read", "output"].includes(kind)) assert.ok(said.has(work.call), `call ${work.call} was asked or judged first`);
    else said.add(work.call);
  }
}

describe("l'arbre du travail, sur de vraies sessions de la CLI", () => {
  it("dit qui a lancé qui, ce que chacun a fait et comment il a fini", () => withFolder((projects) => {
    const session = recorded("");
    const { events } = replay(session, projects, keep(projects, session.transcripts));
    holdsTogether(events);

    assert.deepEqual(works(events, "agent-started"), [
      { call: 1, agent: 1, started: { name: "Find the footer", type: "general-purpose", background: false } },
      { call: 2, agent: 2, started: { name: "Read the tests", type: "Explore", modelAsked: "haiku", background: false } },
      { call: 6, agent: 3, started: { parent: 1, name: "Check one link", type: "general-purpose", background: false } },
    ]);
    assert.deepEqual(of(events, "agent-started").map((e) => e.body), ["PROMPT-A find it", "PROMPT-B read them", "PROMPT-C check it"]);
    // La sortie de la CLI ne donne qu'un jeton de sortie par réponse : le vrai compte vient de la conversation.
    assert.deepEqual(ended(events, 1).tokens, { input: 600, output: 1800, cacheRead: 6000, cacheWrite: 1200 });
    assert.deepEqual({ ...ended(events, 2), durationMs: 0 }, {
      status: "completed", durationMs: 0, actions: 1, tokens: { input: 60, output: 180, cacheRead: 600, cacheWrite: 120 },
      tokensFrom: "transcript", compactions: 0, models: ["claude-haiku-5-5"],
    });
    assert.ok((ended(events, 2).durationMs ?? 0) > 0);
    // Chaque appel réussi a son résultat, avec le temps que Claude Code lui donne ; le refus a le sien, une erreur sans temps.
    assert.equal(of(events, "done").length, 7);
    assert.ok(works(events, "done").every((work) => work.durationMs !== undefined));
    assert.equal(of(events, "error").length, 1);
    assert.equal(works(events, "error")[0]?.agent, 1);
    assert.equal(works(events, "error")[0]?.durationMs, undefined);
    // Les textes : ceux de l'agent principal ne nomment aucun sous-agent.
    assert.deepEqual(of(events, "text").map((e) => [e.work?.agent ?? null, e.text]).sort(),
      [[1, "A DONE"], [1, "A thinks."], [2, "B DONE"], [3, "C DONE"], [null, "I split the work."], [null, "MAIN DONE"]].sort());
  }));

  it("un sous-agent en échec dit pourquoi, sans durée ni compte inventés", () => withFolder((projects) => {
    const session = recorded("-failed");
    const { events } = replay(session, projects, keep(projects, session.transcripts));
    holdsTogether(events);
    const failed = of(events, "agent-ended").find((e) => e.work?.ended?.status === "failed");
    assert.match(failed?.text ?? "", /^Agent terminated early due to an API error/);
    assert.equal(failed?.work?.ended?.durationMs, undefined);
    assert.equal(failed?.work?.ended?.actions, undefined);
    assert.equal(works(events, "agent-started")[0]?.started?.background, true);
  }));

  it("une conversation résumée en route se compte, et le sous-agent reste le même", () => withFolder((projects) => {
    const session = recorded("-compacted");
    const { events } = replay(session, projects, keep(projects, session.transcripts));
    holdsTogether(events);
    assert.deepEqual([1, 2, 3].map((agent) => ended(events, agent).compactions).sort(), [0, 0, 1]);
  }));

  it("sans la conversation entière, les jetons de sortie manquent : jamais un total partiel, jamais zéro", () => withFolder((projects) => {
    const session = recorded("");
    const short = Object.fromEntries(Object.entries(session.transcripts).map(([id, lines]) => [id, lines.slice(0, -1)]));
    for (const transcript of [null, keep(projects, short), join(projects, "-work", "other.jsonl")]) {
      const end = ended(replay(session, projects, transcript).events, 1);
      assert.deepEqual(end.tokens, { input: 600, cacheRead: 6000, cacheWrite: 1200 });
      assert.equal(end.tokensFrom, "stream");
      assert.equal(end.compactions, undefined);
    }
  }));

  it("ne lit aucune conversation hors du dossier de Claude Code, quoi qu'en dise un hook", () => withFolder((folder) => {
    const session = recorded("");
    const elsewhere = keep(join(folder, "elsewhere"), session.transcripts);
    for (const path of [elsewhere, `${join(folder, "projects")}${join("/", "..", "elsewhere", "-work", "session.jsonl")}`, "session.jsonl",
      "\\\\host.example.test\\share\\session.jsonl", elsewhere.replace(/\.jsonl$/, ".txt")]) {
      assert.equal(ended(replay(session, join(folder, "projects"), path).events, 1).tokensFrom, "stream", path);
    }
  }));
});

describe("l'arbre du travail, ligne à ligne", () => {
  const launch = (more: Line = {}): Line => ({ type: "system", subtype: "task_started", task_id: "a1", tool_use_id: "t1", task_type: "local_agent",
    subagent_type: "Explore", description: "Look", prompt: "Look at it", spawn_depth: 1, is_backgrounded: true, ...more });
  const answer = (id: string, usage: Line = { input_tokens: 5, output_tokens: 1 }, model = "claude-haiku-5"): Line => ({ type: "assistant", agent_id: "a1",
    message: { id, model, usage, content: [] } });
  const over = (more: Line = {}): Line => ({ type: "system", subtype: "task_notification", task_id: "a1", status: "completed", ...more });
  const kinds = (events: RunnerEvent[]): string[] => events.map((e) => e.kind);

  it("attend que la dernière réponse soit écrite, puis dit la fin sans elle", () => {
    let clock = 0;
    const tree = new WorkTree({ projects: "/nowhere", now: () => clock });
    tree.read(launch());
    tree.read(answer("m1"));
    assert.deepEqual(tree.read(over()), []);
    clock = 1_000;
    assert.deepEqual(tree.read({ type: "system", subtype: "status" }), []);
    clock = 3_000;
    assert.deepEqual(kinds(tree.read(null)), ["agent-ended"]);
    assert.deepEqual(tree.settle(), []);
  });

  it("un sous-agent repris garde son numéro, son lancement et sa première fin", () => {
    const tree = new WorkTree({ projects: "/nowhere" });
    assert.deepEqual(kinds(tree.read(launch())), ["agent-started"]);
    tree.read(over());
    assert.deepEqual(kinds(tree.read(launch({ run_id: "2" }))), []);
    tree.read(over({ status: "failed" }));
    const end = tree.settle();
    assert.deepEqual(end.map((e) => e.work?.ended?.status), ["completed"]);
  });

  it("une tâche qui n'est pas un sous-agent, ou un état inconnu, ne dit rien", () => {
    const tree = new WorkTree({ projects: "/nowhere" });
    assert.deepEqual(tree.read({ type: "system", subtype: "task_started", task_id: "b1", task_type: "local_bash", description: "sleep" }), []);
    assert.deepEqual(tree.read({ type: "system", subtype: "task_notification", task_id: "b1", status: "completed" }), []);
    tree.read(launch());
    tree.read(over({ status: "paused" }));
    assert.deepEqual(tree.settle(), []);
  });

  it("un sous-agent vu agir sans son lancement le dit : personne ne sait qui l'a lancé", () => {
    const tree = new WorkTree({ projects: "/nowhere" });
    assert.deepEqual(tree.judged({ id: "t9", agent: "a9", tool: "Read" }), { call: 1, agent: 1 });
    assert.deepEqual(tree.settle(), [{ kind: "agent-started", text: "", work: { agent: 1, started: { unseen: true } } }]);
    // Lancé par un autre sous-agent que rien ne nomme : le dossier ne le donne pas à l'agent principal.
    const deep = tree.read(launch({ task_id: "a2", tool_use_id: "t2", spawn_depth: 2 }));
    assert.equal(deep[0]?.work?.started?.unseen, true);
  });

  it("une ligne sans agent_id se place par l'appel qui a lancé le sous-agent, connu avant ou après elle", () => {
    const tree = new WorkTree({ projects: "/nowhere" });
    tree.read(launch());
    assert.deepEqual(tree.said({ type: "assistant", parent_tool_use_id: "t1" }), { agent: 1 });
    assert.deepEqual(tree.said({ type: "assistant", parent_tool_use_id: "t2", subagent_type: "Plan" }), { agent: 2 });
    assert.deepEqual(tree.read(launch({ task_id: "a2", tool_use_id: "t2" }))[0]?.work?.agent, 2);
    assert.deepEqual(tree.settle(), []);
  });

  it("un résultat dont l'appel n'est pas au dossier ne le nomme pas", () => {
    const tree = new WorkTree({ projects: "/nowhere" });
    const result = (id: string, error = false): Line => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: error, content: "x" }] } });
    tree.read({ type: "assistant", message: { content: [{ type: "tool_use", id: "s1", name: "ToolSearch", input: {} }] } });
    assert.deepEqual(tree.read(result("s1")), []);
    assert.deepEqual(toEvents(result("s1", true), WORK, tree), [{ kind: "error", text: "x" }]);
    tree.judged({ id: "s1", tool: "ToolSearch" });
    assert.deepEqual(tree.read(result("s1")), [{ kind: "done", tool: "ToolSearch", text: "", work: { call: 1 } }]);
  });

  it("une lecture du web a déjà son résultat au dossier, quand le serveur le garde", () => {
    const fetched = (readsKept: boolean): string[] => {
      const tree = new WorkTree({ projects: "/nowhere", readsKept });
      tree.judged({ id: "w1", tool: "WebFetch" });
      return kinds(tree.read({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w1", content: "x" }] } }));
    };
    assert.deepEqual(fetched(true), []);
    assert.deepEqual(fetched(false), ["done"]);
  });

  it("retient un secret dans le nom, et le masque dans la consigne", () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const [event] = new WorkTree({ projects: "/nowhere" }).read(launch({ description: `Use ${secret}`, prompt: `Token ${secret} here` }));
    assert.doesNotMatch(JSON.stringify(event), new RegExp(secret));
    assert.match(event?.body ?? "", /^Token \[TaskForce withheld a secret here\] here$/);
  });

  it("l'appel qui lance un sous-agent se montre par son nom, pas par sa consigne", () => {
    assert.equal(describeToolInput("Agent", { description: "Find it", prompt: "a long brief", subagent_type: "Explore" }, WORK), "Find it");
  });
});

describe("ce que la mission a consommé, tel que Claude Code l'annonce", () => {
  const usage = (input: number): Line => ({ input_tokens: input, output_tokens: 3, cache_read_input_tokens: 10, cache_creation_input_tokens: 2 });
  const model = (input: number, costUSD: number): Line => ({ inputTokens: input, outputTokens: 3, cacheReadInputTokens: 10, cacheCreationInputTokens: 2, costUSD });
  const after = (results: Line[], resumed = false): MissionUsage | undefined => {
    const tree = new WorkTree({ projects: "/nowhere" });
    for (const result of results) tree.read({ type: "result", ...result });
    return tree.usage(1_234.6, resumed);
  };

  it("somme les résultats d'une session, sans recompter la mission d'avant", () => {
    const results = [
      { num_turns: 4, usage: usage(100), total_cost_usd: 9, modelUsage: { sonnet: model(999, 9) }, model_usage_since_last_result: { sonnet: model(100, 0.1755) } },
      { num_turns: 1, usage: usage(50), total_cost_usd: 9.5, modelUsage: { sonnet: model(999, 9) },
        model_usage_since_last_result: { sonnet: model(70, 0.01), haiku: model(5, 0.000117) } },
    ];
    assert.deepEqual(after(results, true), {
      durationMs: 1_235, turns: 5, main: { input: 150, output: 6, cacheRead: 20, cacheWrite: 4 }, apiPriceMicroUsd: 185_617,
      models: [{ model: "sonnet", input: 170, output: 6, cacheRead: 20, cacheWrite: 4, apiPriceMicroUsd: 185_500 },
        { model: "haiku", input: 5, output: 3, cacheRead: 10, cacheWrite: 2, apiPriceMicroUsd: 117 }],
    });
  });

  it("sans la part de chaque résultat, donne le total de la session, et dit qu'il recompte la mission d'avant", () => {
    const result = { num_turns: 1, usage: usage(50), total_cost_usd: 0.5, modelUsage: { sonnet: model(70, 0.5) } };
    assert.equal(after([result])?.includesEarlier, undefined);
    const resumed = after([result], true);
    assert.equal(resumed?.includesEarlier, true);
    assert.equal(resumed?.apiPriceMicroUsd, 500_000);
    assert.equal(resumed?.models?.[0]?.input, 70);
  });

  it("ce qui ne se lit pas manque ; sans aucun résultat, rien ne se dit", () => {
    assert.equal(after([]), undefined);
    assert.deepEqual(after([{ num_turns: "many", usage: { input_tokens: 1.5e300 }, modelUsage: { sonnet: { inputTokens: -1 } } }]), { durationMs: 1_235 });
    assert.deepEqual(after([{ num_turns: 1, usage: null, model_usage_since_last_result: {} }]), { durationMs: 1_235, turns: 1 });
    const unpriced = after([{ num_turns: 1, usage: usage(1), model_usage_since_last_result: { sonnet: { ...model(1, 1), costUSD: undefined } } }]);
    assert.equal(unpriced?.apiPriceMicroUsd, undefined);
    assert.equal(unpriced?.models?.[0]?.apiPriceMicroUsd, undefined);
  });
});

describe("la porte dit de quel appel et de quel sous-agent elle juge", () => {
  const allowed: Approval = { approvalId: 9, status: "ALLOWED", expiresAt: "", scope: "ONCE" };

  async function gate(options: Partial<ApprovalServerOptions>, body: (post: (route: string, sent: unknown) => Promise<Line>, asked: Ruling[]) => Promise<void>): Promise<void> {
    const asked: Ruling[] = [];
    const api: ApprovalApi = {
      requestApproval: async (_run, _tool, _summary, _by, ruling) => { asked.push(ruling ?? {}); return allowed; },
      approvalStatus: async () => allowed,
    };
    const tree = new WorkTree({ projects: "/nowhere" });
    const server = new ApprovalServer(api, 42, WORK, { rules: RULES, waitMs: 1_000, pollMs: 5, place: (caller) => tree.judged(caller), ...options });
    const url = await server.start();
    try {
      await body(async (route, sent) => (await fetch(new URL(route, url), {
        method: "POST", headers: { authorization: `Bearer ${server.token}` }, body: JSON.stringify(sent),
      })).json() as Promise<Line>, asked);
    } finally {
      await server.stop();
    }
  }

  const vitest = { tool_name: "Bash", tool_input: { command: "npx vitest run" }, tool_use_id: "t1", agent_id: "a1" };

  it("au jugement, à la demande, et à la sortie d'une commande", async () => {
    const seen: Array<[string, WorkPlace | undefined]> = [];
    await gate({
      keepsOutputs: true, onDecision: (_t, d, _i, _f, _c, work) => seen.push([d.effect, work]),
    }, async (post, asked) => {
      await post("/pre-tool-use", vitest);
      await post("/pre-tool-use", { ...vitest, tool_use_id: "t2", agent_id: undefined });
      assert.deepEqual(seen, [["ask", { call: 1, agent: 1 }], ["ask", { call: 2 }]]);
      assert.deepEqual(asked.map((ruling) => ruling.work), [{ call: 1, agent: 1 }, { call: 2 }]);
    });
  });

  it("une demande rendue aux permissions de Claude Code retrouve son appel", async () => {
    await gate({ allowedInAdvance: ["Bash(npm install)"] }, async (post, asked) => {
      assert.deepEqual(await post("/pre-tool-use", vitest), {});
      await post("/permission", { ...vitest, tool_use_id: undefined });
      await post("/permission", { ...vitest, tool_use_id: undefined, agent_id: undefined });
      assert.deepEqual(asked.map((ruling) => ruling.work), [{ call: 1, agent: 1 }, undefined]);
    });
  });

  it("le temps d'un outil se lit sans rien juger, même quand le reste est trop long pour être lu", async () => {
    const times: Array<[string, number]> = [];
    const unjudged: string[] = [];
    await gate({ onToolTime: (id, ms) => times.push([id, ms]), onUnjudged: (tool) => unjudged.push(tool), onDecision: () => unjudged.push("decision") }, async (post) => {
      assert.deepEqual(await post(TOOL_TIME, { tool_use_id: "t1", duration_ms: 12.4, tool_name: "Read" }), {});
      assert.deepEqual(await post(TOOL_TIME, { tool_use_id: "t2", duration_ms: "soon" }), {});
      assert.deepEqual(await post(TOOL_TIME, { tool_use_id: "t3", duration_ms: 5, tool_response: "x".repeat(1_500_000) }), {});
    });
    assert.deepEqual(times, [["t1", 12]]);
    assert.deepEqual(unjudged, []);
  });
});

describe("le runner et l'arbre du travail, par un vrai processus", () => {
  const claim: Claim = {
    runId: 7, issueId: 55, issueKey: "WEB-12", title: "Fix the footer", description: null, projectId: 12, projectName: "Website",
    workspaceSlug: "acme", repoFullName: "acme/website", model: null, sessionExpiresAt: "",
  };

  function config(home: string): RunnerConfig {
    const script = fileURLToPath(new URL("./fixtures/replay-agent.mjs", import.meta.url));
    const windows = process.platform === "win32";
    const command = join(home, windows ? "agent.cmd" : "agent.sh");
    writeFileSync(command, windows ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(command, 0o755);
    const base = parseRunnerConfigFile({});
    return { ...base, apiUrl: "http://localhost:1/api", clientId: "tf-runner-test", clientSecret: "s", home, gateHome: join(home, "gate"),
      agent: { ...base.agent, command, auth: "api-key" } };
  }

  async function mission(keepsWorkTree: boolean): Promise<{ sent: RunnerEvent[]; usage?: MissionUsage; ok: boolean; text: string }> {
    return withFolder(async (home) => {
      const sent: RunnerEvent[] = [];
      const api: ApprovalApi & EventSink = {
        requestApproval: async () => { throw new Error("no approval expected"); },
        approvalStatus: async () => { throw new Error("no approval expected"); },
        events: async (_run, events) => { sent.push(...events); },
      };
      const before = { ...process.env };
      Object.assign(process.env, { ANTHROPIC_API_KEY: "test-key-not-used", CLAUDE_CONFIG_DIR: join(home, "claude"),
        REPLAY_FILE: fileURLToPath(new URL("./fixtures/sub-agents-2.1.312.json", import.meta.url)) });
      try {
        const outcome = await runAgent(config(home), { ...claim, ...(keepsWorkTree ? { keepsWorkTree } : {}) }, home, "token",
          { mode: "repo", branch: "tf/web-12-r7", rules: RULES }, api);
        return { sent, ok: outcome.ok, text: outcome.text, ...(outcome.usage ? { usage: outcome.usage } : {}) };
      } finally {
        for (const key of ["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "REPLAY_FILE"]) {
          if (before[key] === undefined) delete process.env[key];
          else process.env[key] = before[key];
        }
      }
    });
  }

  it("envoie l'arbre et la consommation à un serveur qui dit les garder", async () => {
    const { sent, usage, ok, text } = await mission(true);
    assert.equal(ok, true, text);
    holdsTogether(sent);
    assert.deepEqual(works(sent, "agent-started").map((work) => [work.agent, work.started?.parent]), [[1, undefined], [2, undefined], [3, 1]]);
    // La dernière réponse s'écrit après l'annonce de la fin : les jetons de sortie sont là quand même.
    assert.deepEqual([1, 2, 3].map((agent) => ended(sent, agent).tokens?.output), [1800, 180, 24]);
    assert.ok(works(sent, "done").every((work) => work.durationMs !== undefined));
    assert.ok(of(sent, "decision").every((e) => e.work?.call !== undefined));
    assert.equal(of(sent, "agent").at(-1)?.agent?.treeRule, TREE_RULE);
    assert.equal(usage?.apiPriceMicroUsd, 211_185);
    assert.deepEqual(usage?.models?.map((m) => m.model), ["claude-sonnet-4-5", "claude-haiku-5-5"]);
  });

  it("n'en dit rien à un serveur plus ancien, qui refuserait le lot", async () => {
    const { sent, usage, ok, text } = await mission(false);
    assert.equal(ok, true, text);
    assert.equal(usage, undefined);
    assert.ok(sent.length > 0);
    assert.ok(sent.every((e) => e.work === undefined && !["done", "agent-started", "agent-ended"].includes(e.kind)));
    assert.equal(of(sent, "agent").at(-1)?.agent?.treeRule, undefined);
  });

  it("ne demande à Claude Code que ce dont l'arbre a besoin", () => {
    const settings = (tree: boolean): Record<string, Array<{ matcher: string; hooks: Array<{ url: string; onFailure: string }> }>> =>
      (agentSettings(parseRunnerConfigFile({}) as RunnerConfig, "http://127.0.0.1:5000/permission", "http://127.0.0.1:5000/pre-tool-use",
        "http://127.0.0.1:5000/config-change", tree) as { hooks: never }).hooks;
    for (const event of ["PostToolUse", "PostToolUseFailure"]) {
      assert.equal(settings(false)[event]?.length, 1);
      assert.deepEqual(settings(true)[event]?.[1]?.hooks.map((hook) => [hook.url, hook.onFailure]), [[`http://127.0.0.1:5000${TOOL_TIME}`, "continue"]]);
    }
    const env = (tree: boolean): string | undefined => agentEnv({ ...parseRunnerConfigFile({}) } as RunnerConfig, {}, "t", undefined, "l", tree).CLAUDE_CODE_FORWARD_SUBAGENT_TEXT;
    assert.equal(env(true), "1");
    assert.equal(env(false), undefined);
  });
});
