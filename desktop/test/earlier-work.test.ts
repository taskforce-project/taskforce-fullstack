import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  accountOfFolder,
  earlierFolders,
  findEarlierWork,
  folderName,
  readUsers,
  USERS_QUERY,
  type EarlierUser,
} from "../src/earlier-work";

const ISSUER = "https://accounts.example.com";
const ADA = "6f1c2d3e-0000-4a5b-9c8d-ada000000001";
const GRACE = "6f1c2d3e-0000-4a5b-9c8d-grace0000002";

/** What `postgres --single` writes for `USERS_QUERY`: the column descriptions, then one block per row. */
function singleUserOutput(rows: [string, string, string][]): string {
  const description = "\t 1: keycloak_id\t(typeid = 1043, len = -1, typmod = 259, byval = f)\r\n"
    + "\t 2: email\t(typeid = 1043, len = -1, typmod = 259, byval = f)\r\n"
    + "\t 3: display_name\t(typeid = 1043, len = -1, typmod = -1, byval = f)\r\n\t----\r\n";
  const blocks = rows.map(([id, email, name]) =>
    `\t 1: keycloak_id = "${id}"\t(typeid = 1043, len = -1, typmod = 259, byval = f)\r\n`
    + `\t 2: email = "${email}"\t(typeid = 1043, len = -1, typmod = 259, byval = f)\r\n`
    + `\t 3: display_name = "${name}"\t(typeid = 1043, len = -1, typmod = -1, byval = f)\r\n\t----\r\n`);
  return `\r\nPostgreSQL stand-alone backend 18.4\r\nbackend> ${description}${blocks.join("")}backend> `
    + "2026-12-28 23:13:30.504 CET [65488] LOG:  checkpoint starting: shutdown immediate\r\n";
}

const user = (keycloakId: string, email: string, displayName = ""): EarlierUser => ({ keycloakId, email, displayName });

describe("earlier work: the folder of an account", () => {
  it("names a folder as the data folder of a profile does", () => {
    assert.equal(folderName(ADA), createHash("sha256").update(ADA).digest("hex").slice(0, 24));
    assert.match(folderName(ADA), /^[0-9a-f]{24}$/);
  });

  it("lists only the data folders that no profile of this computer has", () => {
    const root = mkdtempSync(join(tmpdir(), "tf-earlier-"));
    try {
      assert.deepEqual(earlierFolders(join(root, "missing"), []), []);
      for (const id of [ADA, GRACE]) mkdirSync(join(root, folderName(id)));
      mkdirSync(join(root, "not-a-folder-of-ours"));
      writeFileSync(join(root, "0123456789abcdef01234567"), "a file, not a folder");
      assert.deepEqual(earlierFolders(root, [ADA, "local-1"]), [folderName(GRACE)]);
      assert.deepEqual(earlierFolders(root, []), [folderName(ADA), folderName(GRACE)].sort());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("earlier work: the people of its database", () => {
  it("asks for the three columns it reads, in order", () => {
    assert.match(USERS_QUERY, /^SELECT keycloak_id, email, coalesce\(display_name, ''\) AS display_name FROM users;\n$/);
  });

  it("reads each row that single-user mode writes, and skips the column descriptions", () => {
    const output = singleUserOutput([[ADA, "ada@example.com", "Ada Lovelace"], [GRACE, "grace@example.com", ""]]);
    assert.deepEqual(readUsers(output), [
      user(ADA, "ada@example.com", "Ada Lovelace"),
      user(GRACE, "grace@example.com"),
    ]);
  });

  it("reads nothing from an empty or broken output", () => {
    assert.deepEqual(readUsers(""), []);
    assert.deepEqual(readUsers("FATAL:  database \"taskforce\" does not exist\r\n"), []);
    assert.deepEqual(readUsers(singleUserOutput([])), []);
  });
});

describe("earlier work: its account", () => {
  it("is the one person of the database whose identifier gives the name of the folder", () => {
    const users = [user(GRACE, "grace@example.com", "Grace Hopper"), user(ADA, "ada@example.com", "Ada Lovelace")];
    assert.deepEqual(accountOfFolder(folderName(ADA), users, ISSUER), {
      issuer: ISSUER, subject: ADA, email: "ada@example.com", givenName: "Ada Lovelace", familyName: "",
    });
  });

  it("is none when nobody matches the folder, when the match has no address, or when it was erased", () => {
    const folder = folderName(ADA);
    assert.equal(accountOfFolder(folder, [user(GRACE, "grace@example.com")], ISSUER), undefined);
    assert.equal(accountOfFolder(folder, [], ISSUER), undefined);
    assert.equal(accountOfFolder(folder, [user(ADA, "")], ISSUER), undefined);
    assert.equal(accountOfFolder(folder, [user(ADA, "deleted-1@anonymized.invalid")], ISSUER), undefined);
    assert.equal(accountOfFolder(folderName(""), [user("", "nobody@example.com")], ISSUER), undefined);
  });

  it("is none when the database names the folder's identifier twice", () => {
    const users = [user(ADA, "ada@example.com"), user(ADA, "ada.lovelace@example.com")];
    assert.equal(accountOfFolder(folderName(ADA), users, ISSUER), undefined);
  });
});

describe("earlier work: what the app finds on this computer", () => {
  const folders = [folderName(ADA), folderName(GRACE)].sort();

  it("opens a folder only with the password of its database and the account its database names", async () => {
    const asked: [string, string][] = [];
    const found = await findEarlierWork(folders, {
      withPassword: [ADA],
      query: async (folder, subject) => {
        asked.push([folder, subject]);
        return singleUserOutput([[GRACE, "grace@example.com", "Grace"], [ADA, "ada@example.com", "Ada"]]);
      },
      issuer: ISSUER,
    });
    // Only the database whose password this computer keeps is read.
    assert.deepEqual(asked, [[folderName(ADA), ADA]]);
    assert.deepEqual(found.find((work) => work.folder === folderName(ADA))?.account?.subject, ADA);
    assert.deepEqual(found.find((work) => work.folder === folderName(GRACE)), { folder: folderName(GRACE) });
  });

  it("keeps a folder closed when its database can't be read, or names another account", async () => {
    const failing = await findEarlierWork([folderName(ADA)], {
      withPassword: [ADA],
      query: () => Promise.reject(new Error("The database could not be read")),
      issuer: ISSUER,
    });
    assert.deepEqual(failing, [{ folder: folderName(ADA) }]);

    const other = await findEarlierWork([folderName(ADA)], {
      withPassword: [ADA],
      query: async () => singleUserOutput([[GRACE, "grace@example.com", "Grace"]]),
      issuer: ISSUER,
    });
    assert.deepEqual(other, [{ folder: folderName(ADA) }]);
  });

  it("reads one database at a time", async () => {
    let reading = 0;
    let most = 0;
    await findEarlierWork(folders, {
      withPassword: [ADA, GRACE],
      query: async () => {
        reading += 1;
        most = Math.max(most, reading);
        await new Promise((resolve) => setTimeout(resolve, 5));
        reading -= 1;
        return "";
      },
      issuer: ISSUER,
    });
    assert.equal(most, 1);
  });
});
