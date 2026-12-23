import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { chain, type EventInput } from "../src/harness/engine/rules-engine.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * La relecture R159 de #570, M4 : le contrôle `untrusted` du vérificateur part de la plus tôt de la première décision qui
 * permet à l'agent de lire le web et du premier résultat d'une lecture. Il partait du premier résultat seul : un dossier
 * dont ce résultat manque, ou se dit échoué, ne disait rien d'une décision qui avait perdu `untrusted` (falsifications 4
 * et 5 de la sonde de R159). Une tâche importée (B2) le porte dès le début : le contrôle part alors du début.
 *
 * Le dossier exemple du second format : 12, la recherche permise ; 14, son résultat ; 15, la page trouvée, demandée par le
 * socle. Chaque falsification recalcule la chaîne et retire le sceau, comme un faussaire le ferait.
 */

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission-2.json", import.meta.url), "utf8");

interface Event {
  seq: number;
  at: string;
  type: string;
  actor: Record<string, unknown>;
  data: Record<string, unknown>;
}

/** Le dossier exemple changé par `change`, sa chaîne recalculée, sans sceau. */
function forged(change: (events: Event[]) => Event[]): string {
  const file = JSON.parse(EXAMPLE) as Record<string, unknown> & { events: Event[] };
  const events = change(file.events.map((e) => ({ seq: e.seq, at: e.at, type: e.type, actor: { ...e.actor }, data: { ...e.data } })));
  events.forEach((e, i) => { e.seq = i + 1; });
  const chained = chain(events as unknown as EventInput[]);
  file.events = chained as unknown as Event[];
  file.root = chained.at(-1)?.hash;
  delete file.seal;
  return JSON.stringify(file);
}

/** La page trouvée (15) se dit permise par la table, sans `untrusted` : rejugée sur ces faits, la table la permet bien. */
function pageAllowedWithoutUntrusted(events: Event[]): Event[] {
  const page = events.find((e) => e.seq === 15);
  assert.ok(page && Array.isArray(page.data.facts));
  page.actor = { ...page.actor, id: "fetch-web" };
  page.data = { ...page.data, effect: "allow",
    facts: (page.data.facts as Array<Record<string, unknown>>).map(({ untrusted: _untrusted, ...rest }) => rest) };
  return events;
}

async function messageOf(text: string): Promise<string> {
  return (await verifyEvidence(text)).message;
}

describe("M4 : le contrôle untrusted part de la première lecture permise", () => {
  it("le dossier exemple, tel quel, tient toujours", async () => {
    const verdict = await verifyEvidence(EXAMPLE);
    assert.equal(verdict.ok, true, verdict.message);
  });

  it("falsification 3, le résultat de la lecture gardé : la décision sans untrusted se voit, avant comme après", async () => {
    assert.match(await messageOf(forged(pageAllowedWithoutUntrusted)),
      /\[KO\] Event 15: after the agent read the web \(event 1[24]\), this action does not carry what it read/);
  });

  it("falsification 4, le résultat de la lecture retiré : la décision sans untrusted se voit", async () => {
    const message = await messageOf(forged((events) => pageAllowedWithoutUntrusted(events).filter((e) => e.seq !== 14)));
    assert.match(message, /\[KO\] Event 14: after the agent read the web \(event 12\), this action does not carry what it read/);
  });

  it("falsification 5, le résultat de la lecture dit échoué : la décision sans untrusted se voit", async () => {
    const message = await messageOf(forged((events) => {
      const read = events.find((e) => e.seq === 14);
      assert.ok(read);
      read.data = { ...read.data, ok: false };
      return pageAllowedWithoutUntrusted(events);
    }));
    assert.match(message, /\[KO\] Event 15: after the agent read the web \(event 12\), this action does not carry what it read/);
  });

  it("une tâche importée : chaque décision de l'agent porte untrusted dès le début (B2)", async () => {
    const message = await messageOf(forged((events) => {
      const started = events[0];
      assert.ok(started);
      started.data = { ...started.data, request: { ...(started.data.request as Record<string, unknown>), importedFrom: "notion" } };
      return events;
    }));
    assert.match(message, /\[KO\] Events 7, 9, 12: the task was imported from notion, written there by anyone, and these actions do not carry it as content from outside, so the floor could not ask about them\./);
  });
});
