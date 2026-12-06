import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { binding } from "../src/approvals.js";
import { chain, decideAll, type ChainedEvent, type EventInput, type Facts, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * R159 de #555, premier tour, e-c : un accord « allowed for this mission » échappait au rejugement, sans être compté. Le vrai
 * runner l'écrit sans faits (agent.ts, onMissionAllowed) : la première ligne le compte, comme les décisions que le runner
 * prend lui-même. Avec des faits, il se rejuge, et seul un « ask » des règles l'accepte : le runner n'applique un accord pour
 * la mission qu'à ce que les règles demandent à une personne (approvals.ts, askPerson).
 */

type Obj = Record<string, unknown>;
type File = Obj & { events: ChainedEvent[]; mission: Obj; rules: RulesBundle; root?: string; seal?: Obj };

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission.json", import.meta.url), "utf8");
const example = (): File => JSON.parse(EXAMPLE) as File;
const bare = ({ seq, at, type, actor, data }: ChainedEvent): EventInput => ({ seq, at, type, actor, data });
const isWitness = (e: ChainedEvent): boolean => e.type === "note" && (e.data as Obj | null)?.kind === "witness";
const firstLine = (message: string): string => message.split("\n")[0] ?? "";

/** `npm test` dans le shell, que `no-agent-scripts` refuse (la sonde de R159). */
const NPM_TEST: Facts[] = [{ action: "shell", actor: "agent", command: "npm test", tool: "Bash" }];
/** La lecture de l'événement 7, que `read-files` permet. */
const READ: Facts[] = [{ action: "file.read", actor: "agent", path: "src/components/footer.tsx", tool: "Read" }];
/** La recherche sur le web de l'événement 12, que `search-web` demande, sans lier. */
const SEARCH: Facts[] = [{ action: "web.search", actor: "agent", tool: "WebSearch" }];
/**
 * Une issue que l'agent crée après avoir lu du dehors, les données de l'entreprise en main : le socle demande
 * (`floor-three-at-once`), et une décision du socle lie. Le runner n'y applique jamais un accord pour la mission (cd0a9a05).
 */
const THREE_AT_ONCE: Facts[] = [{ action: "issue.create", actor: "agent", tool: "mcp", untrusted: "true", sensitive: "true" }];

/**
 * L'exemple dont la décision de l'événement 7 devient un accord pour la mission, comme le serveur l'écrit (l'acteur `rule`,
 * la règle « allowed for this mission (…) », l'effet `allow`, ou celui-ci), avec ces faits ou sans (`null`) ; la chaîne
 * refaite, sans sceau ni témoin, comme pour d-f.
 */
function allowedForMission(scope: string, facts: Facts[] | null, effect = "allow"): File {
  const file = example();
  const events = file.events.filter((e) => !isWitness(e)).map((e) => {
    if (e.seq !== 7) return e;
    const { facts: _facts, ...data } = e.data as Obj;
    return { ...e, actor: { kind: "rule", id: `allowed for this mission (${scope})` },
      data: { ...data, effect, ...(facts ? { facts } : {}) } } as ChainedEvent;
  });
  const chained = chain(events.map((e, i) => ({ ...bare(e), seq: i + 1 } as EventInput)));
  const { seal: _seal, ...rest } = file;
  return { ...rest, events: chained, root: chained.at(-1)?.hash };
}

/** La ligne d'un accord pour la mission qui tombe : ce que dit le dossier, ce que donnent les règles, et pourquoi (f1). */
const fell = (scope: string, effect: string, rule: string): string => `[KO] Event 7: the record says it was allowed for this mission `
  + `(${scope}), and the rules give ${effect} (${rule}): an allowance for the mission covers only an action the rules ask about without binding.`;

describe("e-c : un accord pour la mission est compté sans faits, rejugé avec, et seul un « ask » des règles l'accepte", () => {
  it("les faits des essais donnent bien ce qu'ils disent, avec les règles de l'exemple", () => {
    const rules = example().rules;
    assert.equal(decideAll(rules, NPM_TEST).effect, "deny");
    assert.equal(decideAll(rules, NPM_TEST).rule?.id, "no-agent-scripts");
    assert.equal(decideAll(rules, READ).effect, "allow");
    assert.equal(decideAll(rules, SEARCH).effect, "ask");
    assert.equal(binding(decideAll(rules, SEARCH)), false);
    assert.equal(decideAll(rules, THREE_AT_ONCE).effect, "ask");
    assert.equal(decideAll(rules, THREE_AT_ONCE).rule?.id, "floor-three-at-once");
    assert.equal(binding(decideAll(rules, THREE_AT_ONCE)), true);
  });

  it("sans faits, comme le runner l'écrit : la première ligne le compte, et rien ne tombe", async () => {
    const verdict = await verifyEvidence(JSON.stringify(allowedForMission("shell", null)));
    assert.equal(verdict.ok, true, verdict.message);
    assert.match(firstLine(verdict.message), /1 recorded decision was not judged again: 1 allowed by a person for this mission\.$/);
  });

  it("avec les faits de `npm test`, que les règles refusent : la commande échoue (la sonde de R159)", async () => {
    const verdict = await verifyEvidence(JSON.stringify(allowedForMission("shell", NPM_TEST)));
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(fell("shell", "deny", "no-agent-scripts")), verdict.message);
    assert.doesNotMatch(firstLine(verdict.message), /allowed by a person/);
  });

  it("avec des faits que les règles permettent d'office : la commande échoue aussi, rien ne se demandait, et la ligne dit pourquoi (f1)", async () => {
    const verdict = await verifyEvidence(JSON.stringify(allowedForMission("read", READ)));
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(fell("read", "allow", "read-files")), verdict.message);
  });

  it("avec des faits que les règles demandent par une décision qui lie (le socle) : la commande échoue, et la ligne dit pourquoi (f1)", async () => {
    const verdict = await verifyEvidence(JSON.stringify(allowedForMission("issue", THREE_AT_ONCE)));
    assert.equal(verdict.ok, false, verdict.message);
    assert.ok(verdict.message.includes(fell("issue", "ask", "floor-three-at-once")), verdict.message);
  });

  it("EC1b : un refus écrit sous ce nom n'est pas un accord ; sans faits, la première ligne le compte sans ses faits", async () => {
    const counted = await verifyEvidence(JSON.stringify(allowedForMission("shell", null, "deny")));
    assert.equal(counted.ok, true, counted.message);
    assert.match(firstLine(counted.message), /1 recorded decision was not judged again: 1 without its facts\.$/);
    // Avec des faits, il se rejuge comme toute décision : aucune règle du paquet ne porte ce nom.
    const judged = await verifyEvidence(JSON.stringify(allowedForMission("shell", NPM_TEST, "deny")));
    assert.equal(judged.ok, false, judged.message);
    assert.ok(judged.message.includes("[KO] Event 7: the rules give deny (no-agent-scripts), the record says deny (allowed for this mission (shell))."),
      judged.message);
  });

  it("avec des faits que les règles demandent à une personne, sans lier : il tient, et il est rejugé", async () => {
    const verdict = await verifyEvidence(JSON.stringify(allowedForMission("web", SEARCH)));
    assert.equal(verdict.ok, true, verdict.message);
    assert.doesNotMatch(verdict.message, /\[KO\]/);
    assert.doesNotMatch(firstLine(verdict.message), /not judged again/);
    // L'accord se rejuge avec les décisions 9 et 12 : avant e-c, seules ces deux l'étaient.
    assert.ok(verdict.message.includes("judging the 3 recorded actions again gives the same decisions"), verdict.message);
  });
});
