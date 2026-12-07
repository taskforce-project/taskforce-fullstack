import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { licenseFile, licenseKeys, PRODUCTION_LICENSE_KEYS, sessionHash, storeLicense } from "../src/license";

describe("the license of this computer", () => {
  it("is bound to the session of the computer by its SHA-256, as the service signs it", () => {
    assert.equal(sessionHash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("opens with the keys the app carries, which development can replace", () => {
    assert.equal(licenseKeys({}), PRODUCTION_LICENSE_KEYS);
    assert.equal(licenseKeys({ TF_DESKTOP_LICENSE_KEYS: "MCowBQYDK2VwAyEA" }), "MCowBQYDK2VwAyEA");
  });

  it("is kept in the profile's folder, and removed when the account has no active team", () => {
    const dir = mkdtempSync(join(tmpdir(), "tf-license-"));
    try {
      const file = licenseFile(join(dir, "profile"));
      const envelope = { payload: "e30=", payloadType: "application/vnd.taskforce.license+json", signatures: [] };

      storeLicense(file, envelope);
      assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), envelope);
      assert.equal(existsSync(`${file}.tmp`), false);

      storeLicense(file, null);
      assert.equal(existsSync(file), false);
      storeLicense(file, null);
      assert.equal(existsSync(file), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
