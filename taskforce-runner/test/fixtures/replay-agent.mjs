#!/usr/bin/env node
/**
 * Un faux Claude Code qui rejoue une vraie session de la CLI 2.1.312 (`REPLAY_FILE`, un `sub-agents-*.json` d'à côté) : les
 * lignes de sa sortie et ses hooks, dans leur ordre réel, et les conversations de ses sous-agents, rangées comme elle les range
 * (`CLAUDE_CONFIG_DIR`). Comme la vraie, il n'écrit la dernière réponse d'un sous-agent que 100 ms après avoir dit sa fin.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const settings = JSON.parse(readFileSync(process.argv[process.argv.indexOf("--settings") + 1], "utf8"));
const { steps, transcripts } = JSON.parse(readFileSync(process.env.REPLAY_FILE, "utf8"));
const projects = join(process.env.CLAUDE_CONFIG_DIR, "projects");
const conversations = join(projects, "-work", "session", "subagents");
mkdirSync(conversations, { recursive: true });

const write = (id, lines) => writeFileSync(join(conversations, `agent-${id}.jsonl`), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));

function call(hook, body) {
  const headers = Object.fromEntries(Object.entries(hook.headers).map(([key, value]) => [key, value.replace(/\$([A-Z_]+)/g, (_, name) => process.env[name] ?? "")]));
  return new Promise((resolve, reject) => {
    const req = request(hook.url, { method: "POST", agent: false, headers: { ...headers, "Content-Type": "application/json" } }, (res) => {
      res.resume();
      res.on("end", resolve);
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

for (const { line, hook, body } of steps) {
  if (hook) {
    for (const entry of settings.hooks[hook] ?? []) {
      if (!new RegExp(`^(?:${entry.matcher})$`).test(body.tool_name)) continue;
      await call(entry.hooks[0], { hook_event_name: hook, cwd: process.cwd(), ...body, transcript_path: join(projects, "-work", "session.jsonl") });
    }
    continue;
  }
  const ended = line.subtype === "task_notification" ? transcripts[line.task_id] : null;
  if (ended) write(line.task_id, ended.slice(0, -1));
  process.stdout.write(`${JSON.stringify(line)}\n`);
  if (ended) {
    await sleep(100);
    write(line.task_id, ended);
    await sleep(150);
  }
}
for await (const chunk of process.stdin) void chunk;
