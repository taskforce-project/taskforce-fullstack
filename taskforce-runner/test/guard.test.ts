import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  alarmEvents, changedKeys, ConfigGuard, GATE_KEYS, gateValues, homeRelative, POLICY_CHANGED, POLICY_KEY, policyGateKeys,
  readPolicy, readUserSettings, SETTINGS_CHANGED, userSettingsPath,
} from "../src/guard.js";
import type { ProcResult } from "../src/proc.js";

const ok = (stdout: string, code = 0): ProcResult => ({ code, stdout, stderr: "", timedOut: false, aborted: false });

describe("les clés de la porte dans des réglages de Claude Code", () => {
  it("seules les clés qui touchent la porte comptent, sous une forme qui ignore l'ordre et la mise en page", () => {
    const a = gateValues({ model: "opus", theme: "dark", hooks: { PreToolUse: [{ matcher: ".*", hooks: [] }] }, env: { A: "1", B: "2" } });
    const b = gateValues({ env: { B: "2", A: "1" }, hooks: { PreToolUse: [{ hooks: [], matcher: ".*" }] }, theme: "light" });
    assert.deepEqual(Object.keys(a).sort(), ["env", "hooks"]);
    assert.deepEqual(a, b);
  });

  it("les clés qui coupent les hooks, posent des permissions, l'environnement ou des commandes en font partie", () => {
    for (const key of ["disableAllHooks", "allowedHttpHookUrls", "httpHookAllowedEnvVars", "permissions", "env", "apiKeyHelper", "enabledPlugins"]) {
      assert.ok(GATE_KEYS.includes(key), key);
    }
  });

  it("les autres réglages qui font lancer une commande à Claude Code en font partie aussi (R159, L1)", () => {
    for (const key of ["proxyAuthHelper", "gcpAuthRefresh", "subagentStatusLine"]) assert.ok(GATE_KEYS.includes(key), key);
  });

  it("des réglages qui ne sont pas un objet n'ont aucune clé", () => {
    for (const value of [null, 3, "x", [1, 2]]) assert.deepEqual(gateValues(value), {});
  });

  it("une clé qui change, apparaît ou disparaît se voit ; une valeur identique, non", () => {
    assert.deepEqual(changedKeys({ env: "1", hooks: "a" }, { env: "2", permissions: "p" }), ["env", "hooks", "permissions"]);
    assert.deepEqual(changedKeys({ env: "1" }, { env: "1" }), []);
  });
});

