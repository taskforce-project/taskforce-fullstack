import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { chain, type EventInput } from "../src/harness/engine/rules-engine.js";
import { verifyEvidence } from "../src/harness/verify.js";

/**
 * Le second tour de R159 sur #570, F9 : une première lecture demandée, puis accordée par une personne, compte comme la
 * première lecture même quand son résultat dit l'échec. Le runner porte `untrusted` dès l'accord : une décision d'après
 * qui l'a perdu se voit. Une lecture refusée, elle, ne compte pas.
 *
 * Le dossier exemple du second format, sans sa recherche (12 à 14) : la page trouvée devient la première lecture. 15, la
 * décision du socle qui demande ; 16, la demande ouverte (approbation 9) ; 17, l'accord d'Ada ; 20, le résultat. Une écriture
 * sans `untrusted` vient après le résultat. Chaque falsification recalcule la chaîne et retire le sceau.
 */

const EXAMPLE = readFileSync(new URL("../../contracts/evidence/example-mission-2.json", import.meta.url), "utf8");

interface Event {
  seq: number;
  at: string;
  type: string;
  actor: Record<string, unknown>;
  data: Record<string, unknown>;
}

/** Le dossier exemple sans sa recherche, le résultat de la page changé par `result`, puis l'écriture de 9 refaite après lui. */
function pageFirst(result: Record<string, unknown>, answer = "ALLOWED"): string {
  const file = JSON.parse(EXAMPLE) as Record<string, unknown> & { events: Event[] };
  const copy = (e: Event): Event => ({ seq: e.seq, at: e.at, type: e.type, actor: { ...e.actor }, data: { ...e.data } });
  const write = file.events.find((e) => e.seq === 9);
  assert.ok(write && write.type === "action.decided");
  const events: Event[] = [];
  for (const event of file.events.filter((e) => e.seq < 12 || e.seq > 14).map(copy)) {
    if (event.seq === 17) event.data = { ...event.data, decision: answer };
    if (event.seq === 20) event.data = { ...event.data, ...result };
    events.push(event);
    if (event.seq === 20) events.push({ ...copy(write), data: { ...write.data, input: `sha256:${"7".repeat(64)}` } });
  }
  events.forEach((e, i) => { e.seq = i + 1; });
  const chained = chain(events as unknown as EventInput[]);
  file.events = chained as unknown as Event[];
  file.root = chained.at(-1)?.hash;
  delete file.seal;
  return JSON.stringify(file);
}

const FAILED = { ok: false, status: 403, statusText: "Forbidden" };

describe("F9 : une lecture accordée par une personne compte dès son résultat", () => {
  it("son résultat dit la réussite : l'écriture d'après, sans untrusted, se voit, comme avant", async () => {
    const { message } = await verifyEvidence(pageFirst({}));
    assert.match(message, /\[KO\] Event 18: after the agent read the web \(event 17\), this action does not carry what it read/);
  });

  it("son résultat dit l'échec : l'écriture d'après se voit aussi, l'accord ayant permis la lecture", async () => {
    const { message } = await verifyEvidence(pageFirst(FAILED));
    assert.match(message, /\[KO\] Event 18: after the agent read the web \(event 17\), this action does not carry what it read/);
  });

  it("la personne l'a refusée : rien n'est parti, rien ne se cherche", async () => {
    const { message } = await verifyEvidence(pageFirst(FAILED, "DENIED"));
    assert.doesNotMatch(message, /does not carry|do not carry/);
  });
});
