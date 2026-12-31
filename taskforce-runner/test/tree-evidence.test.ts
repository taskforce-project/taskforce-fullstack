import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { chain, type Json } from "../src/harness/engine/rules-engine.js";
import { treeCheck, treeLines, type TreeFaultKind } from "../src/harness/verifier/tree.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le vérificateur et l'arbre du travail (contracts/README.md, « The work tree » et « Notes and pins ») : un dossier dont
 * l'arbre se contredit échoue, sans accuser personne de l'avoir changé ; ce qui a pu se perdre se dit, sans échec.
 */

type Data = Record<string, Json>;
type Step = [type: string, actor: string, data: Data];

const RULE: Step = ["note", "runner", { kind: "agent", treeRule: 1 }];
const END: Step = ["mission.ended", "server", { status: "DONE" }];
const GAP: Step = ["note", "server", { kind: "gap", from: 4, to: 5, text: "Events 4 to 5 from the runner never arrived." }];
const launch = (agent: number, call: number, more: Data = {}): Step => ["agent.started", "agent", { agent, call, name: "Look", ...more }];
const finish = (agent: number, more: Data = {}): Step => ["agent.ended", "agent", { agent, status: "completed", ...more }];
const decided = (call: number, agent?: number, tool = "Read"): Step => ["action.decided", "rule", { kind: "decision", tool, call, ...(agent ? { agent } : {}) }];
const result = (call: number, agent?: number, tool = "Read"): Step => ["action.result", "agent", { kind: "done", ok: true, tool, call, ...(agent ? { agent } : {}) }];
const remark = (on: Data, actor = "person"): Step => ["note", actor, { kind: "remark", on }];
const pin = (on: Data): Step => ["note", "person", { kind: "pin", on }];
const withdraw = (of: number): Step => ["note", "person", { kind: "withdrawn", of }];

const eventsOf = (steps: Step[]): ReturnType<typeof chain> => chain(steps.map(([type, kind, data], i) => ({
  seq: i + 1, at: "2026-12-31T08:00:00.000Z", type, actor: { kind, id: `${kind}-1` }, data })));

const why = (steps: Step[]): TreeFaultKind[] => treeCheck(eventsOf(steps)).faults.map((f) => f.why);

/** Deux sous-agents, l'un lancé par l'autre, et une note : rien ne s'y contredit. */
const WHOLE: Step[] = [RULE, decided(1), launch(1, 1), result(1), decided(2, 1, "Agent"), launch(2, 2, { parent: 1 }), decided(3, 2), result(3, 2),
  finish(2, { actions: 1 }), finish(1, { actions: 1 }), END, remark({ event: 3 }), pin({ agent: 2 }), withdraw(12)];

