import { strict as assert } from "node:assert";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SessionEndedError } from "../src/account";
import {
  endedAtFile,
  endedLicenseFile,
  licenseFile,
  licenseKeys,
  opensWith,
  PRODUCTION_LICENSE_KEYS,
  removeLicense,
  renewLicense,
  sessionHash,
  storeLicense,
} from "../src/license";

const TYPE = "application/vnd.taskforce.license+json";

/** Une clé jetable, comme celle du service : la clé publique en DER, en base64, telle que l'app la porte. */
function serviceKey(): { privateKey: KeyObject; publicKey: string; keyId: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  return { privateKey, publicKey: der.toString("base64"), keyId: `sha256:${createHash("sha256").update(der).digest("hex")}` };
}

/** Une licence signée comme le service la signe (`LicenseEnvelope.sign`) : DSSE, en Ed25519. */
function signed(key: ReturnType<typeof serviceKey>, claims: Record<string, unknown>, keyId = key.keyId) {
  const body = Buffer.from(JSON.stringify(claims));
  const pae = Buffer.concat([Buffer.from(`DSSEv1 ${TYPE.length} ${TYPE} ${body.length} `), body]);
  return {
    payload: body.toString("base64"),
    payloadType: TYPE,
    signatures: [{ keyid: keyId, sig: sign(null, pae, key.privateKey).toString("base64") }],
  };
}

