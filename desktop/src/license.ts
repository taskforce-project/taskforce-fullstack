import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { RateLimitedError, SessionEndedError, type LicenseAnswer } from "./account";
import type { Account } from "./settings";

/**
 * La licence d'une équipe, sur ce poste (le CEO, 06/12/2026 : l'app est gratuite pour une personne seule, une équipe
 * paie). Le service en ligne la signe pour la session du poste ; la coque la range dans le dossier du profil à chaque
 * relecture du compte, et le backend local l'ouvre sans réseau, avec les clés publiques que l'app porte
 * (`DesktopLicenseService`). Pur, sans Electron.
 */

/** Le fichier de la licence, dans le dossier de données du profil. */
export const LICENSE_FILE = "license.json";

/**
 * Les clés publiques du service qui signe les licences : SubjectPublicKeyInfo en DER, en base64, séparées par des
 * virgules ou des espaces (la courante et la suivante, pour changer de clé sans casser les postes). Vide tant que
 * l'exploitant n'a pas tiré la clé du service (ops/cloud/README.md, « The license key ») : aucune licence ne s'ouvre,
 * l'usage seul ne change pas.
 */
export const PRODUCTION_LICENSE_KEYS = "";

/**
 * Les clés que l'app croit. `TF_DESKTOP_LICENSE_KEYS` les remplace dans un build de développement seulement
 * (`!app.isPackaged`) : l'app installée ne croit que les clés qu'elle porte, quoi que dise son environnement. Une clé
 * fixée par une organisation (conception §3.5) viendra par un mécanisme à elle.
 */
export function licenseKeys(env: NodeJS.ProcessEnv, packaged: boolean): string {
  return (!packaged && env.TF_DESKTOP_LICENSE_KEYS) || PRODUCTION_LICENSE_KEYS;
}

/** L'empreinte de la session du poste, que la licence porte : copiée ailleurs, elle ne vaut pas (`LicenseIssuer.device`). */
export function sessionHash(sessionToken: string): string {
  return createHash("sha256").update(sessionToken, "utf8").digest("hex");
}

export const licenseFile = (dataDir: string): string => join(dataDir, LICENSE_FILE);

/**
 * La licence que le service ne rend plus, gardée à côté comme trace (`DesktopLicenseService.ENDED_FILE`) : l'app dit
 * que l'offre est finie, à sa date, ou que la personne n'est plus dans une offre d'équipe sur ce poste.
 */
export const ENDED_LICENSE_FILE = "license-ended.json";

export const endedLicenseFile = (file: string): string => join(dirname(file), ENDED_LICENSE_FILE);

/**
 * Quand l'offre de la trace a fini, d'après le service (`DesktopLicenseService.ENDED_AT_FILE`) : la trace d'un abonnement
 * qui se renouvelait n'a pas de fin à elle, et l'app dirait sinon que la personne n'est plus dans l'équipe.
 */
export const ENDED_AT_FILE = "license-ended-at.txt";

export const endedAtFile = (file: string): string => join(dirname(file), ENDED_AT_FILE);

/** Un instant comme le service les écrit : `2027-01-31T00:00:00Z`. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

/** Le type DSSE des licences (`LicenseEnvelope.PAYLOAD_TYPE`). */
const PAYLOAD_TYPE = "application/vnd.taskforce.license+json";

