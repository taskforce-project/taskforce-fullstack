import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
 * virgules (la courante et la suivante, pour changer de clé sans casser les postes). Vide tant que l'exploitant n'a pas
 * tiré la clé du service (ops/cloud/README.md, « The license key ») : aucune licence ne s'ouvre, l'usage seul ne change
 * pas. `TF_DESKTOP_LICENSE_KEYS` les remplace en développement, comme `TF_DESKTOP_API_URL` le service de comptes.
 */
export const PRODUCTION_LICENSE_KEYS = "";

export function licenseKeys(env: NodeJS.ProcessEnv = process.env): string {
  return env.TF_DESKTOP_LICENSE_KEYS ?? PRODUCTION_LICENSE_KEYS;
}

/** L'empreinte de la session du poste, que la licence porte : copiée ailleurs, elle ne vaut pas (`LicenseIssuer.device`). */
export function sessionHash(sessionToken: string): string {
  return createHash("sha256").update(sessionToken, "utf8").digest("hex");
}

export const licenseFile = (dataDir: string): string => join(dataDir, LICENSE_FILE);

/**
 * Range la licence que le service vient de rendre, ou l'efface quand il n'en rend pas (le compte n'est dans aucune
 * organisation active). Écriture atomique : un fichier à moitié écrit ne s'ouvrirait pas.
 */
export function storeLicense(file: string, license: unknown): void {
  if (license === null || license === undefined || typeof license !== "object") {
    if (existsSync(file)) rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(license));
  renameSync(tmp, file);
}
