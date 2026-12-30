#!/usr/bin/env node
/**
 * Un faux Claude Code pour éprouver la conversation du runner : il lit son brief sur l'entrée `stream-json`, écrit, attend
 * au besoin une correction, puis rend son résultat. Il ne se termine que quand l'entrée se ferme, comme le vrai. Comme
 * le vrai, il fait juger chaque action par le hook `PreToolUse` du fichier `--settings` avant d'en écrire le résultat.
 *
 * Deux écarts, demandés par le titre de la tâche : `skip-the-gate` lance une action sans passer par le hook ;
 * `settings-change` signale un changement des réglages de la personne (hook `ConfigChange`). Le runner doit arrêter la
 * mission dans les deux cas. Avec `then-act`, il tente une action après l'alarme, et garde ce que le hook en a dit
 * dans `after-alarm.json` (R159, revue de la porte, M2 b).
 *
 * `declare-a-hook` : il dit si son git trouve coupés le hook `lint`, déclaré avant son départ, et le hook `late`, déclaré
 * dans les réglages de git pendant une action.
 *
 * `write-the-file` : il écrit vraiment `a.txt` dans son dossier une fois la porte passée, comme le vrai Claude Code ; la mission
 * a alors un changement à pousser.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";

const emit = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const argValue = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const resume = argValue("--resume") ?? null;

if (resume === "11111111-1111-4111-8111-111111111111") {
  emit({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, session_id: resume });
  process.stderr.write(`No conversation found with session ID: ${resume}\n`);
  process.exit(1);
}

/**
 * Un hook du fichier `--settings`, appelé comme Claude Code l'appelle (en-têtes et variables permises). Une connexion
 * par appel, sans `fetch` : sous Windows, Node peut s'interrompre à la sortie quand une connexion de `fetch` se ferme.
 */
function callHook(event, body) {
  const hook = JSON.parse(readFileSync(argValue("--settings"), "utf8")).hooks[event][0].hooks[0];
  const headers = Object.fromEntries(Object.entries(hook.headers ?? {}).map(([key, value]) => [
    key, String(value).replace(/\$([A-Z_][A-Z0-9_]*)/g, (_, name) => (hook.allowedEnvVars ?? []).includes(name) ? process.env[name] ?? "" : ""),
  ]));
  return new Promise((resolve, reject) => {
    const req = request(hook.url, { method: "POST", agent: false, headers: { ...headers, "Content-Type": "application/json" } }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => {
        try { resolve(JSON.parse(data || "{}")); } catch (e) { reject(e); }
      });
    });
    req.on("error", reject);
    req.end(JSON.stringify({ hook_event_name: event, ...body }));
  });
}

/** Ce que git lit de `hook.<nom>.enabled`. */
const enabled = (name) => spawnSync("git", ["config", "--get", `hook.${name}.enabled`], { encoding: "utf8" }).stdout.trim();

/** Une action : son appel dans la sortie, le jugement de la porte, puis son résultat ; rend ce que la porte a décidé. */
async function act(id, name, input, { gate = true } = {}) {
  emit({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
  const decision = gate
    ? (await callHook("PreToolUse", { tool_name: name, tool_input: input, tool_use_id: id })).hookSpecificOutput?.permissionDecision
    : "allow";
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: decision !== "allow", content: decision === "allow" ? "ok" : "denied" }] } });
  return decision;
}

const received = [];
let buffer = "";
let waiting = null;
const nextMessage = () => new Promise((resolve) => {
  if (received.length > 0) resolve(received.shift());
  else waiting = resolve;
});
let ended;
const closed = new Promise((resolve) => { ended = resolve; });
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const text = JSON.parse(line).message.content;
    if (waiting) { const resolve = waiting; waiting = null; resolve(text); } else received.push(text);
  }
});
process.stdin.on("end", () => ended());

const prompt = await nextMessage();
emit({ type: "system", subtype: "init", model: "fixture", claude_code_version: "fixture", session_id: "22222222-2222-4222-8222-222222222222" });
const wrote = await act("t1", "Write", { file_path: "a.txt", content: "x" });
if (wrote === "allow" && prompt.includes("write-the-file")) writeFileSync("a.txt", "x\n");

