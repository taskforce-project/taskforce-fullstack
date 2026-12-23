import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { signOutOnce, type SignOutSteps } from "../src/sign-out";

/** Une attente que l'essai termine à la main. */
function pending() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Les étapes de la déconnexion, qui notent ce qu'elles font ; la relecture et la révocation attendent l'essai. */
function steps(restart: () => Promise<void> = async () => {}, forget: () => void = () => {}) {
  const done: string[] = [];
  const read = pending();
  const revocation = pending();
  const given: SignOutSteps = {
    show: async () => void done.push("show"),
    stopRenewal: () => {
      done.push("stop renewal");
      return read.promise;
    },
    revoke: () => {
      done.push("revoke");
      return revocation.promise;
    },
    forget: () => {
      done.push("forget");
      forget();
    },
    restart: () => {
      done.push("restart");
      return restart();
    },
    failed: (error) => void done.push(`failed: ${error.message}`),
  };
  return { done, read, revocation, given };
}

describe("signing out", () => {
  it("says it on the shell's screen before it waits for the session and the license read in progress", async () => {
    const { done, read, revocation, given } = steps();

    const signingOut = signOutOnce(given)();
    await settle();
    assert.deepEqual(done, ["stop renewal", "show", "revoke"]);

    revocation.resolve();
    await settle();
    // La relecture en cours finit d'abord : la licence ne s'efface qu'après elle.
    assert.deepEqual(done, ["stop renewal", "show", "revoke"]);

    read.resolve();
    await signingOut;
    assert.deepEqual(done, ["stop renewal", "show", "revoke", "forget", "restart"]);
  });

  it("a second press while it runs joins it: the session is revoked once, the app restarts once", async () => {
    const { done, read, revocation, given } = steps();
    const signOut = signOutOnce(given);

    const first = signOut();
    await settle();
    const second = signOut();
    assert.equal(second, first);

    revocation.resolve();
    read.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(done, ["stop renewal", "show", "revoke", "forget", "restart"]);
  });

  // L'écran a pris la place de la fenêtre, déjà fermée : sans lui, plus rien ne restait à appuyer.
  const refused = () => {
    throw new Error("EPERM: operation not permitted");
  };
  const relaunchFailed = async () => {
    throw new Error("relaunch failed");
  };
  for (const [label, failing, expected] of [
    ["erasing the license or the account", () => steps(async () => {}, refused),
      ["stop renewal", "show", "revoke", "forget", "failed: EPERM: operation not permitted"]],
    ["restarting the app", () => steps(relaunchFailed),
      ["stop renewal", "show", "revoke", "forget", "restart", "failed: relaunch failed"]],
  ] as const) {
    it(`says on its screen that it failed when ${label} fails, with what to do`, async () => {
      const { done, read, revocation, given } = failing();
      revocation.resolve();
      read.resolve();

      await assert.rejects(signOutOnce(given)());

      assert.deepEqual(done, expected);
    });
  }

  it("says nothing of a failure when it signs out", async () => {
    const { done, read, revocation, given } = steps();
    revocation.resolve();
    read.resolve();

    await signOutOnce(given)();

    assert.equal(done.some((step) => step.startsWith("failed")), false);
  });

  it("after a sign-out that failed, the next press signs out again", async () => {
    let restarts = 0;
    const { done, read, revocation, given } = steps(async () => {
      restarts++;
      if (restarts === 1) throw new Error("relaunch failed");
    });
    const signOut = signOutOnce(given);
    revocation.resolve();
    read.resolve();

    await assert.rejects(signOut(), /relaunch failed/);
    await signOut();

    assert.equal(restarts, 2);
    assert.equal(done.filter((step) => step === "revoke").length, 2);
  });
});
