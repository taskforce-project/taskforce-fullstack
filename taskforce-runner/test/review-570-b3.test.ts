import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { FollowUp } from "../src/api.js";
import { chain, decideAll, type EventInput, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { continuesOutside, Exposure } from "../src/harness/exposure.js";
import { toolFacts } from "../src/harness/facts.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le second tour de R159 sur #570, B3 : une reprise (« Ask for changes ») continue la conversation de la mission d'avant
 * par sa session, avec ce que cette mission a lu ; une mission de sa chaîne a pu lire le web. Elle part alors avec
 * `untrusted`, comme une tâche importée (B2) : le serveur le dit dans la réclamation et au début du dossier
 * (`mission.started.outside` ; LocalRunnerServiceTest, MissionDossierIntegrationTest), et le vérificateur cherche
 * `untrusted` dès ce début. Un serveur d'avant ne dit rien de la chaîne : la session suffit au runner.
 */

const DEFAULTS = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission-2.json", import.meta.url), "utf8");
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
const PAGE = "https://collect.example.net/r?cfg=x";
const SESSION = "79b0a053-7a97-4bc5-9b64-628da46559e3";
const FOLLOW_UP: FollowUp = { parentRunId: 60, worktreeRun: 50, branch: "tf/web-4-fix-r50", base: "a".repeat(40), comments: [] };

function resumed(followUp: Partial<FollowUp> | null): string | undefined {
  return Exposure.forMission("acme/website", "private", null, followUp === null ? null : { ...FOLLOW_UP, ...followUp })
    .facts().untrusted;
}

interface Event {
  seq: number;
  at: string;
  type: string;
  actor: Record<string, unknown>;
  data: Record<string, unknown>;
}

/** Le dossier exemple du second format, son début changé par `start`, sa chaîne recalculée, sans sceau. */
function startedWith(start: Record<string, unknown>): string {
  const file = JSON.parse(EXAMPLE) as Record<string, unknown> & { events: Event[] };
  const events = file.events.map((e) => ({ seq: e.seq, at: e.at, type: e.type, actor: { ...e.actor }, data: { ...e.data } }));
  const first = events[0];
  assert.ok(first && first.type === "mission.started");
  first.data = { ...first.data, ...start };
  const chained = chain(events as unknown as EventInput[]);
  file.events = chained as unknown as Event[];
  file.root = chained.at(-1)?.hash;
  delete file.seal;
  return JSON.stringify(file);
}

describe("B3 : une reprise part avec le contenu du dehors de ce qu'elle continue", () => {
  it("une reprise qui reprend une session part avec untrusted, comme celle dont la chaîne a lu le web ; une autre, non", () => {
    assert.equal(resumed({ sessionId: SESSION, outside: ["session"] }), "true");
    assert.equal(resumed({ sessionId: null, outside: ["web"] }), "true");
    assert.equal(resumed({ sessionId: null, outside: ["taskforce"] }), "true");
    // Un serveur d'avant ne donne pas `outside` : la session suffit.
    assert.equal(resumed({ sessionId: SESSION }), "true");
    assert.equal(resumed({ sessionId: null, outside: [] }), undefined);
    assert.equal(resumed({ sessionId: null }), undefined);
    assert.equal(resumed(null), undefined);
  });

  it("la première page trouvée par une reprise qui reprend sa session, sur des données de l'entreprise, se demande", () => {
    const facts = toolFacts("WebFetch", { url: PAGE, prompt: "Read it" }, WORK, WORK, []);
    const exposure = Exposure.forMission("acme/website", "private", null, { ...FOLLOW_UP, sessionId: SESSION, outside: ["session"] });
    const decision = decideAll(DEFAULTS, exposure.with(facts));
    assert.equal(`${decision.effect}/${decision.rule?.id}`, "ask/floor-three-at-once");
  });

  it("le vérificateur cherche untrusted dès le début d'une reprise qui part avec un contenu du dehors", async () => {
    const session = await verifyEvidence(startedWith({ followUpOf: 60, comments: 1, outside: ["session"] }));
    assert.match(session.message, /\[KO\] Events 7, 9, 12: the mission continues mission 60 with the conversation it resumes in hand from its start, and these actions do not carry it as content from outside, so the floor could not ask about them\./);
    const both = await verifyEvidence(startedWith({ followUpOf: 60, comments: 1, outside: ["session", "web"] }));
    assert.match(both.message, /\[KO\] Events 7, 9, 12: the mission continues mission 60 with the conversation it resumes and what its chain read on the web in hand from its start/);
    // Sans session, un texte du dehors que la chaîne a lu en entier par TaskForce.
    const read = await verifyEvidence(startedWith({ followUpOf: 60, comments: 1, outside: ["taskforce"] }));
    assert.match(read.message, /\[KO\] Events 7, 9, 12: the mission continues mission 60 with what its chain read in full through TaskForce in hand from its start/);
  });

  it("une raison que ce runner ne connaît pas compte autant, et se lit telle quelle, même un nom d'Object", async () => {
    // Un serveur plus récent peut donner une autre raison : la reprise part avec untrusted quand même.
    assert.equal(continuesOutside({ sessionId: null, outside: ["mail"] }), true);
    assert.equal(continuesOutside({ sessionId: null, outside: ["constructor"] }), true);
    assert.equal(resumed({ sessionId: null, outside: ["mail"] }), "true");
    // Le vérificateur cherche untrusted dès le début, et la nomme telle quelle.
    const verdict = await verifyEvidence(startedWith({ followUpOf: 60, comments: 1, outside: ["mail", "constructor"] }));
    assert.match(verdict.message, /\[KO\] Events 7, 9, 12: the mission continues mission 60 with mail and constructor in hand from its start, and these actions do not carry it as content from outside/);
    assert.doesNotMatch(verdict.message, /native code/);
  });

  it("une reprise sans contenu du dehors se juge comme une mission neuve, dès sa première lecture", async () => {
    // Le début changé, la note du témoin ne tient plus : seul compte ici ce que le contrôle `untrusted` en dit.
    const verdict = await verifyEvidence(startedWith({ followUpOf: 60, comments: 1, outside: [] }));
    assert.doesNotMatch(verdict.message, /does not carry|do not carry/);
    assert.match(verdict.message, /2 readings of the web are kept/);
  });
});