describe("le fichier des réglages de la personne", () => {
  it("suit CLAUDE_CONFIG_DIR, sinon ~/.claude", () => {
    assert.equal(userSettingsPath({ CLAUDE_CONFIG_DIR: join("x", "cfg") }), join("x", "cfg", "settings.json"));
    assert.equal(userSettingsPath({}), join(homedir(), ".claude", "settings.json"));
  });

  it("absent : aucune clé ; illisible : une clé à part ; lisible (même avec un BOM) : ses clés de la porte", () => {
    const dir = mkdtempSync(join(tmpdir(), "tf-guard-"));
    try {
      const file = join(dir, "settings.json");
      assert.deepEqual(readUserSettings(file), {});
      writeFileSync(file, "{ not json");
      assert.deepEqual(Object.keys(readUserSettings(file)), ["settings.json"]);
      writeFileSync(file, `\uFEFF${JSON.stringify({ model: "opus", disableAllHooks: true })}`);
      assert.deepEqual(readUserSettings(file), { disableAllHooks: "true" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("un chemin se dit à partir de ~ sous le dossier personnel", () => {
    assert.equal(homeRelative(join(homedir(), ".claude", "settings.json")), "~/.claude/settings.json");
    const elsewhere = process.platform === "win32" ? "D:\\cfg\\settings.json" : "/etc/cfg/settings.json";
    assert.equal(homeRelative(elsewhere), elsewhere.split("\\").join("/"));
  });
});

describe("la politique de Claude Code dans le registre (Windows)", () => {
  const regOutput = (type: string, value: string) =>
    `\r\nHKEY_CURRENT_USER\\SOFTWARE\\Policies\\ClaudeCode\r\n    Settings    ${type}    ${value}\r\n\r\n`;

  it("lue par reg, sans shell : la valeur Settings, REG_SZ ou REG_EXPAND_SZ", async () => {
    const calls: Array<[string, string[]]> = [];
    const exec = async (command: string, args: string[]) => {
      calls.push([command, args]);
      return ok(regOutput("REG_SZ", '{"disableAllHooks":true}'));
    };
    assert.equal(await readPolicy(exec as never, "win32"), '{"disableAllHooks":true}');
    assert.deepEqual(calls, [["reg", ["query", POLICY_KEY, "/v", "Settings"]]]);
    const expand = async () => ok(regOutput("REG_EXPAND_SZ", '{"env":{}}'));
    assert.equal(await readPolicy(expand as never, "win32"), '{"env":{}}');
  });

  it("absente, reg en échec ou sortie sans valeur : pas de politique", async () => {
    assert.equal(await readPolicy((async () => ok("", 1)) as never, "win32"), null);
    assert.equal(await readPolicy((async () => { throw new Error("no reg"); }) as never, "win32"), null);
    assert.equal(await readPolicy((async () => ok("HKEY_CURRENT_USER\\SOFTWARE\\Policies\\ClaudeCode\r\n")) as never, "win32"), null);
  });

  it("hors de Windows, rien n'est lu", async () => {
    let called = false;
    assert.equal(await readPolicy((async () => { called = true; return ok(""); }) as never, "darwin"), null);
    assert.equal(called, false);
  });

  const keys: Array<[string | null, string[]]> = [
    [null, []],
    ['{"model":"opus"}', []],
    ['{"disableAllHooks":true,"model":"opus"}', ["disableAllHooks"]],
    ['{"env":{"X":"1"},"apiKeyHelper":"x.cmd"}', ["env", "apiKeyHelper"]],
    ["{oops", ["Settings (unreadable)"]],
    ["", ["Settings (unreadable)"]],
  ];
  for (const [raw, expected] of keys) {
    it(`clés de la porte de ${JSON.stringify(raw)} -> ${JSON.stringify(expected)}`, () => {
      assert.deepEqual(policyGateKeys(raw).sort(), [...expected].sort());
    });
  }
});

describe("ConfigGuard : ce qui tient la porte, du début à la fin de la mission", () => {
  it("rien n'a bougé : rien à dire ; une clé hors de la porte ne compte pas", async () => {
    let user: Record<string, string> = { hooks: "a" };
    const guard = await ConfigGuard.begin({ readUser: () => user, readPolicy: async () => null });
    assert.equal(await guard.changes(), null);
    user = { hooks: "a" }; // relu, identique
    assert.deepEqual(guard.userChanges(), []);
  });

  it("des réglages de la personne qui touchent la porte : la mission s'arrête, et dit quelles clés", async () => {
    let user: Record<string, string> = {};
    const guard = await ConfigGuard.begin({ readUser: () => user, readPolicy: async () => null, env: { CLAUDE_CONFIG_DIR: join(homedir(), ".claude") } });
    user = { disableAllHooks: "true", env: "{}" };
    assert.deepEqual(guard.userChanges(), ["disableAllHooks", "env"]);
    const change = await guard.changes();
    assert.equal(change?.rule, SETTINGS_CHANGED);
    assert.match(change?.text ?? "", /disableAllHooks, env in ~\/\.claude\/settings\.json/);
  });

  it("une politique du registre qui apparaît : la mission s'arrête", async () => {
    let policy: string | null = null;
    const guard = await ConfigGuard.begin({ readUser: () => ({}), readPolicy: async () => policy });
    policy = '{"disableAllHooks":true}';
    const change = await guard.changes();
    assert.equal(change?.rule, POLICY_CHANGED);
    assert.match(change?.text ?? "", /HKCU\\SOFTWARE\\Policies\\ClaudeCode/);
  });
});

describe("l'arrêt dans le dossier de preuve", () => {
  it("une décision du runner au dossier, puis une ligne d'échec dans la chronologie", () => {
    assert.deepEqual(alarmEvents("runner:gate-silent", "stopped", "Write"), [
      { kind: "decision", tool: "Write", text: "stopped", effect: "deny", rule: "runner:gate-silent" },
      { kind: "error", text: "stopped" },
    ]);
    assert.equal(alarmEvents("runner:settings-changed", "x")[0]?.tool, "runner");
  });
});
