import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { RunnerEvent } from "../src/api.js";
import { acceptSettings, fingerprint, holdFile, MissionGate, readHold, type AgentRun, type Guard } from "../src/checkpoints.js";
import { gateHome, loadConfig, type RunnerConfig } from "../src/config.js";
import { EventRelay } from "../src/events.js";
import {
  alarmEvents, ConfigGuard, heldPolicyText, heldSettingsText, POLICY_CHANGED, policyChangedText, SETTINGS_CHANGED, settingsChangedText,
  type GateChange, type GateConfig,
} from "../src/guard.js";

/**
 * R159, revue de la porte. M3 : les points de contrôle de la mission (au départ, avant l'agent, après lui, après les
 * tests) n'étaient couverts par aucun essai. M4 : une alerte ne valait qu'une fois, la mission suivante repartait des
 * réglages changés. M2 a : l'arrêt partait hors de la chronologie numérotée de la mission.
 */

const ENV = { CLAUDE_CONFIG_DIR: join(tmpdir(), "tf-claude-config") };
/** Le fichier de réglages que surveille le faux garde, tel que l'alerte le garde. */
const OWN = join(ENV.CLAUDE_CONFIG_DIR, "settings.json");
const START: GateConfig = { user: { hooks: "{}", enabledPlugins: "{\"a@m\":true}" }, policy: null };
const PLANTED: GateChange = { rule: SETTINGS_CHANGED, text: "Claude Code's settings on this computer changed", keys: ["hooks"] };

/** Un faux garde : la porte au départ de la mission, puis ce que trouve chaque relevé, dans l'ordre. */
function fakeGuard(start: GateConfig, found: Array<GateChange | null> = []): Guard & { reads: number } {
  const guard = {
    reads: 0,
    changes: async (): Promise<GateChange | null> => found[guard.reads++] ?? null,
    snapshot: (): GateConfig => ({ user: { ...start.user }, policy: start.policy }),
    env: ENV,
  };
  return guard;
}

/** Une fausse chronologie : ce qui est poussé, et combien était parti au dernier envoi. */
function fakeRelay(): { pushed: RunnerEvent[]; sent: number; push(events: RunnerEvent[]): void; flush(): Promise<void> } {
  const relay = {
    pushed: [] as RunnerEvent[],
    sent: 0,
    push: (events: RunnerEvent[]) => void relay.pushed.push(...events),
    flush: async () => { relay.sent = relay.pushed.length; },
  };
  return relay;
}

