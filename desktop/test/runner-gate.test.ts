import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { acceptRunnerSettings, readGateHold, registerRunnerGate, runnerEnv, runnerHome } from "../src/runner-gate";

/** Un dossier de runner jetable, avec l'alerte que le runner y écrit (taskforce-runner/src/checkpoints.ts). */
function withHome(test: (home: string) => Promise<void> | void): () => Promise<void> {
  return async () => {
    const home = mkdtempSync(join(tmpdir(), "tf-desktop-runner-"));
    try {
      await test(home);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
}

/** L'alerte telle que le runner l'écrit : les clés qui ont changé, avec l'empreinte de ce qu'elles valaient, jamais la valeur. */
const HOLD = {
  run: 42, issue: "WEB-12", rule: "runner:settings-changed", at: "2026-12-07T17:00:00Z",
  user: {
    hooks: "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    env: "sha256:5a943f7659fd5d10cfc53f87d4459aede22e762b9dafce3cfcef402042676ba4",
  },
};

/** Un faux IPC : les canaux enregistrés, appelés comme la page les appelle. */
function fakeIpc(): { handle(channel: string, listener: () => unknown): void; invoke(channel: string): Promise<unknown> } {
  const handlers = new Map<string, () => unknown>();
  return {
    handle: (channel, listener) => void handlers.set(channel, listener),
    invoke: async (channel) => handlers.get(channel)?.(),
  };
}

describe("l'alerte de la porte du runner, vue de l'app (N1, revue de #571)", () => {
  it("le dossier du runner est celui que l'app lui donne", () => {
    assert.equal(runnerHome(join("D:", "TaskForce")), join("D:", "TaskForce", "runner"));
  });

  it("l'alerte qui tient : la mission et son issue, les noms des clés, ni valeurs ni empreintes", withHome((home) => {
    writeFileSync(join(home, "gate-hold.json"), JSON.stringify(HOLD));
    const view = readGateHold(home);
    assert.deepEqual(view, { run: 42, issue: "WEB-12", keys: ["env", "hooks"], policy: false });
    assert.doesNotMatch(JSON.stringify(view), /sha256/);
    writeFileSync(join(home, "gate-hold.json"), JSON.stringify({ ...HOLD, user: {}, policy: null }));
    assert.deepEqual(readGateHold(home), { run: 42, issue: "WEB-12", keys: [], policy: true });
  }));

  it("l'issue : une clé d'issue ou rien, jamais un autre texte", withHome((home) => {
    for (const issue of [undefined, 12, "", "WEB-12 <b>now</b>", "x".repeat(41)]) {
      writeFileSync(join(home, "gate-hold.json"), JSON.stringify({ ...HOLD, issue }));
      assert.equal(readGateHold(home)?.issue, null, String(issue));
    }
    writeFileSync(join(home, "gate-hold.json"), JSON.stringify({ ...HOLD, issue: "TF2-1042" }));
    assert.equal(readGateHold(home)?.issue, "TF2-1042");
  }));

  it("pas d'alerte, ou un fichier qui ne se lit pas : rien", withHome((home) => {
    assert.equal(readGateHold(home), null);
    writeFileSync(join(home, "gate-hold.json"), "{not json");
    assert.equal(readGateHold(home), null);
    writeFileSync(join(home, "gate-hold.json"), JSON.stringify({ user: {} }));
    assert.equal(readGateHold(home), null);
  }));

  it("accepter lance le runner avec --accept-settings, sous le Node d'Electron, dans son dossier", async () => {
    const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const ok = await acceptRunnerSettings(join("R", "runner", "dist", "index.js"), "H", async (command, args, options) => {
      calls.push({ command, args, env: options.env });
      return { code: 0, output: "The alert from run #42 is lifted" };
    });
    assert.equal(ok, true);
    assert.equal(calls[0]?.command, process.execPath);
    assert.deepEqual(calls[0]?.args, [join("R", "runner", "dist", "index.js"), "--accept-settings"]);
    assert.equal(calls[0]?.env?.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(calls[0]?.env?.TASKFORCE_RUNNER_HOME, "H");
    assert.equal(await acceptRunnerSettings("s", "H", async () => ({ code: 1, output: "" })), false);
  });

  it("l'environnement de la commande : ni Electron ni un TaskForce d'ailleurs", () => {
    const env = runnerEnv("H", { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "0", TASKFORCE_RUNNER_CLIENT_SECRET: "x", taskforce_api_url: "y" });
    assert.deepEqual(env, { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1", TASKFORCE_RUNNER_HOME: "H" });
  });

  it("l'IPC : la page lit l'alerte, l'accepte, et l'alerte n'est plus là", withHome(async (home) => {
    writeFileSync(join(home, "gate-hold.json"), JSON.stringify(HOLD));
    const ipc = fakeIpc();
    const accepted: string[] = [];
    registerRunnerGate(ipc, () => home, async (dir) => {
      accepted.push(dir);
      rmSync(join(dir, "gate-hold.json"), { force: true });
      return true;
    });
    assert.deepEqual(await ipc.invoke("desktop:runner-gate-hold"), { run: 42, issue: "WEB-12", keys: ["env", "hooks"], policy: false });
    assert.deepEqual(await ipc.invoke("desktop:runner-accept-settings"), { ok: true, value: true });
    assert.deepEqual(accepted, [home]);
    assert.equal(await ipc.invoke("desktop:runner-gate-hold"), null);
  }));

  it("l'IPC : avant que l'app ait son dossier, ou quand la commande échoue, la page le sait", async () => {
    const ipc = fakeIpc();
    registerRunnerGate(ipc, () => null, async () => true);
    assert.equal(await ipc.invoke("desktop:runner-gate-hold"), null);
    assert.equal(((await ipc.invoke("desktop:runner-accept-settings")) as { ok: boolean }).ok, false);
    const failing = fakeIpc();
    registerRunnerGate(failing, () => "H", async () => { throw new Error("spawn failed"); });
    assert.equal(((await failing.invoke("desktop:runner-accept-settings")) as { ok: boolean }).ok, false);
  });
});
