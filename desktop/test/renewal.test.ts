import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

// Avant les modules qui lisent `electron` : les réglages vont dans un dossier temporaire.
import { USER_DATA } from "./fake-electron";
import { ACCOUNT_SERVER } from "../src/account";
import { endedLicenseFile, licenseFile, refreshWithLicense, removeLicense } from "../src/license";
import { listOpening, type Profile } from "../src/profiles";
import { settings, type Account } from "../src/settings";

import {
  LicenseRenewal,
  NETWORK_CHECK_MS,
  RENEW_EVERY_MS,
  RETRY_MS,
  type RenewalOutcome,
  type Schedule,
} from "../src/renewal";

/** Un temps à la main : les minuteurs ne partent que quand l'essai avance l'heure. */
function fakeTime() {
  let now = 0;
  const pending: { at: number; run: () => void; cancelled: boolean }[] = [];
  const schedule: Schedule = (run, ms) => {
    const timer = { at: now + ms, run, cancelled: false };
    pending.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  async function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      const next = pending.filter((t) => !t.cancelled && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      next.cancelled = true;
      now = next.at;
      next.run();
      await settle();
    }
    now = end;
  }
  return { schedule, advance, settle };
}

/** Un service qui répond, au fil des appels, ce qu'on lui dit ; le dernier mot se répète. */
function service(...answers: RenewalOutcome[]) {
  let calls = 0;
  return {
    renew: async (): Promise<RenewalOutcome> => answers[Math.min(calls++, answers.length - 1)] ?? "offline",
    calls: () => calls,
  };
}