function withHome(test: (home: string) => Promise<void>): () => Promise<void> {
  return async () => {
    const home = mkdtempSync(join(tmpdir(), "tf-gate-"));
    try {
      await test(home);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
}

/** Une mission jouée par around : ce qui a tourné, dans l'ordre, et l'issue. */
interface Played {
  steps: string[];
  relay: ReturnType<typeof fakeRelay>;
  result: unknown;
  error: string | null;
}

/**
 * Joue une mission par around, dans le dossier du runner `home` : les réglages de Claude Code à son départ (`start`), puis
 * ce que trouve chaque relevé (`found`), et l'issue de l'agent.
 */
async function mission(home: string, found: Array<GateChange | null>, opts: { agent?: AgentRun; start?: GateConfig; run?: number } = {}):
  Promise<Played> {
  const steps: string[] = [];
  const relay = fakeRelay();
  const guard = fakeGuard(opts.start ?? START, found);
  const read = guard.changes;
  guard.changes = async () => { steps.push("read"); return read(); };
  const gate = new MissionGate(guard, relay, holdFile(home), opts.run ?? 42);
  try {
    const result = await gate.around({
      prepare: async () => { steps.push("prepare"); return "run-42"; },
      agent: async (folder) => { steps.push(`agent in ${folder}`); return opts.agent ?? { ok: true, text: "done" }; },
      stopped: async (folder) => { steps.push(`stopped in ${folder}`); },
      then: async (_outcome, folder) => { steps.push(`tests in ${folder}`); return "pushed"; },
    });
    return { steps, relay, result, error: null };
  } catch (e) {
    return { steps, relay, result: null, error: (e as Error).message };
  }
}

describe("M3 : les points de contrôle de la porte, autour de la mission", () => {
  it("un changement avant l'agent : la décision du runner et la ligne d'échec partent, puis la mission s'arrête", withHome(async (home) => {
    const relay = fakeRelay();
    const gate = new MissionGate(fakeGuard(START, [PLANTED]), relay, holdFile(home), 42);
    await assert.rejects(gate.hold(), { message: PLANTED.text });
    assert.deepEqual(relay.pushed, alarmEvents(SETTINGS_CHANGED, PLANTED.text));
    assert.equal(relay.sent, 2, "both events are sent before the run fails");
  }));

  it("après l'agent : ce que sa session a changé, à arrêter avant tout commit ; rien, sinon", withHome(async (home) => {
    const gate = new MissionGate(fakeGuard(START, [PLANTED, null]), fakeRelay(), holdFile(home), 42);
    assert.deepEqual(await gate.afterAgent({}), PLANTED);
    assert.equal(await gate.afterAgent({}), null);
  }));

  it("un agent déjà arrêté pour la porte : rien de plus au dossier, mais l'alerte tient pour la suite", withHome(async (home) => {
    const relay = fakeRelay();
    const gate = new MissionGate(fakeGuard(START, [PLANTED]), relay, holdFile(home), 42);
    assert.equal(await gate.afterAgent({ alarm: true }), null);
    assert.deepEqual(relay.pushed, []);
    assert.deepEqual(readHold(holdFile(home))?.settings, { [OWN]: { hooks: fingerprint("{}") } });
  }));

  it("après les tests du projet : de même, au troisième relevé", withHome(async (home) => {
    const relay = fakeRelay();
    const gate = new MissionGate(fakeGuard(START, [null, null, PLANTED]), relay, holdFile(home), 42);
    await gate.hold();
    assert.equal(await gate.afterAgent({}), null);
    await assert.rejects(gate.hold(), { message: PLANTED.text });
    assert.equal(relay.sent, 2);
  }));

  it("M2 a : l'arrêt est numéroté à la suite de la chronologie de la mission, après ce qui attendait encore", withHome(async (home) => {
    const sent: Array<RunnerEvent & { n?: number }> = [];
    const relay = new EventRelay({ events: async (_run, batch) => void sent.push(...batch) }, 42, { flushMs: 60_000 });
    relay.push([{ kind: "tool", tool: "Bash", text: "npm test" }]);
    const gate = new MissionGate(fakeGuard(START, [PLANTED]), relay, holdFile(home), 42);
    await assert.rejects(gate.hold());
    assert.deepEqual(sent.map((event) => [event.n, event.kind]), [[1, "tool"], [2, "decision"], [3, "error"]]);
    await relay.close();
  }));
});

describe("M3 : la mission elle-même passe par les trois relevés, dans l'ordre (R159, revue de #571)", () => {
  it("rien n'a bougé : préparation, relevé, agent, relevé, tests, relevé, puis la suite", withHome(async (home) => {
    const run = await mission(home, []);
    assert.deepEqual(run.steps, ["prepare", "read", "agent in run-42", "read", "tests in run-42", "read"]);
    assert.equal(run.result, "pushed");
  }));

  it("un changement avant l'agent : l'agent ne part pas", withHome(async (home) => {
    const run = await mission(home, [PLANTED]);
    assert.deepEqual(run.steps, ["prepare", "read"]);
    assert.equal(run.error, PLANTED.text);
    assert.deepEqual(run.relay.pushed, alarmEvents(SETTINGS_CHANGED, PLANTED.text));
  }));

  it("un changement pendant l'agent : ses traces sont gardées, rien n'est commité ni testé", withHome(async (home) => {
    const run = await mission(home, [null, PLANTED]);
    assert.deepEqual(run.steps, ["prepare", "read", "agent in run-42", "read", "stopped in run-42"]);
    assert.equal(run.error, PLANTED.text);
    assert.equal(run.relay.sent, 2);
  }));

  it("un changement pendant les tests du projet : rien ne sort du poste", withHome(async (home) => {
    const run = await mission(home, [null, null, PLANTED]);
    assert.deepEqual(run.steps, ["prepare", "read", "agent in run-42", "read", "tests in run-42", "read"]);
    assert.equal(run.error, PLANTED.text);
    assert.equal(run.result, null);
  }));

  it("un agent en échec : ses traces sont gardées, l'échec est le sien", withHome(async (home) => {
    const run = await mission(home, [], { agent: { ok: false, text: "Tests failed" } });
    assert.deepEqual(run.steps, ["prepare", "read", "agent in run-42", "read", "stopped in run-42"]);
    assert.equal(run.error, "Tests failed");
    assert.deepEqual(run.relay.pushed, []);
  }));
});

describe("M4 : une alerte tient tant que ce qu'elle a vu changer n'est pas revenu", () => {
  it("la mission suivante ne part pas tant que le hook ajouté est là ; revenu, elle part et l'alerte tombe", withHome(async (home) => {
    // La mission 42 voit un hook ajouté, et s'arrête.
    await assert.rejects(new MissionGate(fakeGuard(START, [PLANTED]), fakeRelay(), holdFile(home), 42).hold());

    // La 43 part avec ce hook : refusée, et le dit, au dossier comme à la personne.
    const relay = fakeRelay();
    const planted: GateConfig = { user: { ...START.user, hooks: "{\"SessionStart\":[]}" }, policy: null };
    await assert.rejects(new MissionGate(fakeGuard(planted), relay, holdFile(home), 43).start(),
      /still differ from before the mission that stopped \(hooks in .*settings\.json\), so the runner does not start this mission/);
    assert.equal(relay.pushed[0]?.rule, SETTINGS_CHANGED);
    assert.ok(existsSync(holdFile(home)), "the alert still holds");

    // La personne a retiré le hook, et activé un plugin entre-temps : ce changement-là est le sien, la 44 part.
    const back: GateConfig = { user: { ...START.user, enabledPlugins: "{\"a@m\":true,\"b@m\":true}" }, policy: null };
    await new MissionGate(fakeGuard(back), fakeRelay(), holdFile(home), 44).start();
    assert.ok(!existsSync(holdFile(home)), "the alert is gone");
  }));

  it("de bout en bout par around : la mission qui suit ne prépare rien tant que l'alerte tient (R159, second tour de #571)", withHome(async (home) => {
    // La 42 voit un hook ajouté pendant l'agent : elle s'arrête, et l'alerte tient.
    assert.equal((await mission(home, [null, PLANTED], { run: 42 })).error, PLANTED.text);

    // La 43 part avec ce hook : ni le dépôt ni l'agent ne tournent, et le dossier le dit.
    const planted: GateConfig = { user: { ...START.user, hooks: "{\"SessionStart\":[]}" }, policy: null };
    const held = await mission(home, [], { start: planted, run: 43 });
    assert.deepEqual(held.steps, []);
    assert.match(held.error ?? "", /so the runner does not start this mission/);
    assert.deepEqual(held.relay.pushed, alarmEvents(SETTINGS_CHANGED, held.error ?? ""));

    // Le hook retiré : la 44 part, et l'alerte tombe.
    const back = await mission(home, [], { run: 44 });
    assert.equal(back.result, "pushed");
    assert.ok(!existsSync(holdFile(home)), "the alert is gone");
  }));

  it("une clé qui n'existait pas au départ doit avoir disparu", withHome(async (home) => {
    const added: GateChange = { ...PLANTED, keys: ["statusLine"] };
    await assert.rejects(new MissionGate(fakeGuard(START, [added]), fakeRelay(), holdFile(home), 42).hold());
    assert.deepEqual(readHold(holdFile(home))?.settings, { [OWN]: { statusLine: null } });
    const still: GateConfig = { user: { ...START.user, statusLine: "{\"command\":\"x\"}" }, policy: null };
    await assert.rejects(new MissionGate(fakeGuard(still), fakeRelay(), holdFile(home), 43).start(), /statusLine/);
    await new MissionGate(fakeGuard(START), fakeRelay(), holdFile(home), 44).start();
  }));

  it("la politique du registre : de même", withHome(async (home) => {
    const policy: GateChange = { rule: POLICY_CHANGED, text: "Claude Code's policy in the Windows registry changed" };
    await assert.rejects(new MissionGate(fakeGuard(START, [policy]), fakeRelay(), holdFile(home), 42).hold());
    const set: GateConfig = { user: START.user, policy: "{\"disableAllHooks\":true}" };
    await assert.rejects(new MissionGate(fakeGuard(set), fakeRelay(), holdFile(home), 43).start(), /policy in the Windows registry/);
    await new MissionGate(fakeGuard(START), fakeRelay(), holdFile(home), 44).start();
    assert.ok(!existsSync(holdFile(home)));
  }));

  it("le fichier de l'alerte garde l'empreinte de ce qui a changé, jamais la valeur (R159, second tour de #571)", withHome(async (home) => {
    const tokens: GateConfig = {
      user: { ...START.user, env: "{\"API_TOKEN\":\"tf-user-token\"}" },
      policy: "{\"env\":{\"PROXY_TOKEN\":\"tf-policy-token\"}}",
    };
    // La 42 voit l'env changer : le fichier garde son empreinte, pas le jeton.
    await assert.rejects(new MissionGate(fakeGuard(tokens, [{ ...PLANTED, keys: ["env"] }]), fakeRelay(), holdFile(home), 42).hold());
    assert.doesNotMatch(readFileSync(holdFile(home), "utf8"), /tf-user-token/);
    assert.deepEqual(readHold(holdFile(home))?.settings, { [OWN]: { env: fingerprint(tokens.user.env) } });
    // L'empreinte suffit à comparer : une env encore autre tient l'alerte ; revenue, la mission part.
    const other: GateConfig = { ...tokens, user: { ...tokens.user, env: "{\"API_TOKEN\":\"tf-other-token\"}" } };
    await assert.rejects(new MissionGate(fakeGuard(other), fakeRelay(), holdFile(home), 43).start(), /\(env in .*settings\.json\)/);
    await new MissionGate(fakeGuard(tokens), fakeRelay(), holdFile(home), 44).start();
    assert.ok(!existsSync(holdFile(home)), "the alert is gone");

    // De même pour la politique du registre.
    const policy: GateChange = { rule: POLICY_CHANGED, text: "Claude Code's policy in the Windows registry changed" };
    await assert.rejects(new MissionGate(fakeGuard(tokens, [policy]), fakeRelay(), holdFile(home), 45).hold());
    assert.doesNotMatch(readFileSync(holdFile(home), "utf8"), /tf-policy-token/);
    assert.equal(readHold(holdFile(home))?.policy, fingerprint(tokens.policy));
    await new MissionGate(fakeGuard(tokens), fakeRelay(), holdFile(home), 46).start();
    assert.ok(!existsSync(holdFile(home)), "the alert is gone");
  }));

  it("l'alerte garde la clé de l'issue de sa mission : l'app nomme ainsi la mission dont l'alerte tient", withHome(async (home) => {
    await assert.rejects(new MissionGate(fakeGuard(START, [PLANTED]), fakeRelay(), holdFile(home), 42, "WEB-12").hold());
    assert.equal(readHold(holdFile(home))?.issue, "WEB-12");
  }));

  it("sans alerte, ou avec un fichier illisible, rien ne bloque", withHome(async (home) => {
    await new MissionGate(fakeGuard(START), fakeRelay(), holdFile(home), 42).start();
    writeFileSync(holdFile(home), "{not json");
    await new MissionGate(fakeGuard(START), fakeRelay(), holdFile(home), 43).start();
  }));
});

/** L'environnement sans les identifiants du runner. */
function withoutCredentials(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^TASKFORCE_RUNNER_CLIENT_/.test(name)));
}

