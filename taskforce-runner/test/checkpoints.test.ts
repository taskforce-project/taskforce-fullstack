import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { RunnerEvent } from "../src/api.js";
import { holdFile, MissionGate, readHold, type Guard } from "../src/checkpoints.js";
import { EventRelay } from "../src/events.js";
import { alarmEvents, POLICY_CHANGED, SETTINGS_CHANGED, type GateChange, type GateConfig } from "../src/guard.js";

/**
 * R159, revue de la porte. M3 : les points de contrôle de la mission (au départ, avant l'agent, après lui, après les
 * tests) n'étaient couverts par aucun essai. M4 : une alerte ne valait qu'une fois, la mission suivante repartait des
 * réglages changés. M2 a : l'arrêt partait hors de la chronologie numérotée de la mission.
 */

const ENV = { CLAUDE_CONFIG_DIR: join(tmpdir(), "tf-claude-config") };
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
    assert.deepEqual(readHold(holdFile(home))?.user, { hooks: "{}" });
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

  it("une clé qui n'existait pas au départ doit avoir disparu", withHome(async (home) => {
    const added: GateChange = { ...PLANTED, keys: ["statusLine"] };
    await assert.rejects(new MissionGate(fakeGuard(START, [added]), fakeRelay(), holdFile(home), 42).hold());
    assert.deepEqual(readHold(holdFile(home))?.user, { statusLine: null });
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

  it("sans alerte, ou avec un fichier illisible, rien ne bloque", withHome(async (home) => {
    await new MissionGate(fakeGuard(START), fakeRelay(), holdFile(home), 42).start();
    writeFileSync(holdFile(home), "{not json");
    await new MissionGate(fakeGuard(START), fakeRelay(), holdFile(home), 43).start();
  }));
});
