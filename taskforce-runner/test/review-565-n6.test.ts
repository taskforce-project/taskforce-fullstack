import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Approval } from "../src/api.js";
import { ApprovalServer, type ApprovalApi } from "../src/approvals.js";
import type { RulesBundle } from "../src/harness/engine/rules-engine.js";
import { WITHHELD } from "../src/harness/facts.js";
import { approvalText } from "../src/stream.js";

/**
 * Le second tour de R159 sur #565, N6 : depuis #567, une demande d'accord montre l'action entière (`approvalText`).
 * Chaque texte qu'elle montre passe par la retenue, et le cas par défaut lit les arguments un par un : une recherche hors
 * de la copie, que les règles demandent, ne montre pas le jeton de son motif, ni celui du nom du dossier où elle cherche.
 * Le vrai serveur de la porte, les règles par défaut et un faux TaskForce qui garde les demandes, comme la sonde du
 * relecteur.
 */

// Un jeton de forme reconnue, écrit en morceaux pour qu'aucun scanner ne le prenne pour un vrai.
const TOKEN = `${"gh"}p_${"x".repeat(36)}`;
const RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;

/** Les demandes qu'une action envoie à TaskForce, par le vrai serveur de la porte. */
async function requestsFor(tool: string, input: (outside: string) => Record<string, unknown>): Promise<string[]> {
  const work = mkdtempSync(join(tmpdir(), "tf-copy-"));
  const outside = mkdtempSync(join(tmpdir(), "tf-outside-"));
  const summaries: string[] = [];
  const api: ApprovalApi = {
    requestApproval: async (_run: number, _tool: string, summary: string): Promise<Approval> => {
      summaries.push(summary);
      return { approvalId: summaries.length, status: "DENIED", expiresAt: "", summaryLength: summary.length } as Approval;
    },
    approvalStatus: async (_run: number, id: number): Promise<Approval> => ({ approvalId: id, status: "DENIED", expiresAt: "" }) as Approval,
  };
  const server = new ApprovalServer(api, 42, work, { waitMs: 200, pollMs: 5, rules: RULES });
  await server.start();
  try {
    await fetch(server.preToolUseUrl, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ tool_name: tool, tool_input: input(outside), tool_use_id: "t1" }) });
  } finally {
    await server.stop();
  }
  return summaries;
}

describe("N6 : une demande d'accord ne montre pas un jeton", () => {
  // La demande dit aussi où la recherche regarde, par son chemin réel entier hors de la copie (#571).
  it("un Grep hors de la copie dont le motif est un jeton : demandé, sans le jeton", async () => {
    let where = "";
    const summaries = await requestsFor("Grep", (outside) => {
      where = realpathSync.native(outside);
      return { pattern: TOKEN, path: outside };
    });
    assert.deepEqual(summaries, [`${WITHHELD} in ${where}`]);
  });

  it("un Glob hors de la copie dont le motif porte un jeton : demandé, sans le jeton", async () => {
    let where = "";
    const summaries = await requestsFor("Glob", (outside) => {
      where = realpathSync.native(outside);
      return { pattern: `**/${TOKEN}*`, path: outside };
    });
    assert.deepEqual(summaries, [`${WITHHELD} in ${where}`]);
  });

  it("le texte d'une demande, outil par outil : retenu s'il porte un secret, entier sinon", () => {
    const work = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
    assert.equal(approvalText("mcp__acme__send", { text: `Done.\n${TOKEN}` }, work), WITHHELD);
    assert.equal(approvalText("WebSearch", { query: `${TOKEN} leaked` }, work), WITHHELD);
    assert.equal(approvalText("Grep", { pattern: "TODO\\(", path: "src" }, work), "TODO\\( in src");
    assert.equal(approvalText("mcp__acme__send", { text: "Done.\nall good" }, work), JSON.stringify({ text: "Done.\nall good" }));
  });

  // Le chemin d'une recherche aussi, comme son motif et comme le chemin d'un fichier (R159, troisième tour de #571, B1).
  it("une recherche dans un dossier dont le nom porte un jeton : la demande ne montre pas le chemin", () => {
    const work = mkdtempSync(join(tmpdir(), "tf-copy-"));
    const outside = mkdtempSync(join(tmpdir(), "tf-outside-"));
    try {
      const folder = join(outside, TOKEN);
      mkdirSync(folder);
      assert.equal(approvalText("Grep", { pattern: "foo", path: folder }, work), `foo in ${WITHHELD}`);
      assert.equal(approvalText("Glob", { pattern: "*.txt", path: folder }, work), `*.txt in ${WITHHELD}`);
    } finally {
      rmSync(work, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