describe("l'arbre du travail d'un dossier", () => {
  it("un arbre entier s'accorde, et le vérificateur le dit", () => {
    const tree = treeCheck(eventsOf(WHOLE));
    assert.deepEqual({ ...tree }, { ruled: true, agents: 2, faults: [], missing: [], open: [], unseen: [], unplaced: [], hidden: [], notes: { count: 2, withdrawn: 1 } });
    assert.deepEqual(treeLines(tree).map((l) => [l.level, l.text]), [
      ["ok", "The work tree agrees with itself: 2 sub-agents, each launched once."],
      ["info", "People added 2 notes and pins to this record, 1 withdrawn since: what it said stays in the record."],
    ]);
  });

  it("un dossier sans arbre ni note n'en dit rien", () => {
    assert.deepEqual(treeLines(treeCheck(eventsOf([["action.requested", "agent", { kind: "tool", tool: "Read" }], END]))), []);
  });

  const cases: Array<[string, TreeFaultKind, Step[]]> = [
    ["une action d'un sous-agent jamais lancé", "neverLaunched", [decided(1, 4)]],
    ["un texte d'un sous-agent jamais lancé", "neverLaunched", [["note", "agent", { kind: "text", text: "Hi", agent: 4 }]]],
    ["la fin d'un sous-agent jamais lancé", "neverLaunched", [finish(4)]],
    ["un sous-agent lancé par un autre qui ne l'est jamais", "parentNeverLaunched", [launch(1, 1, { parent: 9 })]],
    ["un sous-agent lancé deux fois", "launchedTwice", [launch(1, 1), launch(1, 2)]],
    ["un sous-agent qui finit deux fois", "endedTwice", [launch(1, 1), finish(1), finish(1)]],
    ["une fin avant son début", "endedBeforeLaunch", [finish(1), launch(1, 1)]],
    ["un appel de deux agents", "callOfTwoAgents", [launch(1, 1), decided(2, 1), result(2)]],
    ["un appel de deux outils", "callOfTwoTools", [decided(1), result(1, undefined, "Bash")]],
    ["un résultat dont l'appel n'est ni demandé ni jugé", "resultWithoutCall", [result(7)]],
    ["un résultat avant le jugement de son appel", "resultWithoutCall", [result(7), decided(7)]],
    ["un appel qui lance deux sous-agents", "callLaunchedTwo", [decided(1), launch(1, 1), launch(2, 1)]],
    ["un numéro qui n'en est pas un", "notANumber", [["action.decided", "rule", { kind: "decision", call: "1" }]]],
    ["un lancement sans numéro", "notANumber", [["agent.started", "agent", { name: "Look" }]]],
    ["une note que l'agent aurait écrite", "noteByNoPerson", [remark({ event: 1 }, "agent")]],
    ["une note sur un événement absent", "noteOnNothing", [remark({ event: 900 })]],
    ["une note sur un événement d'après elle", "noteOnNothing", [remark({ event: 2 }), decided(1)]],
    ["une épingle sur un sous-agent absent", "noteOnNothing", [pin({ agent: 3 })]],
    ["une note qui vise deux choses", "noteOnNothing", [launch(1, 1), pin({ agent: 1, event: 1 })]],
    ["le retrait d'autre chose qu'une note", "withdrewNothing", [decided(1), withdraw(1)]],
    ["un second retrait", "withdrawnTwice", [decided(1), pin({ event: 1 }), withdraw(2), withdraw(2)]],
  ];
  for (const [label, fault, steps] of cases) {
    it(`se contredit : ${label}`, () => {
      assert.deepEqual(why([...steps, END]), [fault]);
      const [line] = treeLines(treeCheck(eventsOf([...steps, END])));
      assert.equal(line?.level, "fail");
      assert.match(line?.text ?? "", /^Event \d+: .+\. The record contradicts itself\.$/);
      assert.doesNotMatch(line?.text ?? "", /undefined|changed/);
    });
  }

  it("le premier geste d'un sous-agent peut arriver avant son lancement", () => {
    assert.deepEqual(why([decided(2, 1), launch(1, 1), END]), []);
  });

  it("ce qui a pu se perdre se dit, sans échec : un trou, le plafond du dossier, une mission sans fin", () => {
    const lost: Step[] = [decided(1, 4), result(9), launch(1, 2, { parent: 7 })];
    for (const steps of [[...lost, GAP, END], [...lost, ["limit.reached", "server", {}] as Step, END], lost]) {
      const tree = treeCheck(eventsOf(steps));
      assert.deepEqual(tree.faults, []);
      assert.deepEqual(tree.missing.map((f) => f.why), ["neverLaunched", "resultWithoutCall", "parentNeverLaunched"]);
      const lines = treeLines(tree);
      assert.equal(lines.filter((l) => l.level === "warn").length, 3);
      assert.equal(lines.some((l) => l.level === "fail" || l.level === "ok"), false);
    }
    // Un trou n'excuse pas ce que rien de perdu n'explique.
    assert.deepEqual(why([launch(1, 1), launch(1, 2), GAP, END]), ["launchedTwice"]);
    assert.deepEqual(why([GAP, pin({ event: 900 }), END]), ["noteOnNothing"]);
  });

  it("une place que TaskForce n'a pas pu lire se dit : ni l'agent principal, ni une contradiction", () => {
    const tree = treeCheck(eventsOf([RULE, ["action.decided", "rule", { kind: "decision", tool: "Read", unplaced: true }],
      ["agent.started", "agent", { unplaced: true }], END]));
    assert.deepEqual([tree.faults, tree.missing, tree.unplaced], [[], [], [2, 3]]);
    assert.deepEqual(treeLines(tree).map((l) => [l.level, l.text]), [
      ["warn", "Events 2, 3: TaskForce could not read which agent this comes from. That is unknown: it does not mean the main agent."]]);
  });

  it("dit ce que le dossier ne montre pas, jamais que le sous-agent n'a rien fait", () => {
    const tree = treeCheck(eventsOf([decided(1), launch(1, 1), launch(2, 2, { unseen: true }), decided(3, 1), result(3, 1), finish(1, { actions: 5 }), END]));
    assert.deepEqual(tree.faults, []);
    assert.deepEqual(treeLines(tree).slice(1).map((l) => [l.level, l.text]), [
      ["info", "TaskForce did not see who launched sub-agent 2."],
      ["info", "This record does not say how sub-agent 2 ended."],
      ["info", "This record does not show everything sub-agent 1 did: Claude Code counts 5 actions, the record has 1."],
    ]);
    // Une mission encore en cours n'a pas dit la fin de ses sous-agents : rien à en dire.
    assert.deepEqual(treeCheck(eventsOf([launch(1, 1)])).open, []);
  });
});

describe("l'exemple de l'arbre du travail, par le vérificateur entier", () => {
  const text = readFileSync(new URL("../../contracts/evidence/example-mission-tree.json", import.meta.url), "utf8");

  it("tient, avec ses quatre sous-agents, dont un en échec, et ses notes", async () => {
    const verdict = await verifyEvidence(text);
    assert.equal(verdict.state, "holds", verdict.message);
    assert.match(verdict.message, /\[ok\] The work tree agrees with itself: 4 sub-agents, each launched once\./);
    assert.match(verdict.message, /\[--\] People added 3 notes and pins to this record, 1 withdrawn since/);
  });

  it("un lancement ôté, la chaîne refaite : le dossier se contredit, et échoue", async () => {
    const file = JSON.parse(text) as { events: Array<{ seq: number; at: string; type: string; actor: { kind: string; id: string }; data: Data }>; root: string; seal?: unknown };
    const events = chain(file.events.map(({ seq, at, type, actor, data }) => ({ seq, at, type, actor,
      data: type === "agent.started" && data.agent === 2 ? { ...data, agent: 9 } : data })));
    const { seal: _seal, ...bare } = file;
    const verdict = await verifyEvidence(JSON.stringify({ ...bare, events, root: events.at(-1)?.hash }));
    assert.equal(verdict.state, "fails");
    assert.match(verdict.message, /\[KO\] Event \d+: it names sub-agent 2, which this record never launches\. The record contradicts itself\./);
  });
});