interface Envelope {
  payload: string;
  payloadType: string;
  signatures: { keyid: string; sig: string }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function isEnvelope(value: unknown): value is Envelope {
  return (
    isRecord(value) &&
    typeof value.payload === "string" &&
    typeof value.payloadType === "string" &&
    Array.isArray(value.signatures) &&
    value.signatures.every((s) => isRecord(s) && typeof s.keyid === "string" && typeof s.sig === "string")
  );
}

/** Du base64 strict, comme le décodeur de Java : un caractère étranger ne s'ignore pas. */
function base64(text: string): Buffer | null {
  return /^[A-Za-z0-9+/]*={0,2}$/.test(text) ? Buffer.from(text, "base64") : null;
}

/** Les clés de l'app et leur identifiant : `sha256:` et l'empreinte de la clé en DER (`EvidenceSeal.keyId`). */
function trustedKeys(keys: string): { id: string; key: KeyObject }[] {
  return keys
    .split(/[,\s]+/)
    .filter(Boolean)
    .flatMap((encoded) => {
      const der = base64(encoded);
      if (!der) return [];
      try {
        const key = createPublicKey({ key: der, format: "der", type: "spki" });
        if (key.asymmetricKeyType !== "ed25519") return [];
        return [{ id: `sha256:${createHash("sha256").update(der).digest("hex")}`, key }];
      } catch {
        return [];
      }
    });
}

function verifies(pae: Buffer, key: KeyObject, signature: Buffer): boolean {
  try {
    return verify(null, pae, key, signature);
  } catch {
    return false;
  }
}

/**
 * L'enveloppe s'ouvre-t-elle avec une clé de l'app ? La règle du backend local (`LicenseEnvelope.open`) : le type des
 * licences, une signature Ed25519 de l'encodage DSSE par une clé que l'app porte, sous son identifiant, et un corps
 * JSON.
 */
export function opensWith(envelope: unknown, keys: string): boolean {
  if (!isEnvelope(envelope) || envelope.payloadType !== PAYLOAD_TYPE) return false;
  const body = base64(envelope.payload);
  if (!body) return false;
  const pae = Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(PAYLOAD_TYPE)} ${PAYLOAD_TYPE} ${body.length} `), body]);
  const trusted = trustedKeys(keys);
  const signed = envelope.signatures.some(({ keyid, sig }) => {
    const signature = base64(sig);
    return signature !== null && trusted.some(({ id, key }) => id === keyid && verifies(pae, key, signature));
  });
  if (!signed) return false;
  try {
    const claims: unknown = JSON.parse(body.toString("utf8"));
    return isRecord(claims) && !Array.isArray(claims);
  } catch {
    return false;
  }
}

/**
 * Ce que la coque a fait de la réponse du service : la licence rangée, effacée (le compte n'est dans aucune équipe
 * active), refusée (elle ne s'ouvre pas avec les clés de l'app), ou le service injoignable.
 */
export type LicenseOutcome = "stored" | "removed" | "refused" | "unreachable";

/**
 * Range la licence que le service vient de rendre. Quand il n'en rend pas, celle que le poste avait devient la trace de
 * l'offre finie (elle remplace une trace plus ancienne, et une licence neuve l'efface), avec, à côté, la fin que le
 * service dit (`ended`) quand l'équipe a fini son offre. Une licence qui ne s'ouvre pas
 * avec les clés de l'app ne remplace pas celle qui est rangée : un service réglé avec une autre clé ne retire pas une
 * offre en cours. Écriture atomique : un fichier à moitié écrit ne s'ouvrirait pas. Seule la personne le lit (hors
 * Windows, qui n'a pas ces droits).
 */
export function storeLicense(file: string, license: unknown, keys: string, ended: string | null = null): LicenseOutcome {
  if (license === null || license === undefined) {
    if (existsSync(file)) renameSync(file, endedLicenseFile(file));
    if (ended !== null && INSTANT.test(ended) && existsSync(endedLicenseFile(file))) {
      writeFileSync(endedAtFile(file), ended, { mode: 0o600 });
    }
    return "removed";
  }
  if (!opensWith(license, keys)) return "refused";
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(license), { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  rmSync(endedLicenseFile(file), { force: true });
  rmSync(endedAtFile(file), { force: true });
  return "stored";
}

/** Le compte se détache du profil : sa licence et sa trace, liées à la session de ce poste, ne valent plus et s'effacent. */
export function removeLicense(file: string): void {
  rmSync(file, { force: true });
  rmSync(endedLicenseFile(file), { force: true });
  rmSync(endedAtFile(file), { force: true });
}

/**
 * Relit la licence du compte en ligne (`ask`, la route du service, cf. account.ts) et la range. Hors ligne, le service
 * indisponible (un service sans clé répond 503), ou une réponse illisible, la licence rangée reste : elle vaut 30 jours,
 * puis la grâce. Seule une session fermée remonte, pour que la coque détache le compte.
 */
export async function renewLicense(
  file: string,
  ask: () => Promise<LicenseAnswer>,
  keys: string,
  warn: (message: string) => void = () => {},
): Promise<LicenseOutcome> {
  let answer: LicenseAnswer;
  try {
    answer = await ask();
  } catch (error) {
    // Ni l'un ni l'autre ne dit le compte hors ligne : la relecture du compte les rend tels quels.
    if (error instanceof SessionEndedError || error instanceof RateLimitedError) throw error;
    warn(`License not renewed (offline): ${(error as Error).message}`);
    return "unreachable";
  }
  const outcome = storeLicense(file, answer.license, keys, answer.ended);
  if (outcome === "refused") warn("License not renewed: the service's answer does not open with the app's keys");
  return outcome;
}

/**
 * La relecture du compte et de sa licence, au lancement et à chaque renouvellement (`refreshAccount`, main.ts). `valid` :
 * le compte a répondu, et la licence est rangée, refusée, ou mise de côté par la réponse du service. `offline` : le compte
 * ou la licence n'ont pas répondu, ou pas lisiblement ; la licence gardée reste, et le renouvellement prend le chemin d'un
 * échec (le retour du réseau, le réveil du poste, 15 minutes), pas l'attente d'un jour. `limited` : le service a refusé
 * pour trop de demandes, comme hors ligne, la session et la licence gardées comprises. `ended` : la session est fermée
 * en ligne.
 */
export async function refreshWithLicense(
  readAccount: () => Promise<Account>,
  keepAccount: (account: Account) => void,
  renew: () => Promise<LicenseOutcome>,
  warn: (message: string) => void = () => {},
): Promise<"valid" | "ended" | "offline" | "limited"> {
  try {
    keepAccount(await readAccount());
    return (await renew()) === "unreachable" ? "offline" : "valid";
  } catch (error) {
    if (error instanceof SessionEndedError) return "ended";
    if (error instanceof RateLimitedError) {
      warn("Session or license not renewed: the service asked to wait, it will be read again later");
      return "limited";
    }
    warn(`Session not refreshed (offline): ${(error as Error).message}`);
    return "offline";
  }
}
