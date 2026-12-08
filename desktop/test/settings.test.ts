import { strict as assert } from "node:assert";
import { rmSync } from "node:fs";
import { after, beforeEach, describe, it } from "node:test";

// Avant les modules qui lisent `electron` : les réglages vont dans un dossier temporaire.
import { USER_DATA } from "./fake-electron";
import { ACCOUNT_SERVER } from "../src/account";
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