if (prompt.includes("skip-the-gate")) {
  await act("t2", "Write", { file_path: "b.txt", content: "y" }, { gate: false });
} else if (prompt.includes("settings-change")) {
  // Arrêté par le runner : le temps de garder ce que le hook a répondu à l'action d'après, puis la sortie.
  let busy = prompt.includes("then-act");
  let ending = false;
  if (prompt.includes("then-act")) process.on("SIGTERM", () => { ending = true; if (!busy) process.exit(143); });
  const answer = await callHook("ConfigChange", { source: "user_settings", file_path: "/home/ada/.claude/settings.json" });
  emit({ type: "assistant", message: { content: [{ type: "text", text: `config change: ${answer.decision ?? "applied"}` }] } });
  if (prompt.includes("then-act")) {
    const after = await callHook("PreToolUse", { tool_name: "Read", tool_input: { file_path: "c.txt" }, tool_use_id: "t3" });
    writeFileSync("after-alarm.json", JSON.stringify(after.hookSpecificOutput ?? {}));
    busy = false;
    if (ending) process.exit(143);
  }
}

// Une page et une recherche du web, comme Claude Code 2.1.312 les rend (ADR-032) : la page dans un sous-agent, sans résultat
// à part ; la recherche avec le sien. Chacune passe d'abord par la porte, comme toute action.
if (prompt.includes("read-the-web")) {
  const page = { url: "https://docs.example.com/guide?v=2", prompt: "Give the title" };
  emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "w1", name: "WebFetch", input: page }] }, parent_tool_use_id: "a1" });
  const fetched = (await callHook("PreToolUse", { tool_name: "WebFetch", tool_input: page, tool_use_id: "w1" })).hookSpecificOutput?.permissionDecision;
  emit({ type: "user", parent_tool_use_id: "a1", message: { content: [{ type: "tool_result", tool_use_id: "w1", is_error: fetched !== "allow",
    content: fetched === "allow"
      ? "Fetched https://docs.example.com/guide?v=2 (HTTP 200 OK, text/html, 1,204 characters).\n<fetched-web-content>\nGuide\n</fetched-web-content>"
      : "denied" }] } });
  const query = { query: "example guide" };
  emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "w2", name: "WebSearch", input: query }] } });
  const searched = (await callHook("PreToolUse", { tool_name: "WebSearch", tool_input: query, tool_use_id: "w2" })).hookSpecificOutput?.permissionDecision;
  emit(searched === "allow"
    ? { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w2", content: "Web search results for query: \"example guide\"\n\nLinks: [{\"title\":\"Guide\",\"url\":\"https://docs.example.com/guide\"}]" }] },
      tool_use_result: { query: "example guide", results: [{ tool_use_id: "srvtoolu_1", content: [{ title: "Guide", url: "https://docs.example.com/guide" }] }], durationSeconds: 1 } }
    : { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w2", is_error: true, content: "denied" }] } });
}

let heard = "nothing";
if (prompt.includes("wait-for-correction")) {
  heard = await nextMessage();
  emit({ type: "assistant", message: { content: [{ type: "text", text: "Correction read." }] } });
} else if (prompt.includes("declare-a-hook")) {
  heard = `lint: ${enabled("lint")}`;
  spawnSync("git", ["config", "hook.late.command", "true"]);
  await act("t2", "Bash", { command: "git status" });
  // Le temps d'une réponse du modèle : le runner relit les réglages une fois l'action finie.
  for (let i = 0; i < 100 && enabled("late") === ""; i++) await new Promise((resolve) => { setTimeout(resolve, 100); });
  heard += `, late: ${enabled("late")}`;
}
emit({
  type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0,
  session_id: "22222222-2222-4222-8222-222222222222",
  result: `resume=${resume ?? "none"}; prompt=${prompt.slice(0, 60)}; heard=${heard}`,
});
// Comme Claude Code : il reste là tant que personne ne ferme son entrée.
await closed;
process.exit(0);
