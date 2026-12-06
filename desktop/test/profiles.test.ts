import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  backendIdentity,
  isLocalProfile,
  linkAccount,
  linkedAccount,
  localAddress,
  localProfile,
  migrate,
  profileFor,
  readName,
  type Profile,
} from "../src/profiles";

const SERVICE = "https://api.taskforce-project.fr";
const ADA = {
  issuer: SERVICE,
  subject: "kc-ada",
  email: "ada@example.com",
  givenName: "Ada",
  familyName: "Lovelace",
};

describe("profiles", () => {
  it("starts a profile without an account, under a local id and the name given at the welcome", () => {
    const profile = localProfile("  Grace Hopper ");
    assert.match(profile.id, /^local-[0-9a-f-]{36}$/);
    assert.equal(profile.name, "Grace Hopper");
    assert.equal(profile.account, undefined);
    assert.equal(isLocalProfile(profile), true);
    assert.notEqual(localProfile("Grace").id, localProfile("Grace").id);
  });

  it("gives a profile without an account an address that never receives mail", () => {
    assert.equal(localAddress("local-1"), "local-1@local.invalid");
  });

  it("accepts a name of 1 to 60 characters, without control characters", () => {
    assert.equal(readName(" Ada "), "Ada");
    assert.equal(readName(""), null);
    assert.equal(readName("   "), null);
    assert.equal(readName("a".repeat(61)), null);
    assert.equal(readName("Ada\u0007"), null);
    assert.equal(readName(42), null);
  });

  it("keeps what it needs of an account to find it again", () => {
    assert.deepEqual(linkedAccount({ ...ADA, profile: { onboardingCompleted: true }, avatarUrl: null }), ADA);
  });

  describe("the profile a sign-in opens", () => {
    const local = { id: "local-1", name: "Ada" };
    const signedOut: Profile = { id: "kc-old", account: { ...ADA, subject: "kc-old" } };

    it("is the profile already linked to this account", () => {
      const mine: Profile = { id: "kc-ada", account: ADA };
      assert.equal(profileFor(ADA, [local, mine], local), mine);
    });

    it("is the profile linked to the same address when the account changed service", () => {
      assert.equal(profileFor({ ...ADA, email: "ADA@example.com" }, [local, signedOut], local), signedOut);
    });

    it("is the open profile when it never had an account: the work done without one goes to the account", () => {
      assert.equal(profileFor(ADA, [local], local), local);
    });

    it("is a new profile under the account's id otherwise, as before accounts were optional", () => {
      const other: Profile = { id: "kc-bob", account: { ...ADA, subject: "kc-bob", email: "bob@example.com" } };
      assert.deepEqual(profileFor(ADA, [other], other), { id: "kc-ada" });
      assert.deepEqual(profileFor(ADA, [], undefined), { id: "kc-ada" });
    });

    it("prefers the open profile when several share the address", () => {
      const twin: Profile = { id: "kc-twin", account: { ...ADA, subject: "kc-twin" } };
      assert.equal(profileFor(ADA, [twin, signedOut], signedOut), signedOut);
    });
  });

  it("links an account to a profile without changing where its work is kept", () => {
    const linked = linkAccount({ id: "local-1", name: "Ada" }, ADA);
    assert.equal(linked.id, "local-1");
    assert.equal(linked.name, "Ada");
    assert.deepEqual(linked.account, ADA);
  });

  describe("the identity the local backend receives", () => {
    it("is the account's while it is signed in, under the profile's id", () => {
      const identity = backendIdentity(linkAccount({ id: "local-1", name: "Ada" }, ADA), {
        ...ADA,
        profile: { onboardingCompleted: true },
      });
      assert.deepEqual(identity, {
        subject: "local-1",
        email: "ada@example.com",
        givenName: "Ada",
        familyName: "Lovelace",
        profile: { onboardingCompleted: true },
      });
    });

    it("stays the last account's after signing out: the person is the same", () => {
      const identity = backendIdentity({ id: "kc-ada", account: ADA }, undefined);
      assert.deepEqual(identity, {
        subject: "kc-ada",
        email: "ada@example.com",
        givenName: "Ada",
        familyName: "Lovelace",
      });
    });

    it("is the name given at the welcome and a local address for a profile that never had an account", () => {
      assert.deepEqual(backendIdentity({ id: "local-1", name: "Grace Hopper" }, undefined), {
        subject: "local-1",
        email: "local-1@local.invalid",
        givenName: "Grace Hopper",
        familyName: "",
      });
    });
  });

  describe("settings written before accounts were optional", () => {
    it("turn the signed-in account into the open profile, under its id: the work stays where it was", () => {
      const stored = { account: { ...ADA, profile: { onboardingCompleted: true } }, ai: {} };
      const migrated = migrate(stored);
      assert.equal(migrated.current, "kc-ada");
      assert.deepEqual(migrated.profiles, { "kc-ada": { id: "kc-ada", account: ADA } });
      assert.equal(migrated.account, stored.account);
      assert.equal(migrated.ai, stored.ai);
    });

    it("leave a computer where nobody is signed in without a profile", () => {
      assert.deepEqual(migrate({}), {});
    });

    it("are read once: new settings stay as they are", () => {
      const stored = { current: "local-1", profiles: { "local-1": { id: "local-1", name: "Ada" } } };
      assert.equal(migrate(stored), stored);
    });
  });
});