describe("the renewal of the license while the app runs", () => {
  it("renews a day after a renewal, then every day", async () => {
    const time = fakeTime();
    const online = service("renewed");
    new LicenseRenewal(online.renew, () => true, time.schedule).start("renewed");

    await time.advance(RENEW_EVERY_MS - 1);
    assert.equal(online.calls(), 0);
    await time.advance(1);
    assert.equal(online.calls(), 1);
    await time.advance(RENEW_EVERY_MS);
    assert.equal(online.calls(), 2);
  });

  it("after a failure offline, renews as soon as the network is back", async () => {
    const time = fakeTime();
    let network = false;
    const online = service("renewed");
    new LicenseRenewal(online.renew, () => network, time.schedule).start("offline");

    await time.advance(2 * 60 * 60 * 1000);
    assert.equal(online.calls(), 0);
    network = true;
    await time.advance(NETWORK_CHECK_MS);
    assert.equal(online.calls(), 1);
    // Renouvelée : la suivante vient un jour plus tard.
    await time.advance(RENEW_EVERY_MS - NETWORK_CHECK_MS);
    assert.equal(online.calls(), 1);
  });

  it("after a failure, renews at the next check once the network is back, well before the 15 minutes", async () => {
    const time = fakeTime();
    let network = false;
    const online = service("renewed");
    new LicenseRenewal(online.renew, () => network, time.schedule).start("offline");

    // Le réseau revient 5 minutes après l'échec : la relance des 15 minutes est loin, le retour du réseau suffit.
    await time.advance(5 * 60 * 1000);
    assert.equal(online.calls(), 0);
    network = true;
    await time.advance(NETWORK_CHECK_MS - 1);
    assert.equal(online.calls(), 0);
    await time.advance(1);
    assert.equal(online.calls(), 1);
  });

  it("with the network there but no answer from the service, tries again every 15 minutes", async () => {
    const time = fakeTime();
    const down = service("offline");
    new LicenseRenewal(down.renew, () => true, time.schedule).start("offline");

    await time.advance(RETRY_MS - NETWORK_CHECK_MS);
    assert.equal(down.calls(), 0);
    await time.advance(NETWORK_CHECK_MS);
    assert.equal(down.calls(), 1);
    await time.advance(RETRY_MS);
    assert.equal(down.calls(), 2);
  });

  it("renews at once when the computer wakes up, once for two wake-ups, and counts the day from there", async () => {
    const time = fakeTime();
    const online = service("renewed");
    const renewal = new LicenseRenewal(online.renew, () => true, time.schedule);
    renewal.start("renewed");
    await time.advance(RENEW_EVERY_MS / 2);

    await Promise.all([renewal.wake(), renewal.wake()]);
    await time.settle();
    assert.equal(online.calls(), 1);
    await time.advance(RENEW_EVERY_MS - 1);
    assert.equal(online.calls(), 1);
    await time.advance(1);
    assert.equal(online.calls(), 2);
  });

  it("tells what a wake-up gave, and waits after a refusal for too many requests as after one offline", async () => {
    const time = fakeTime();
    const busy = service("limited", "renewed");
    const renewal = new LicenseRenewal(busy.renew, () => true, time.schedule);
    renewal.start("renewed");

    assert.equal(await renewal.wake(), "limited");
    // Ni tout de suite, ni dans un jour : le chemin d'un échec, 15 minutes.
    await time.advance(RETRY_MS - NETWORK_CHECK_MS);
    assert.equal(busy.calls(), 1);
    await time.advance(NETWORK_CHECK_MS);
    assert.equal(busy.calls(), 2);
    assert.equal(await renewal.wake(), "renewed");
    await renewal.stop();
    assert.equal(await renewal.wake(), "ended");
  });

  it("takes a renewal that throws for one made offline", async () => {
    const time = fakeTime();
    let calls = 0;
    const renew = async (): Promise<RenewalOutcome> => {
      calls++;
      if (calls === 1) throw new Error("socket hang up");
      return "renewed";
    };
    const renewal = new LicenseRenewal(renew, () => true, time.schedule);
    renewal.start("renewed");

    await time.advance(RENEW_EVERY_MS);
    assert.equal(calls, 1);
    await time.advance(RETRY_MS);
    assert.equal(calls, 2);
  });

  it("stops for good once the session has ended online", async () => {
    const time = fakeTime();
    const closed = service("ended");
    const renewal = new LicenseRenewal(closed.renew, () => true, time.schedule);
    renewal.start("renewed");

    await time.advance(RENEW_EVERY_MS);
    assert.equal(closed.calls(), 1);
    await time.advance(3 * RENEW_EVERY_MS);
    await renewal.wake();
    assert.equal(closed.calls(), 1);
  });

  it("stops on sign-out after the renewal in flight, which can then no longer write the license", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tf-renewal-sign-out-"));
    try {
      const file = licenseFile(dir);
      const time = fakeTime();
      let calls = 0;
      let answer: () => void = () => {};
      // La relecture du jour, partie : le service ne répond qu'après le début de la déconnexion.
      const renew = () =>
        new Promise<RenewalOutcome>((resolve) => {
          calls++;
          answer = () => {
            writeFileSync(file, '{"payload":"renewed"}');
            resolve("renewed");
          };
        });
      const renewal = new LicenseRenewal(renew, () => true, time.schedule);
      renewal.start("renewed");
      void renewal.wake();

      // La déconnexion (main.ts) : le renouvellement s'arrête, la licence s'efface une fois la relecture finie.
      const signOut = (async () => {
        await renewal.stop();
        removeLicense(file);
      })();
      await time.settle();
      answer();
      await signOut;

      assert.equal(existsSync(file), false);
      assert.equal(existsSync(endedLicenseFile(file)), false);
      await time.advance(3 * RENEW_EVERY_MS);
      await renewal.wake();
      assert.equal(calls, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts with the read at launch, which signing out waits for too: the license is not written once erased", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tf-renewal-launch-"));
    try {
      const file = licenseFile(dir);
      writeFileSync(file, '{"payload":"kept"}');
      const time = fakeTime();
      let calls = 0;
      let answer: () => void = () => {};
      // La relecture du lancement, sur un réseau lent : le service ne répond qu'après le début de la déconnexion.
      const renew = () =>
        new Promise<RenewalOutcome>((resolve) => {
          calls++;
          answer = () => {
            writeFileSync(file, '{"payload":"renewed"}');
            resolve("renewed");
          };
        });
      const renewal = new LicenseRenewal(renew, () => true, time.schedule);
      const launch = renewal.start();
      assert.equal(calls, 1);

      // La déconnexion (main.ts) : le renouvellement s'arrête, la licence s'efface une fois la relecture finie.
      const signOut = (async () => {
        await renewal.stop();
        removeLicense(file);
      })();
      await time.settle();
      answer();
      await signOut;
      await launch;

      assert.equal(existsSync(file), false);
      assert.equal(existsSync(endedLicenseFile(file)), false);
      await time.advance(3 * RENEW_EVERY_MS);
      await renewal.wake();
      assert.equal(calls, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does nothing more once stopped", async () => {
    const time = fakeTime();
    const online = service("renewed");
    const renewal = new LicenseRenewal(online.renew, () => true, time.schedule);
    renewal.start("offline");
    renewal.stop();

    await time.advance(3 * RENEW_EVERY_MS);
    await renewal.wake();
    assert.equal(online.calls(), 0);
  });
});

describe("the account read at launch, once the account leaves this work", () => {
  const ADA: Account = { issuer: ACCOUNT_SERVER, subject: "kc-ada", email: "ada@example.com", givenName: "Ada",
    familyName: "" };
  beforeEach(() => rmSync(USER_DATA, { recursive: true, force: true }));
  after(() => rmSync(USER_DATA, { recursive: true, force: true }));

  /**
   * La relecture du lancement comme main.ts la fait (`refreshAccount`) : le compte relu se range dans le profil ouvert.
   * Il répond quand l'essai le dit.
   */
  function launchRead() {
    let reads = 0;
    let answer: (account: Account) => void = () => {};
    const renew = async (): Promise<RenewalOutcome> => {
      const known = settings.account();
      if (!known) return "ended";
      const state = await refreshWithLicense(
        () => new Promise<Account>((resolve) => {
          reads++;
          answer = resolve;
        }),
        (fresh) => {
          if (fresh.subject === known.subject) settings.setAccount(fresh);
        },
        async () => "stored",
      );
      return state === "valid" ? "renewed" : state;
    };
    return { renew, reads: () => reads, answer: (account: Account) => answer(account) };
  }

  // Après la relecture : la déconnexion détache le compte, l'ouverture d'un autre travail ouvre en plus celui-là (main.ts).
  const leaving: [string, (other: Profile) => void][] = [
    ["signing out", () => settings.unlinkAccount()],
    ["opening another work", (other) => {
      settings.unlinkAccount();
      assert.equal(settings.openProfile(other.id)?.id, other.id);
    }],
  ];

  for (const [how, detach] of leaving) {
    it(`is not written back after ${how}: the work open then stays without it`, async () => {
      const notes = settings.startWithoutAccount("Notes");
      settings.signedIn(ADA, "tok-ada", "separate");
      const time = fakeTime();
      const read = launchRead();
      const renewal = new LicenseRenewal(read.renew, () => true, time.schedule);
      void renewal.start();
      await time.settle();
      assert.equal(read.reads(), 1);

      // Le compte ne répond qu'après le début du départ, qui attend la relecture avant de détacher le compte.
      const leave = (async () => {
        await renewal.stop();
        detach(notes);
      })();
      await time.settle();
      read.answer({ ...ADA, email: "ada@new.example.com" });
      await leave;
      await time.settle();

      assert.equal(settings.account(), undefined);
      assert.equal(settings.secret("kc-ada", "sessionToken"), undefined);
      // Le compte relu est allé au travail d'Ada, encore ouvert : il s'en souvient pour la prochaine connexion.
      const works = settings.profiles();
      assert.equal(works.find((work) => work.id === "kc-ada")?.account?.email, "ada@new.example.com");
      // Le travail fait sans compte s'ouvre toujours sans connexion.
      const other = works.find((work) => work.id === notes.id);
      assert.ok(other);
      assert.deepEqual(listOpening(other), { kind: "local", name: "Notes" });
    });
  }
});
