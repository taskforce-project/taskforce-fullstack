import { strict as assert } from "node:assert";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

// Avant les modules qui lisent `electron` : les réglages vont dans un dossier temporaire.
import { USER_DATA } from "./fake-electron";
import { ACCOUNT_SERVER } from "../src/account";
import type { LinkedAccount } from "../src/profiles";
import { settings, type Account } from "../src/settings";

const account = (who: string, subject = `kc-${who}`, email = `${who}@example.com`): Account => ({
  issuer: ACCOUNT_SERVER,
  subject,
  email,
  givenName: who[0].toUpperCase() + who.slice(1),
  familyName: "",
});
const ADA = account("ada");
const CAROL = account("carol");

/** Le travail d'Ada, puis celui de Carol, chacun relié à son compte, tous deux déconnectés : celui de Carol est ouvert. */
function twoSignedOutWorks(): void {
  settings.signedIn(ADA, "tok-ada");
  settings.unlinkAccount();
  settings.signedIn(CAROL, "tok-carol", "separate");
  settings.unlinkAccount();
}

describe("settings: opening another work of this computer, accounts off", () => {
  beforeEach(() => rmSync(USER_DATA, { recursive: true, force: true }));

  it("opens work linked to an account without signing in, and keeps the link of the work it leaves", () => {
    settings.signedIn(ADA, "tok-ada");
    settings.unlinkAccount();
    settings.signedIn(CAROL, "tok-carol", "separate");
    assert.equal(settings.profile()?.id, "kc-carol");

    const opened = settings.switchProfile("kc-ada");
    assert.equal(opened?.id, "kc-ada");
    assert.equal(settings.profile()?.id, "kc-ada");
    // The work keeps its link: its identity stays the account's.
    assert.equal(settings.profile()?.account?.email, "ada@example.com");
    // Carol's work keeps its link; its session is forgotten, as at a sign-out: it serves nothing while accounts are off.
    const carol = settings.profiles().find((profile) => profile.id === "kc-carol");
    assert.equal(carol?.account?.email, "carol@example.com");
    assert.equal(settings.secret("kc-carol", "sessionToken"), undefined);
    // Only the account connected to this computer goes: it was Carol's.
    assert.equal(settings.account(), undefined);
  });

  it("opens work without an account the same way, and nothing that is not on this computer", () => {
    const local = settings.startWithoutAccount("Bea");
    settings.signedIn(CAROL, "tok-carol", "separate");
    assert.equal(settings.switchProfile("nobody"), undefined);
    // Only a profile of this computer, not a name every object answers to.
    assert.equal(settings.switchProfile("constructor"), undefined);
    assert.equal(settings.switchProfile("__proto__"), undefined);
    assert.equal(settings.switchProfile("kc-carol"), undefined);
    assert.equal(settings.profile()?.id, "kc-carol");
    assert.equal(settings.switchProfile(local.id)?.name, "Bea");
    assert.equal(settings.profile()?.id, local.id);
  });
});

describe("settings: opening another work of this computer with an account", () => {
  beforeEach(() => rmSync(USER_DATA, { recursive: true, force: true }));
  after(() => rmSync(USER_DATA, { recursive: true, force: true }));

  it("refuses work linked to another account, and changes nothing", () => {
    twoSignedOutWorks();
    const profiles = settings.profiles();
    assert.equal(settings.profile()?.id, "kc-carol");

    // R159, third look at #568: the guard lives where the link is written, not only in the shell's handler.
    assert.equal(settings.openWithAccount("kc-ada", CAROL, "tok-carol-2"), undefined);
    assert.equal(settings.profile()?.id, "kc-carol");
    assert.equal(settings.account(), undefined);
    assert.equal(settings.secret("kc-ada", "sessionToken"), undefined);
    assert.deepEqual(settings.profiles(), profiles);
  });

  it("opens it with its own account, or with the same address on an account service the app knows", () => {
    twoSignedOutWorks();
    assert.equal(settings.openWithAccount("kc-ada", ADA, "tok-ada-2")?.id, "kc-ada");
    assert.equal(settings.profile()?.id, "kc-ada");
    assert.equal(settings.account()?.email, "ada@example.com");
    assert.equal(settings.secret("kc-ada", "sessionToken"), "tok-ada-2");

    settings.unlinkAccount();
    assert.equal(settings.openWithAccount("kc-ada", { ...ADA, subject: "kc-ada-2" }, "tok-ada-3")?.id, "kc-ada");
    assert.equal(settings.secret("kc-ada", "sessionToken"), "tok-ada-3");
  });
});

describe("settings: the work of an earlier version, accounts off", () => {
  beforeEach(() => rmSync(USER_DATA, { recursive: true, force: true }));
  after(() => rmSync(USER_DATA, { recursive: true, force: true }));

  const sealed = (text: string) => Buffer.from(`test:${text}`, "utf8").toString("base64");
  /** Settings an earlier version left with nobody signed in: secrets kept under the account's identifier, no profile. */
  function earlierSettings(secrets: Record<string, Record<string, string>>): void {
    mkdirSync(USER_DATA, { recursive: true });
    writeFileSync(join(USER_DATA, "settings.json"), JSON.stringify({ secrets }));
  }
  const READ: LinkedAccount = { issuer: ACCOUNT_SERVER, subject: "kc-ada", email: "ada@example.com", givenName: "Ada", familyName: "" };

  it("knows which identifiers keep the password of a database", () => {
    earlierSettings({
      "kc-ada": { databasePassword: sealed("pw-ada"), encryptionKey: sealed("key-ada") },
      "kc-bob": { encryptionKey: sealed("key-bob") },
      "kc-eve": { databasePassword: "not sealed by this computer" },
    });
    assert.deepEqual(settings.withDatabasePassword(), ["kc-ada"]);
  });

  it("becomes a profile linked to the account read, with no account connected and no session", () => {
    earlierSettings({ "kc-ada": { databasePassword: sealed("pw-ada"), sessionToken: sealed("old-session") } });
    assert.equal(settings.profile(), undefined);

    const added = settings.addEarlierWork(READ);
    assert.deepEqual(added, { id: "kc-ada", account: READ });
    // Added, not opened yet: the shell opens it once the person confirmed.
    assert.equal(settings.profile(), undefined);
    assert.equal(settings.switchProfile("kc-ada")?.id, "kc-ada");
    assert.equal(settings.profile()?.account?.email, "ada@example.com");
    assert.equal(settings.account(), undefined);
    // Its database keeps its password; a session left there is forgotten.
    assert.equal(settings.secret("kc-ada", "databasePassword"), "pw-ada");
    assert.equal(settings.secret("kc-ada", "sessionToken"), undefined);
  });

  it("never replaces a profile that this computer already has", () => {
    settings.signedIn(ADA, "tok-ada");
    settings.unlinkAccount();
    const before = settings.profiles();
    assert.equal(settings.addEarlierWork({ ...READ, email: "someone@example.com" }), undefined);
    assert.deepEqual(settings.profiles(), before);
  });
});
