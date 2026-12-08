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
  listOpening,
  needsAnswer,
  opensWith,
  profileName,
  profileSummary,
  readName,
  signInMatch,
  signInProfile,
  signInQuestion,
  touched,
  withoutAccount,
  type LinkedAccount,
  type Profile,
  type SignInAnswer,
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

  describe("what a sign-in finds on the computer", () => {
    const local: Profile = { id: "local-1", name: "Ada" };
    const signedOut: Profile = { id: "kc-old", account: { ...ADA, subject: "kc-old" }, lastOpened: "2026-12-01T09:00:00.000Z" };
    const known = { servers: [SERVICE], hasFolder: () => false };

    it("is the profile already linked to this account, without asking", () => {
      const mine: Profile = { id: "kc-ada", account: ADA };
      const match = signInMatch(ADA, [local, mine], local, known);
      assert.deepEqual(match, { kind: "linked", profile: mine });
      assert.equal(needsAnswer(match), false);
    });

    it("is the folder this account left on the computer before accounts were optional, before the work done without one", () => {
      const onDisk = { servers: [SERVICE], hasFolder: (id: string) => id === "kc-ada" };
      const match = signInMatch(ADA, [local], local, onDisk);
      assert.deepEqual(match, { kind: "folder", profile: { id: "kc-ada" } });
      assert.equal(needsAnswer(match), false);
      // Rangé sous l'identifiant du compte, relié depuis à un autre identifiant de la même personne (M1).
      const kept: Profile = { id: "kc-ada", account: { ...ADA, subject: "kc-ada-new" }, lastOpened: "2026-11-30T08:00:00.000Z" };
      assert.deepEqual(signInMatch(ADA, [local, kept], local, known), { kind: "folder", profile: kept });
    });

    it("asks before opening the work under the account's id once another person linked it to theirs", () => {
      // Ada continued without her account; Bob signed in on that work, linked it to his account, then signed out
      // (R159, third look at #568): the work is his now, and Ada's sign-in never takes it without a word.
      const takenOver: Profile = {
        id: "kc-ada",
        name: "Ada Lovelace",
        account: { ...ADA, subject: "kc-bob", email: "bob@example.com", givenName: "Bob", familyName: "" },
      };
      const match = signInMatch(ADA, [takenOver], takenOver, known);
      assert.deepEqual(match, { kind: "other-account", profile: takenOver });
      assert.ok(needsAnswer(match));
      assert.equal(signInQuestion(match, ADA).workEmail, "bob@example.com");
      assert.match(signInProfile(match, ADA, "separate", [takenOver]).id, /^account-/);
      assert.match(signInProfile(match, ADA, "link", [takenOver]).id, /^account-/);
      // The same person under a new id, or under the same id on another account service, still finds it.
      const renamed: Profile = { ...takenOver, account: { ...ADA, subject: "kc-ada-2" } };
      assert.equal(signInMatch(ADA, [renamed], renamed, known).kind, "folder");
      const moved: Profile = { ...takenOver, account: { ...ADA, issuer: "http://localhost:8080", email: "ada@old.example.com" } };
      assert.equal(signInMatch(ADA, [moved], moved, known).kind, "folder");
    });

    it("asks before linking the work done without an account under the account's id, after continuing without it", () => {
      const detached = withoutAccount({ id: "kc-ada", account: ADA });
      const match = signInMatch(ADA, [detached], detached, known);
      assert.deepEqual(match, { kind: "unlinked", profile: detached });
      assert.equal(needsAnswer(match), true);
    });

    it("asks before linking the work of the same address: the address may have changed hands", () => {
      const match = signInMatch({ ...ADA, email: "ADA@example.com" }, [local, signedOut], local, known);
      assert.deepEqual(match, { kind: "same-email", profile: signedOut });
      assert.equal(needsAnswer(match), true);
    });

    it("matches an address only on an account service the app knows", () => {
      const elsewhere: Profile = { id: "kc-dev", account: { ...ADA, issuer: "http://localhost:8080", subject: "kc-dev" } };
      assert.equal(signInMatch(ADA, [elsewhere], elsewhere, known).kind, "other-account");
      assert.equal(signInMatch(ADA, [elsewhere], undefined, known).kind, "new");
    });

    it("asks before linking the open profile's work done without an account, naming it", () => {
      const match = signInMatch(ADA, [local], local, known);
      assert.deepEqual(match, { kind: "unlinked", profile: local });
      assert.equal(needsAnswer(match), true);
    });

    it("asks before opening a separate space when the open profile is linked to another account", () => {
      const bob: Profile = { id: "kc-bob", account: { ...ADA, subject: "kc-bob", email: "bob@example.com" } };
      const match = signInMatch(ADA, [bob], bob, known);
      assert.deepEqual(match, { kind: "other-account", profile: bob });
      assert.equal(needsAnswer(match), true);
    });

    it("is a new profile under the account's id on a computer without work", () => {
      assert.deepEqual(signInMatch(ADA, [], undefined, known), { kind: "new", profile: { id: "kc-ada" } });
    });

    it("prefers the open profile when several share the address", () => {
      const twin: Profile = { id: "kc-twin", account: { ...ADA, subject: "kc-twin" } };
      assert.equal(signInMatch(ADA, [twin, signedOut], signedOut, known).profile, signedOut);
    });
  });

  describe("the profile a sign-in opens", () => {
    const local: Profile = { id: "local-1", name: "Ada" };
    const bob: Profile = { id: "kc-bob", account: { ...ADA, subject: "kc-bob", email: "bob@example.com" } };

    it("is the work found when the person links it", () => {
      assert.equal(signInProfile({ kind: "unlinked", profile: local }, ADA, "link"), local);
      assert.equal(signInProfile({ kind: "same-email", profile: bob }, ADA, "link"), bob);
    });

    it("is a separate space when the person keeps the work apart, or does not answer", () => {
      assert.deepEqual(signInProfile({ kind: "unlinked", profile: local }, ADA, "separate"), { id: "kc-ada" });
      assert.deepEqual(signInProfile({ kind: "unlinked", profile: local }, ADA), { id: "kc-ada" });
    });

    it("is a separate space under a new id when the account's id already keeps other work", () => {
      const detached: Profile = { id: "kc-ada", name: "Ada Lovelace" };
      const apart = signInProfile({ kind: "unlinked", profile: detached }, ADA, "separate", [detached]);
      assert.match(apart.id, /^account-[0-9a-f-]{36}$/);
      assert.deepEqual(signInProfile({ kind: "other-account", profile: local }, ADA, "separate", [local, detached]).id.startsWith("account-"), true);
    });

    it("never links the work of another account", () => {
      assert.deepEqual(signInProfile({ kind: "other-account", profile: bob }, ADA, "link"), { id: "kc-ada" });
    });

    it("is the one found when nothing needs an answer", () => {
      const mine: Profile = { id: "kc-ada", account: ADA };
      assert.equal(signInProfile({ kind: "linked", profile: mine }, ADA, "separate"), mine);
    });

    it("tells the person whose work was found", () => {
      const found: Profile = { ...bob, lastOpened: "2026-12-01T09:00:00.000Z" };
      assert.deepEqual(signInQuestion({ kind: "other-account", profile: found }, ADA), {
        kind: "other-account",
        email: "ada@example.com",
        workName: "Ada Lovelace",
        workEmail: "bob@example.com",
        lastOpened: "2026-12-01T09:00:00.000Z",
      });
      assert.deepEqual(signInQuestion({ kind: "unlinked", profile: local }, ADA), {
        kind: "unlinked",
        email: "ada@example.com",
        workName: "Ada",
        workEmail: "",
        lastOpened: "",
      });
    });
  });

  // La sonde de R159 (B1) : deux personnes sur un même compte Windows, l'une sans compte, l'autre avec.
  it("keeps the work started without an account by one person apart from another person's account", () => {
    const BOB: LinkedAccount = { issuer: SERVICE, subject: "kc-bob", email: "bob@example.com", givenName: "Bob", familyName: "" };
    const ALICE: LinkedAccount = { issuer: SERVICE, subject: "kc-alice", email: "alice@example.com", givenName: "Alice", familyName: "" };
    const known = { servers: [SERVICE], hasFolder: () => false };
    let profiles: Record<string, Profile> = {};
    let current = "";
    const signIn = (account: LinkedAccount, answer: SignInAnswer) => {
      const match = signInMatch(account, Object.values(profiles), profiles[current], known);
      const profile = linkAccount(signInProfile(match, account, answer), account);
      profiles = { ...profiles, [profile.id]: profile };
      current = profile.id;
      return match;
    };

    const alice = localProfile("Alice");
    profiles = { [alice.id]: alice };
    current = alice.id;

    const asked = signIn(BOB, "separate");
    assert.equal(asked.kind, "unlinked");
    assert.equal(profileName(asked.profile), "Alice");
    assert.equal(current, "kc-bob");
    assert.deepEqual(profiles[alice.id], alice);

    current = alice.id;
    assert.equal(signIn(ALICE, "link").kind, "unlinked");
    assert.equal(current, alice.id);
    assert.deepEqual(profiles[alice.id]?.account, ALICE);
    assert.equal(profiles["kc-bob"]?.account, BOB);
  });

  describe("opening other work of the computer from the settings (R159, second round)", () => {
    const CAROL: LinkedAccount = { issuer: SERVICE, subject: "kc-carol", email: "carol@example.com", givenName: "Carol", familyName: "" };
    const ada: Profile = { id: "kc-ada", account: ADA };

    it("asks for the account of work linked to one, never takes its identity without it", () => {
      assert.deepEqual(listOpening(ada), { kind: "sign-in", email: "ada@example.com" });
      // Carol, signed in on her own work, cannot open Ada's: only Ada's account opens it.
      assert.equal(opensWith(ada, CAROL, [SERVICE]), false);
      assert.equal(opensWith(ada, ADA, [SERVICE]), true);
    });

    it("accepts the same address on a known account service, whose directory may have been rebuilt", () => {
      assert.equal(opensWith(ada, { ...ADA, subject: "kc-ada-2", email: "ADA@example.com" }, [SERVICE]), true);
      assert.equal(opensWith(ada, { ...ADA, subject: "kc-ada-2" }, ["http://localhost:8080"]), false);
    });

    it("opens work without an account under its own local name", () => {
      const alice: Profile = { id: "local-1", name: "Alice" };
      assert.deepEqual(listOpening(alice), { kind: "local", name: "Alice" });
      assert.equal(opensWith(alice, ADA, [SERVICE]), false);
      assert.deepEqual(backendIdentity(alice, undefined), { subject: "local-1", email: "local-1@local.invalid", givenName: "Alice", familyName: "" });
    });
  });

  it("names a profile by the name given at the welcome, else by its account", () => {
    assert.equal(profileName({ id: "local-1", name: " Grace " }), "Grace");
    assert.equal(profileName({ id: "kc-ada", account: ADA }), "Ada Lovelace");
    assert.equal(profileName({ id: "kc-ada", account: { ...ADA, givenName: "", familyName: "" } }), "ada@example.com");
    assert.equal(profileName({ id: "kc-ada" }), "");
  });

  it("shows a profile of the computer by its name, its account's address and when it was last opened", () => {
    assert.deepEqual(profileSummary({ id: "kc-ada", account: ADA, lastOpened: "2026-12-07T10:00:00.000Z" }), {
      id: "kc-ada",
      name: "Ada Lovelace",
      email: "ada@example.com",
      lastOpened: "2026-12-07T10:00:00.000Z",
      needsSignIn: true,
    });
    assert.deepEqual(profileSummary({ id: "local-1", name: "Grace" }), {
      id: "local-1",
      name: "Grace",
      email: "",
      lastOpened: "",
      needsSignIn: false,
    });
  });

  it("notes when a profile was last opened", () => {
    assert.deepEqual(touched({ id: "local-1", name: "Ada" }, new Date("2026-12-07T10:00:00Z")), {
      id: "local-1",
      name: "Ada",
      lastOpened: "2026-12-07T10:00:00.000Z",
    });
  });

  it("drops the account of a profile that continues without it, and keeps the person's name", () => {
    assert.deepEqual(withoutAccount({ id: "kc-ada", account: ADA, lastOpened: "2026-12-07T10:00:00.000Z" }), {
      id: "kc-ada",
      name: "Ada Lovelace",
      lastOpened: "2026-12-07T10:00:00.000Z",
    });
    assert.deepEqual(withoutAccount({ id: "kc-x", account: { ...ADA, givenName: "", familyName: "", email: "" } }), { id: "kc-x" });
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