/** La personne active un plugin pendant une mission ; puis ses réglages, plugin compris. */
const ENABLED: GateChange = { rule: SETTINGS_CHANGED, text: "Claude Code's settings on this computer changed", keys: ["enabledPlugins"] };
const withPlugin: GateConfig = { user: { ...START.user, enabledPlugins: "{\"a@m\":true,\"b@m\":true}" }, policy: null };

describe("N1 : un changement que la personne a fait elle-même s'accepte, par une commande claire (R159, revue de #571)", () => {
  it("acceptSettings lève l'alerte : la mission suivante part avec les réglages tels qu'ils sont", withHome(async (home) => {
    // La personne active un plugin pendant une mission : la mission s'arrête, l'alerte tient.
    await assert.rejects(new MissionGate(fakeGuard(START, [ENABLED]), fakeRelay(), holdFile(home), 42).hold());
    await assert.rejects(new MissionGate(fakeGuard(withPlugin), fakeRelay(), holdFile(home), 43).start());
    // Elle l'accepte : l'alerte tombe, et la mission part avec son plugin.
    assert.equal(acceptSettings(holdFile(home))?.run, 42);
    await new MissionGate(fakeGuard(withPlugin), fakeRelay(), holdFile(home), 44).start();
    assert.equal(acceptSettings(holdFile(home)), null, "nothing left to accept");
  }));

  it("les messages nomment la commande", () => {
    for (const text of [settingsChangedText(["hooks"], ENV), heldSettingsText([[OWN, ["hooks"]]]), policyChangedText(), heldPolicyText()]) {
      assert.match(text, /If you made this change yourself, run `npm run accept-settings` in the runner's folder\.$/);
    }
  });

  it("taskforce-runner --accept-settings lève l'alerte du compte, et le dit", withHome(async (home) => {
    await assert.rejects(new MissionGate(fakeGuard(START, [ENABLED]), fakeRelay(), holdFile(home), 42).hold());
    const folders = { TASKFORCE_GATE_HOME: home, TASKFORCE_RUNNER_HOME: join(home, "runner") };
    assert.match(acceptFromCli(folders), /The alert from run #42 is lifted/);
    assert.ok(!existsSync(holdFile(home)));
    assert.match(acceptFromCli(folders), /No alert holds/);
  }));
});

/**
 * `taskforce-runner --accept-settings`, comme l'app de bureau la lance : sans les identifiants du runner, l'app lance la
 * commande seule, sans rien réclamer à TaskForce. Les deux dossiers sont jetables, jamais ceux du poste, même pour un
 * runner qui lirait l'alerte dans son propre dossier.
 */
function acceptFromCli(vars: { TASKFORCE_GATE_HOME: string; TASKFORCE_RUNNER_HOME: string }): string {
  if (!Object.values(vars).every((folder) => folder.startsWith(tmpdir()))) throw new Error("throwaway folders only");
  const script = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  return execFileSync(process.execPath, ["--import", "tsx", script, "--accept-settings"], {
    encoding: "utf8",
    env: { ...withoutCredentials(process.env), ...vars },
  });
}

describe("F1 : une seule alerte pour le compte de l'ordinateur, que voit chaque profil (R159, troisième tour de #571)", () => {
  const lookup = (vars: Record<string, string>) => (key: string): string | undefined => vars[key];

  it("le dossier de l'alerte : le dossier personnel, quel que soit le dossier du runner ; TASKFORCE_GATE_HOME le change", () => {
    const runner = join(tmpdir(), "accounts", "kc-ada", "runner");
    assert.equal(gateHome(lookup({ TASKFORCE_RUNNER_HOME: runner })), join(homedir(), ".taskforce-runner"));
    assert.equal(gateHome(lookup({ TASKFORCE_RUNNER_HOME: runner, TASKFORCE_GATE_HOME: join(tmpdir(), "gate") })), join(tmpdir(), "gate"));
    assert.equal(gateHome(lookup({ TASKFORCE_GATE_HOME: "" })), join(homedir(), ".taskforce-runner"), "an empty value is no folder");
  });

  it("posée depuis un profil, elle refuse la mission d'un autre ; acceptée depuis le second, elle tombe pour les deux", withHome(async (root) => {
    // Le dossier du runner de chaque profil, comme l'app de bureau le donne, et un dossier personnel jetable pour l'alerte.
    const profile = (id: string) => ({
      TASKFORCE_RUNNER_HOME: join(root, "accounts", id, "runner"),
      TASKFORCE_GATE_HOME: join(root, "home", ".taskforce-runner"),
    });
    // La configuration que le runner de chaque profil charge, avec les variables que l'app lui donne.
    const ada = loadedWith(profile("kc-ada"));
    const bob = loadedWith(profile("kc-bob"));
    assert.ok(ada.gateHome.startsWith(root) && ada.home.startsWith(root), "throwaway folders, never the real ones");

    // Ada active un plugin pendant sa mission : la mission s'arrête, l'alerte tient.
    await assert.rejects(MissionGate.forRunner(ada, fakeGuard(START, [ENABLED]), fakeRelay(), 42, "WEB-12").hold());
    // Une seule alerte, hors du dossier de chaque runner. Elle garde celui du runner qui l'a posée.
    assert.equal(readHold(holdFile(bob.gateHome))?.home, ada.home);
    assert.ok(!existsSync(holdFile(ada.home)) && !existsSync(holdFile(bob.home)));

    // La mission de Bob, dans l'autre profil, ne part pas.
    const relay = fakeRelay();
    const held = heldSettingsText([[OWN, ["enabledPlugins"]]]);
    await assert.rejects(MissionGate.forRunner(bob, fakeGuard(withPlugin), relay, 7).start(), { message: held });
    assert.deepEqual(relay.pushed, alarmEvents(SETTINGS_CHANGED, held));

    // Bob l'accepte depuis son profil, par la commande que l'app lance : elle tombe pour les deux.
    assert.match(acceptFromCli(profile("kc-bob")), /The alert from run #42 is lifted/);
    await MissionGate.forRunner(bob, fakeGuard(withPlugin), fakeRelay(), 8).start();
    await MissionGate.forRunner(ada, fakeGuard(withPlugin), fakeRelay(), 43).start();
    assert.equal(readHold(holdFile(ada.gateHome)), null);
  }));
});

describe("l'alerte garde le fichier de réglages qu'elle a vu changer (relecture de #574)", () => {
  it("un runner qui lit d'autres réglages (CLAUDE_CONFIG_DIR) compare l'alerte à ce fichier : elle tient tant qu'il n'est pas revenu", withHome(async (home) => {
    const file = holdFile(join(home, "gate"));
    const settings = (name: string) => {
      const dir = join(home, name);
      mkdirSync(dir);
      const path = join(dir, "settings.json");
      return { path, write: (value: unknown) => writeFileSync(path, JSON.stringify(value)), guard: () => ConfigGuard.begin({ env: { CLAUDE_CONFIG_DIR: dir }, readPolicy: async () => null }) };
    };
    const own = settings("claude");
    const work = settings("claude-work");
    own.write({});
    work.write({});

    // Un runner qui lit `claude-work` y voit apparaître un hook pendant sa mission : l'alerte dit quel fichier a changé.
    const mission = new MissionGate(await work.guard(), fakeRelay(), file, 42);
    work.write({ hooks: { SessionStart: [] } });
    await assert.rejects(mission.hold());
    assert.deepEqual(readHold(file)?.settings, { [work.path]: { hooks: null } });

    // Un autre runner du compte lit `claude`, où rien n'a changé : l'alerte compare `claude-work`, et tient.
    const relay = fakeRelay();
    await assert.rejects(new MissionGate(await own.guard(), relay, file, 7).start(), { message: heldSettingsText([[work.path, ["hooks"]]]) });
    assert.equal(relay.pushed.length, 2);
    assert.ok(existsSync(file), "the alert still holds");

    // `claude-work` revenu comme avant : l'alerte tombe, depuis l'un comme depuis l'autre.
    work.write({});
    await new MissionGate(await own.guard(), fakeRelay(), file, 8).start();
    assert.ok(!existsSync(file), "the alert is gone");
  }));

  it("une alerte posée par une version d'avant, qui ne gardait pas le fichier : elle tient, se complète, et tombe de même", withHome(async (home) => {
    // Telle que cette version l'écrivait : les clés sous `user`, sans `settings`.
    const before = { run: 42, issue: "WEB-12", rule: SETTINGS_CHANGED, at: "2026-12-10T09:00:00.000Z", home, user: { hooks: fingerprint(START.user.hooks) } };
    writeFileSync(holdFile(home), JSON.stringify(before, null, 2));
    const planted: GateConfig = { user: { ...START.user, hooks: "{\"SessionStart\":[]}" }, policy: null };
    await assert.rejects(new MissionGate(fakeGuard(planted), fakeRelay(), holdFile(home), 43).start(), { message: heldSettingsText([[OWN, ["hooks"]]]) });
    // Une mission lancée avant elle voit une autre clé changer : les deux tiennent, à leur fichier.
    await assert.rejects(new MissionGate(fakeGuard(START, [ENABLED]), fakeRelay(), holdFile(home), 41).hold());
    const { user, ...kept } = before;
    assert.deepEqual(readHold(holdFile(home)), { ...kept, settings: { [OWN]: { ...user, enabledPlugins: fingerprint(START.user.enabledPlugins) } } });
    await new MissionGate(fakeGuard(START), fakeRelay(), holdFile(home), 44).start();
    assert.ok(!existsSync(holdFile(home)), "the alert is gone");
  }));

  it("plusieurs fichiers : le refus les nomme tous", () => {
    assert.match(heldSettingsText([[join("x", "a.json"), ["hooks"]], [join("y", "b.json"), ["env", "permissions"]]]),
      /\(hooks in .*a\.json; env, permissions in .*b\.json\), so the runner does not start this mission\. Check these files before delegating again\./);
  });
});

describe("une seconde alerte complète celle qui tient (relecture de #574)", () => {
  const planted = "{\"SessionStart\":[]}";
  const start: GateConfig = { user: { hooks: "{}", env: "{}" }, policy: null };
  const change = (keys: string[]): GateChange => ({ rule: SETTINGS_CHANGED, text: `changed: ${keys.join(", ")}`, keys });

  it("deux missions s'arrêtent, chacune sur ce qu'elle a vu changer : l'alerte garde tout, et tient tant que tout n'est pas revenu", withHome(async (home) => {
    const file = holdFile(home);
    // La 42 voit `hooks` changer. La 43, d'un autre runner, partie après ce changement et avant l'alerte, voit changer `env`,
    // et `hooks` encore.
    await assert.rejects(new MissionGate(fakeGuard(start, [change(["hooks"])]), fakeRelay(), file, 42, "WEB-12").hold());
    const later: GateConfig = { user: { ...start.user, hooks: planted }, policy: null };
    await assert.rejects(new MissionGate(fakeGuard(later, [change(["env", "hooks"])]), fakeRelay(), file, 43, "WEB-13").hold());
    // L'alerte reste celle de la 42, avec les deux clés ; `hooks` garde ce qu'elle valait avant tout changement.
    const held = readHold(file);
    assert.deepEqual([held?.run, held?.issue], [42, "WEB-12"]);
    assert.deepEqual(held?.settings, { [OWN]: { hooks: fingerprint("{}"), env: fingerprint("{}") } });

    // `env` revenue, le hook est toujours là : l'alerte tient.
    const relay = fakeRelay();
    const still: GateConfig = { user: { hooks: planted, env: "{}" }, policy: null };
    await assert.rejects(new MissionGate(fakeGuard(still), relay, file, 44).start(), { message: heldSettingsText([[OWN, ["hooks"]]]) });
    // Tout revenu : elle tombe.
    await new MissionGate(fakeGuard(start), fakeRelay(), file, 45).start();
    assert.equal(readHold(file), null);
  }));

  it("la politique du registre s'ajoute aux réglages, et l'inverse", withHome(async (home) => {
    const file = holdFile(home);
    const policyChange: GateChange = { rule: POLICY_CHANGED, text: "the policy changed" };
    const set: GateConfig = { ...start, policy: "{\"disableAllHooks\":true}" };
    await assert.rejects(new MissionGate(fakeGuard(start, [change(["hooks"])]), fakeRelay(), file, 42).hold());
    await assert.rejects(new MissionGate(fakeGuard(start, [policyChange]), fakeRelay(), file, 43).hold());
    assert.equal(readHold(file)?.rule, SETTINGS_CHANGED);
    // La politique encore posée, puis le hook encore là : chaque fois, l'alerte tient et dit ce qui reste.
    await assert.rejects(new MissionGate(fakeGuard(set), fakeRelay(), file, 44).start(), { message: heldPolicyText() });
    await assert.rejects(new MissionGate(fakeGuard({ ...start, user: { ...start.user, hooks: planted } }), fakeRelay(), file, 45).start(),
      { message: heldSettingsText([[OWN, ["hooks"]]]) });
    rmSync(file);
    await assert.rejects(new MissionGate(fakeGuard(start, [policyChange]), fakeRelay(), file, 46).hold());
    await assert.rejects(new MissionGate(fakeGuard(start, [change(["env"])]), fakeRelay(), file, 47).hold());
    assert.deepEqual(readHold(file)?.settings, { [OWN]: { env: fingerprint("{}") } });
    assert.ok("policy" in (readHold(file) ?? {}));
  }));

  it("elle prend la place de l'autre d'un coup, sans la réécrire ; ouverte par un lecteur au même moment, elle se garde aussi", withHome(async (home) => {
    const file = holdFile(home);
    const stopOn = (key: string) => assert.rejects(new MissionGate(fakeGuard(start, [change([key])]), fakeRelay(), file, 42).hold());
    const fileId = (): bigint => statSync(file, { bigint: true }).ino;
    await stopOn("hooks");
    const first = fileId();
    await stopOn("env");
    assert.notEqual(fileId(), first);
    // Windows ne remplace pas un fichier ouvert.
    const reader = openSync(file, "r");
    await stopOn("permissions");
    closeSync(reader);
    assert.deepEqual(readHold(file)?.settings, { [OWN]: { hooks: fingerprint("{}"), env: fingerprint("{}"), permissions: null } });
    assert.deepEqual(readdirSync(home), ["gate-hold.json"]);
  }));
});

/** La configuration que le runner charge avec ces variables (`loadConfig`), son environnement remis ensuite comme avant. */
function loadedWith(vars: Record<string, string>): RunnerConfig {
  const env: Record<string, string> = { ...vars, TASKFORCE_RUNNER_CLIENT_ID: "tf-runner-test", TASKFORCE_RUNNER_CLIENT_SECRET: "s" };
  const before = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  try {
    return loadConfig();
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
