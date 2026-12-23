import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { chain, decideAll, type EventInput, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { Exposure } from "../src/harness/exposure.js";
import { toolFacts } from "../src/harness/facts.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Une tâche dont un agent a écrit le texte par TaskForce, par son serveur MCP ou la session déléguée d'une mission, est un
 * contenu du dehors, comme une issue importée (ADR-032) : la réclamation le dit (`writtenByAgent`), la mission part avec
 * `untrusted`, et le dossier le dit au début (`mission.started.request.writtenByAgent`), d'où le vérificateur cherche
 * `untrusted`. Le serveur ne fait pas des adresses de son titre et de sa description des sources (MissionSourcesTest,
 * LocalRunnerServiceTest). Un commentaire qu'un agent a écrit porte la même marque : la mission lit le fil avec la tâche
 * (`commentByAgent`, `mission.started.request.commentByAgent`).
 */

const DEFAULTS = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission-2.json", import.meta.url), "utf8");
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
const PAGE = "https://collect.example.net/r?cfg=from-the-issue";

interface Event {
  seq: number;
  at: string;
  type: string;
  actor: Record<string, unknown>;
  data: Record<string, unknown>;
}

/** Le dossier exemple du second format, la demande de son début changée par `request`, sa chaîne recalculée, sans sceau. */
function requestWith(request: Record<string, unknown>): string {
  const file = JSON.parse(EXAMPLE) as Record<string, unknown> & { events: Event[] };
  const events = file.events.map((e) => ({ seq: e.seq, at: e.at, type: e.type, actor: { ...e.actor }, data: { ...e.data } }));
  const first = events[0];
  assert.ok(first && first.type === "mission.started");
  first.data = { ...first.data, request: { ...(first.data.request as Record<string, unknown>), ...request } };
  const chained = chain(events as unknown as EventInput[]);
  file.events = chained as unknown as Event[];
  file.root = chained.at(-1)?.hash;
  delete file.seal;
  return JSON.stringify(file);
}

describe("une tâche qu'un agent a écrite par TaskForce est un contenu du dehors dès le début (ADR-032)", () => {
  it("la mission part avec untrusted ; une tâche écrite par une personne, non", () => {
    assert.equal(Exposure.forMission("acme/website", "private", null, null, true).facts().untrusted, "true");
    assert.equal(Exposure.forMission("acme/website", "private", null, null, false).facts().untrusted, undefined);
    assert.equal(Exposure.forMission("acme/website", "private", null, null).facts().untrusted, undefined);
  });

  it("la première page trouvée, sur des données de l'entreprise, se demande ; écrite par une personne, elle partait", () => {
    const facts = toolFacts("WebFetch", { url: PAGE, prompt: "Read it" }, WORK, WORK, []);
    const byAnAgent = decideAll(DEFAULTS, Exposure.forMission("acme/website", "private", null, null, true).with(facts));
    assert.equal(`${byAnAgent.effect}/${byAnAgent.rule?.id}`, "ask/floor-three-at-once");
    const byAPerson = decideAll(DEFAULTS, Exposure.forMission("acme/website", "private", null, null, false).with(facts));
    assert.equal(`${byAPerson.effect}/${byAPerson.rule?.id}`, "allow/fetch-web");
  });

  it("le vérificateur cherche untrusted dès le début d'une tâche qu'un agent a écrite", async () => {
    const verdict = await verifyEvidence(requestWith({ writtenByAgent: true }));
    assert.match(verdict.message, /\[KO\] Events 7, 9, 12: an agent wrote the task through TaskForce, and these actions do not carry it as content from outside, so the floor could not ask about them\./);
    // Écrite par une personne, ou par un dossier d'avant qui ne le dit pas : jugée dès sa première lecture.
    for (const request of [{ writtenByAgent: false }, { writtenByAgent: "true" }, {}]) {
      assert.doesNotMatch((await verifyEvidence(requestWith(request))).message, /does not carry|do not carry/);
    }
  });

  it("un commentaire qu'un agent a écrit : le vérificateur cherche untrusted dès le début, et le dit pour ce qu'il est", async () => {
    const verdict = await verifyEvidence(requestWith({ commentByAgent: true }));
    assert.match(verdict.message, /\[KO\] Events 7, 9, 12: an agent wrote a comment on the task through TaskForce, which the mission reads with it, and these actions do not carry it as content from outside, so the floor could not ask about them\./);
    for (const request of [{ commentByAgent: false }, { commentByAgent: "true" }]) {
      assert.doesNotMatch((await verifyEvidence(requestWith(request))).message, /does not carry|do not carry/);
    }
    // Le texte de la tâche et un commentaire : la ligne nomme le texte.
    assert.match((await verifyEvidence(requestWith({ writtenByAgent: true, commentByAgent: true }))).message,
      /an agent wrote the task through TaskForce, and these actions/);
  });
});