describe("the license of this computer", () => {
  const service = serviceKey();
  const other = serviceKey();
  let dir: string;
  let file: string;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "tf-license-"));
    file = licenseFile(join(dir, "profile"));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("is bound to the session of the computer by its SHA-256, as the service signs it", () => {
    assert.equal(sessionHash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("opens with the keys the app carries, which a development build only can replace", () => {
    const env = { TF_DESKTOP_LICENSE_KEYS: "MCowBQYDK2VwAyEA" };
    assert.equal(licenseKeys({}, false), PRODUCTION_LICENSE_KEYS);
    assert.equal(licenseKeys(env, false), "MCowBQYDK2VwAyEA");
    // L'app installée ne croit que ses clés, quoi que dise son environnement.
    assert.equal(licenseKeys(env, true), PRODUCTION_LICENSE_KEYS);
    assert.equal(licenseKeys({}, true), PRODUCTION_LICENSE_KEYS);
  });

  it("reads the keys separated by commas or spaces, as the local backend does", () => {
    const license = signed(service, { v: 1, plan: "TEAM" });
    for (const keys of [`${other.publicKey},${service.publicKey}`, `${other.publicKey} ${service.publicKey}`,
      `${other.publicKey},\n ${service.publicKey}`]) {
      assert.equal(opensWith(license, keys), true, JSON.stringify(keys));
    }
  });

  it("opens only when a key of the app signed it, under that key's id, and nothing changed since", () => {
    const license = signed(service, { v: 1, plan: "TRIAL" });
    const keys = `${other.publicKey},${service.publicKey}`;

    assert.equal(opensWith(license, keys), true);
    assert.equal(opensWith(license, other.publicKey), false);
    assert.equal(opensWith(license, ""), false);
    assert.equal(opensWith(signed(service, { v: 1 }, other.keyId), keys), false);
    assert.equal(opensWith({ ...license, payload: Buffer.from('{"v":1,"plan":"TEAM"}').toString("base64") }, keys), false);
    assert.equal(opensWith({ ...license, payloadType: "application/json" }, keys), false);
    assert.equal(opensWith({ ...license, payload: `${license.payload}!` }, keys), false);
    assert.equal(opensWith(signed(service, ["not", "a", "license"] as unknown as Record<string, unknown>), keys), false);
    assert.equal(opensWith(null, keys), false);
  });

  it("is kept in the profile's folder, and kept aside as a trace when the account has no active team any more", () => {
    const license = signed(service, { v: 1, plan: "TRIAL" });

    assert.equal(storeLicense(file, license, service.publicKey), "stored");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), license);
    assert.equal(existsSync(`${file}.tmp`), false);
    // Seule la personne le lit, hors Windows (qui n'a pas ces droits).
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

    // Le service ne la rend plus : elle devient la trace de l'offre, que le backend local lit pour le dire.
    const ended = endedLicenseFile(file);
    assert.equal(storeLicense(file, null, service.publicKey), "removed");
    assert.equal(existsSync(file), false);
    assert.deepEqual(JSON.parse(readFileSync(ended, "utf8")), license);
    // Une seconde réponse vide ne touche pas à la trace.
    assert.equal(storeLicense(file, null, service.publicKey), "removed");
    assert.deepEqual(JSON.parse(readFileSync(ended, "utf8")), license);

    // Une licence neuve efface la trace.
    assert.equal(storeLicense(file, signed(service, { v: 1, plan: "TEAM" }), service.publicKey), "stored");
    assert.equal(existsSync(ended), false);

    // Le compte se détache : la licence s'efface, et la trace d'une offre finie de même, par les fonctions de la coque.
    removeLicense(file);
    assert.equal(existsSync(file), false);
    assert.equal(storeLicense(file, license, service.publicKey), "stored");
    assert.equal(storeLicense(file, null, service.publicKey), "removed");
    assert.equal(existsSync(ended), true);
    removeLicense(file);
    assert.equal(existsSync(ended), false);
  });

  it("is not replaced by an answer that does not open with the app's keys", () => {
    const kept = signed(service, { v: 1, plan: "GRANTED" });
    storeLicense(file, kept, service.publicKey);

    assert.equal(storeLicense(file, signed(other, { v: 1, plan: "TEAM" }), service.publicKey), "refused");
    assert.equal(storeLicense(file, { license: "anything" }, service.publicKey), "refused");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), kept);
  });

  it("stays when the service does not answer, and says why; a closed session is told to the shell", async () => {
    const kept = signed(service, { v: 1, plan: "GRANTED" });
    storeLicense(file, kept, service.publicKey);
    const warnings: string[] = [];

    const outcome = await renewLicense(file, () => Promise.reject(new Error("answered 503")), service.publicKey, (w) =>
      warnings.push(w),
    );

    assert.equal(outcome, "unreachable");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), kept);
    assert.match(warnings[0], /answered 503/);
    await assert.rejects(renewLicense(file, () => Promise.reject(new SessionEndedError("ended")), service.publicKey), SessionEndedError);
    assert.equal(existsSync(file), true);
  });

  it("is renewed with the license the service gives, and a stored file that is not a license is replaced", async () => {
    writeFileSync(file, "not json");
    const fresh = signed(service, { v: 1, plan: "TRIAL" });

    assert.equal(await renewLicense(file, () => Promise.resolve({ license: fresh, ended: null }), service.publicKey),
      "stored");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), fresh);
  });

  it("keeps the end the service gives next to the trace, for a plan that renewed and then stopped", async () => {
    const renewing = signed(service, { v: 1, plan: "TEAM" });
    storeLicense(file, renewing, service.publicKey);
    const endedAt = endedAtFile(file);

    assert.equal(await renewLicense(file, () => Promise.resolve({ license: null, ended: "2027-01-31T00:00:00Z" }),
      service.publicKey), "removed");
    assert.deepEqual(JSON.parse(readFileSync(endedLicenseFile(file), "utf8")), renewing);
    assert.equal(readFileSync(endedAt, "utf8"), "2027-01-31T00:00:00Z");
    // Ce qui n'est pas un instant ne s'écrit pas ; sans trace, rien à dater.
    storeLicense(file, null, service.publicKey, "next week");
    assert.equal(readFileSync(endedAt, "utf8"), "2027-01-31T00:00:00Z");

    // Une licence neuve efface la date avec la trace ; le compte qui se détache aussi.
    storeLicense(file, renewing, service.publicKey);
    assert.equal(existsSync(endedAt), false);
    removeLicense(file);
    storeLicense(file, null, service.publicKey, "2027-01-31T00:00:00Z");
    assert.equal(existsSync(endedAt), false);
    storeLicense(file, renewing, service.publicKey);
    storeLicense(file, null, service.publicKey, "2027-01-31T00:00:00Z");
    removeLicense(file);
    assert.equal(existsSync(endedAt), false);
  });
});
