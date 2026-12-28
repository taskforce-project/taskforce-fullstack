import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";

import type { LinkedAccount } from "./profiles";

/**
 * Le travail d'une version d'avant le compte facultatif, quand personne n'était connecté : son dossier est sur le poste,
 * sous l'empreinte de l'identifiant de son compte, et aucun profil ne le porte. Comptes en ligne éteints, aucune
 * connexion ne peut le retrouver : l'app lit le compte dans la base du dossier, et le propose, après une confirmation qui
 * le nomme. Le compte lu ne sert que de lien (`Profile.account`) : jamais de compte connecté, de session ni de licence.
 *
 * Le nom du dossier ne prouve rien : qui peut écrire le dossier peut écrire la base et les réglages. Que l'identifiant
 * lu redonne le nom du dossier est un contrôle de cohérence, qui écarte un dossier abîmé et choisit le bon compte quand
 * la base en a plusieurs (une personne gardée par un import en a un aussi). Aucun ne correspond, ou plusieurs : le
 * dossier ne s'ouvre pas, et l'accueil comme les réglages disent où écrire.
 */

/** Le nom du dossier de données d'un identifiant de profil, comme `profileDataDir` (paths.ts). */
export function folderName(profileId: string): string {
  return createHash("sha256").update(profileId).digest("hex").slice(0, 24);
}

/** Les dossiers de données du poste qu'aucun profil connu ne porte, par ordre de nom. */
export function earlierFolders(root: string, profileIds: readonly string[]): string[] {
  const known = new Set(profileIds.map(folderName));
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[0-9a-f]{24}$/.test(entry.name) && !known.has(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Une personne de la base d'un dossier, telle que la table `users` la garde. */
export interface EarlierUser {
  keycloakId: string;
  email: string;
  displayName: string;
}

/** L'adresse d'une personne effacée (User.PURGED_DOMAIN du backend) : ce n'est plus un compte. */
const PURGED_DOMAIN = "@anonymized.invalid";

/** La requête lue par `postgres --single` : les colonnes, dans l'ordre que `readUsers` attend. */
export const USERS_QUERY = "SELECT keycloak_id, email, coalesce(display_name, '') AS display_name FROM users;\n";

/**
 * Les lignes que `postgres --single` écrit pour `USERS_QUERY` : chaque valeur sur sa ligne, `N: colonne = "valeur"`
 * suivi de son type, et `----` entre deux lignes. La description des colonnes, sans valeur, est sautée.
 */
export function readUsers(output: string): EarlierUser[] {
  const users: EarlierUser[] = [];
  let row: Record<string, string> = {};
  const flush = () => {
    if (typeof row.keycloak_id === "string" && typeof row.email === "string") {
      users.push({ keycloakId: row.keycloak_id, email: row.email, displayName: row.display_name ?? "" });
    }
    row = {};
  };
  for (const line of output.split(/\r?\n/)) {
    const value = /^\s*\d+: (keycloak_id|email|display_name) = "(.*)"\s+\(typeid = \d+/.exec(line);
    const [, column, text] = value ?? [];
    if (column !== undefined && text !== undefined) row[column] = text;
    else if (/^\s*----\s*$/.test(line)) flush();
  }
  flush();
  return users;
}

/**
 * Le compte du dossier : la seule personne de sa base, non effacée, dont l'identifiant redonne le nom du dossier.
 * `undefined` sinon. Le lien porte le service de comptes que l'app connaît, comme une connexion l'aurait écrit.
 */
export function accountOfFolder(folder: string, users: readonly EarlierUser[], issuer: string): LinkedAccount | undefined {
  const matching = users.filter((user) =>
    user.keycloakId !== "" && folderName(user.keycloakId) === folder && user.email.includes("@")
    && !user.email.toLowerCase().endsWith(PURGED_DOMAIN));
  const [user] = matching;
  if (matching.length !== 1 || !user) return undefined;
  return { issuer, subject: user.keycloakId, email: user.email, givenName: user.displayName, familyName: "" };
}

/** Un dossier d'une version d'avant, et son compte quand la lecture en a trouvé un sûr. */
export interface EarlierWork {
  folder: string;
  account?: LinkedAccount;
}

/**
 * Le travail d'avant de chaque dossier, lu un dossier après l'autre (une base à la fois) : seulement là où le poste
 * garde le mot de passe de la base, sous un identifiant qui redonne le nom du dossier, et où la base nomme ce seul
 * compte. Sans cela, ou si la lecture échoue, le dossier reste sans compte : il ne s'ouvre pas.
 */
export async function findEarlierWork(folders: readonly string[], options: {
  /** Les identifiants pour lesquels le poste garde le mot de passe d'une base. */
  withPassword: readonly string[];
  /** La sortie de `USERS_QUERY` sur la base du dossier, avec le mot de passe de l'identifiant donné. */
  query: (folder: string, subject: string) => Promise<string>;
  issuer: string;
}): Promise<EarlierWork[]> {
  const found: EarlierWork[] = [];
  for (const folder of folders) {
    const subject = options.withPassword.find((id) => folderName(id) === folder);
    const output = subject === undefined ? "" : await options.query(folder, subject).catch(() => "");
    const account = accountOfFolder(folder, readUsers(output), options.issuer);
    found.push(account && account.subject === subject ? { folder, account } : { folder });
  }
  return found;
}
