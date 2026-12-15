import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { acceptRunnerSettings, gateHome, readGateHold, registerRunnerGate, runnerEnv, runnerHome } from "../src/runner-gate";

/** Un dossier de l'alerte jetable, avec l'alerte que le runner y écrit (taskforce-runner/src/checkpoints.ts). */
function withGate(test: (gate: string) => Promise<void> | void): () => Promise<void> {
  return async () => {
    const gate = mkdtempSync(join(tmpdir(), "tf-desktop-gate-"));
    try {
      await test(gate);
    } finally {
      rmSync(gate, { recursive: true, force: true });
    }
  };
}

/** Le dossier du runner de deux profils, comme l'app les donne (`runnerHome`). */
const ADA = runnerHome(join("D:", "TaskForce", "accounts", "kc-ada"));
const BOB = runnerHome(join("D:", "TaskForce", "accounts", "kc-bob"));

/**
 * L'alerte telle que le runner du profil d'Ada l'écrit : le dossier de ce runner, et par fichier de réglages surveillé les
 * clés qui ont changé, avec l'empreinte de ce qu'elles valaient, jamais la valeur.
 */
const HOLD = {
  run: 42, issue: "WEB-12", rule: "runner:settings-changed", at: "2026-12-07T17:00:00Z", home: ADA,
  settings: {
    [join("C:", "Users", "ada", ".claude", "settings.json")]: {
      hooks: "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
      env: "sha256:5a943f7659fd5d10cfc53f87d4459aede22e762b9dafce3cfcef402042676ba4",
    },
  },
};
const AT = "2026-12-07T17:00:00.000Z";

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

  it("l'alerte qui tient : la mission et son issue, les noms des clés, ni valeurs ni empreintes", withGate((gate) => {
    writeFileSync(join(gate, "gate-hold.json"), JSON.stringify(HOLD));
    const view = readGateHold(gate, ADA);
    assert.deepEqual(view, { run: 42, issue: "WEB-12", at: AT, keys: ["env", "hooks"], policy: false });
    assert.doesNotMatch(JSON.stringify(view), /sha256/);
    writeFileSync(join(gate, "gate-hold.json"), JSON.stringify({ ...HOLD, settings: {}, policy: null }));
    assert.deepEqual(readGateHold(gate, ADA), { run: 42, issue: "WEB-12", at: AT, keys: [], policy: true });
  }));

  it("l'issue : une clé d'issue ou rien, jamais un autre texte", withGate((gate) => {
    for (const issue of [undefined, 12, "", "WEB-12 <b>now</b>", "x".repeat(41)]) {
      writeFileSync(join(gate, "gate-hold.json"), JSON.stringify({ ...HOLD, issue }));
      assert.equal(readGateHold(gate, ADA)?.issue, null, String(issue));
    }
    writeFileSync(join(gate, "gate-hold.json"), JSON.stringify({ ...HOLD, issue: "TF2-1042" }));
    assert.equal(readGateHold(gate, ADA)?.issue, "TF2-1042");
  }));

  it("le moment où elle a été posée : une date, ou rien", withGate((gate) => {
    for (const at of [undefined, 12, "", "yesterday"]) {
      writeFileSync(join(gate, "gate-hold.json"), JSON.stringify({ ...HOLD, at }));
      assert.equal(readGateHold(gate, ADA)?.at, null, String(at));
    }
  }));

  it("des réglages surveillés dans plusieurs fichiers : les noms de toutes leurs clés, une fois chacun", withGate((gate) => {
    const other = { [join("C:", "Users", "ada", ".claude-work", "settings.json")]: { hooks: null, permissions: null } };
    writeFileSync(join(gate, "gate-hold.json"), JSON.stringify({ ...HOLD, settings: { ...HOLD.settings, ...other } }));
    assert.deepEqual(readGateHold(gate, ADA)?.keys, ["env", "hooks", "permissions"]);
  }));

  it("une alerte posée par un runner d'avant, qui ne gardait pas le fichier (`user`) : la même vue", withGate((gate) => {
    const { settings, ...rest } = HOLD;
    writeFileSync(join(gate, "gate-hold.json"), JSON.stringify({ ...rest, user: Object.values(settings)[0] }));
    assert.deepEqual(readGateHold(gate, ADA), { run: 42, issue: "WEB-12", at: AT, keys: ["env", "hooks"], policy: false });
  }));

  it("pas d'alerte, ou un fichier qui ne se lit pas : rien", withGate((gate) => {
    assert.equal(readGateHold(gate, ADA), null);
    writeFileSync(join(gate, "gate-hold.json"), "{not json");
    assert.equal(readGateHold(gate, ADA), null);
    writeFileSync(join(gate, "gate-hold.json"), JSON.stringify({ settings: {} }));
    assert.equal(readGateHold(gate, ADA), null);
  }));

  it("accepter lance le runner avec --accept-settings, sous le Node d'Electron, avec ses deux dossiers", async () => {
    const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const ok = await acceptRunnerSettings(join("R", "runner", "dist", "index.js"), "H", "G", async (command, args, options) => {
      calls.push({ command, args, env: options.env });
      return { code: 0, output: "The alert from run #42 is lifted" };
    });
    assert.equal(ok, true);
    assert.equal(calls[0]?.command, process.execPath);
    assert.deepEqual(calls[0]?.args, [join("R", "runner", "dist", "index.js"), "--accept-settings"]);
    assert.equal(calls[0]?.env?.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(calls[0]?.env?.TASKFORCE_RUNNER_HOME, "H");
    assert.equal(calls[0]?.env?.TASKFORCE_GATE_HOME, "G");
    assert.equal(await acceptRunnerSettings("s", "H", "G", async () => ({ code: 1, output: "" })), false);
  });

  it("l'environnement de la commande : ni Electron ni un TaskForce d'ailleurs", () => {
    const env = runnerEnv("H", "G", {
      PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "0", TASKFORCE_RUNNER_CLIENT_SECRET: "x", taskforce_api_url: "y", TASKFORCE_GATE_HOME: "elsewhere",
    });
    assert.deepEqual(env, { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1", TASKFORCE_RUNNER_HOME: "H", TASKFORCE_GATE_HOME: "G" });
  });

  it("l'IPC : la page lit l'alerte, l'accepte, et l'alerte n'est plus là", withGate(async (gate) => {
    writeFileSync(join(gate, "gate-hold.json"), JSON.stringify(HOLD));
    const ipc = fakeIpc();
    const accepted: string[] = [];
    registerRunnerGate(ipc, gate, () => ADA, async (dir) => {
      accepted.push(dir);
      rmSync(join(gate, "gate-hold.json"), { force: true });
      return true;
    });
    assert.deepEqual(await ipc.invoke("desktop:runner-gate-hold"), { run: 42, issue: "WEB-12", at: AT, keys: ["env", "hooks"], policy: false });
    assert.deepEqual(await ipc.invoke("desktop:runner-accept-settings"), { ok: true, value: true });
    assert.deepEqual(accepted, [ADA]);
    assert.equal(await ipc.invoke("desktop:runner-gate-hold"), null);
  }));

  it("l'IPC : avant que l'app ait son dossier, ou quand la commande échoue, la page le sait", async () => {
    const ipc = fakeIpc();
    registerRunnerGate(ipc, "G", () => null, async () => true);
    assert.equal(await ipc.invoke("desktop:runner-gate-hold"), null);
    assert.equal(((await ipc.invoke("desktop:runner-accept-settings")) as { ok: boolean }).ok, false);
    const failing = fakeIpc();
    registerRunnerGate(failing, "G", () => "H", async () => { throw new Error("spawn failed"); });
    assert.equal(((await failing.invoke("desktop:runner-accept-settings")) as { ok: boolean }).ok, false);
  });
});

describe("F1 : l'alerte du compte de l'ordinateur, que voit chaque profil (R159, troisième tour de #571)", () => {
  it("son dossier : dans le dossier personnel, hors des profils ; TASKFORCE_GATE_HOME le change", () => {
    const home = join("C:", "Users", "ada");
    assert.equal(gateHome({}, home), join(home, ".taskforce-runner"));
    assert.equal(gateHome({ TASKFORCE_GATE_HOME: join("T", "gate") }, home), join("T", "gate"));
    assert.equal(gateHome({ TASKFORCE_GATE_HOME: "" }, home), join(home, ".taskforce-runner"), "an empty value is no folder");
  });

  it("posée par le runner d'Ada, le profil de Bob la voit, l'accepte, et elle tombe pour les deux", withGate(async (gate) => {
    writeFileSync(join(gate, "gate-hold.json"), JSON.stringify(HOLD));
    // Bob la voit, sans le numéro d'une mission de la base d'Ada ni la clé de son issue.
    const ipc = fakeIpc();
    const accepted: string[] = [];
    registerRunnerGate(ipc, gate, () => BOB, async (dir) => {
      accepted.push(dir);
      rmSync(join(gate, "gate-hold.json"), { force: true });
      return true;
    });
    assert.deepEqual(await ipc.invoke("desktop:runner-gate-hold"), { run: null, issue: null, at: AT, keys: ["env", "hooks"], policy: false });
    // Il l'accepte depuis son profil : la commande part avec le dossier de son runner, et l'alerte tombe pour les deux.
    assert.deepEqual(await ipc.invoke("desktop:runner-accept-settings"), { ok: true, value: true });
    assert.deepEqual(accepted, [BOB]);
    assert.equal(readGateHold(gate, BOB), null);
    assert.equal(readGateHold(gate, ADA), null);
  }));

  it("une alerte qui ne dit pas de quel runner elle vient est vue comme d'ailleurs", withGate((gate) => {
    const anonymous: Record<string, unknown> = { ...HOLD };
    delete anonymous.home;
    writeFileSync(join(gate, "gate-hold.json"), JSON.stringify(anonymous));
    assert.deepEqual(readGateHold(gate, ADA), { run: null, issue: null, at: AT, keys: ["env", "hooks"], policy: false });
  }));
});
