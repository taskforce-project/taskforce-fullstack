import { app, safeStorage } from "electron";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { KNOWN_ACCOUNT_SERVERS } from "./account";
import { DEFAULT_AI_SETTINGS, keySlot, type AiSettings } from "./ai";
import { profileDataDir } from "./paths";
import {
  linkAccount,
  linkedAccount,
  localProfile,
  migrate,
  opensWith,
  signInMatch,
  signInProfile,
  touched,
  withoutAccount,
  type LinkedAccount,
  type Profile,
  type ProfileSettings,
  type SignInAnswer,
  type SignInMatch,
} from "./profiles";

/** Compte TaskForce connecté, tel que l'API du compte le rend à la connexion. */
export interface Account {
  /** Service de comptes qui l'a connecté : un compte d'un autre service (développement, nouvelle adresse) se détache. */
  issuer: string;
  subject: string;
  email: string;
  givenName: string;
  familyName: string;
  /**
   * Réglages du compte en ligne (rôle, profil de compétences, préférences de notification, onboarding fait), rendus
   * par l'API à la connexion et à chaque lancement : l'app les reprend une fois par poste, là où elle n'a pas encore
   * les siens.
   */
  profile?: Record<string, unknown>;
  /**
   * Photo de profil du compte en ligne (chemin de l'API ou adresse du fournisseur de connexion), que l'app reprend une
   * fois par poste ; `null` sans photo, absente pour un compte gardé par une version qui ne la lisait pas.
   */
  avatarUrl?: string | null;
}

/** Secrets d'un profil sur ce poste, chiffrés par le système (DPAPI, Trousseau, libsecret). */
interface AccountSecrets {
  /** Jeton de session de l'app (`tfa_`), ouvert par la connexion dans la webapp et prolongé à chaque lancement. */
  sessionToken?: string;
  /** Ancienne session Keycloak (avant la connexion par la webapp) : plus lue, effacée à la déconnexion. */
  refreshToken?: string;
  /** Mot de passe de la base embarquée du compte. */
  databasePassword?: string;
  /** Clé de chiffrement des jetons et clés en base (`TF_ENCRYPTION_KEY`). */
  encryptionKey?: string;
  /** Clé de l'API d'IA choisie par la personne (fournisseur compatible OpenAI). */
  aiApiKey?: string;
  /** Clé de l'API d'Anthropic : à part, pour qu'une clé ne parte jamais chez un autre fournisseur que le sien. */
  aiAnthropicKey?: string;
}

/**
 * Réglages de la coque. Tout ce qui appartient à une personne est rangé par l'identifiant de son profil (profiles.ts) :
 * celui du compte qui l'a ouvert pour les profils d'avant le compte facultatif, d'où des clés inchangées.
 */
interface StoredSettings extends ProfileSettings {
  /** Fournisseur d'IA choisi, par profil (sans la clé, gardée avec les secrets). */
  ai?: Record<string, AiSettings>;
  /** Port de la fenêtre, par profil : une origine stable garde le stockage du navigateur. */
  windowPorts?: Record<string, number>;
  /** Secrets chiffrés, par profil (base64 du texte chiffré). */
  secrets?: Record<string, Record<keyof AccountSecrets, string | undefined>>;
}

const file = (): string => join(app.getPath("userData"), "settings.json");

/** Les réglages, ceux d'avant le compte facultatif lus comme un profil (cf. `migrate`). */
function read(): StoredSettings {
  try {
    return existsSync(file()) ? migrate(JSON.parse(readFileSync(file(), "utf8")) as StoredSettings) : {};
  } catch {
    return {};
  }
}

const openProfile = (stored: StoredSettings): Profile | undefined =>
  stored.current === undefined ? undefined : stored.profiles?.[stored.current];

/** Les réglages avec `profile` gardé, et ouvert au prochain lancement. */
const withProfile = (stored: StoredSettings, profile: Profile): StoredSettings => ({
  ...stored,
  current: profile.id,
  profiles: { ...(stored.profiles ?? {}), [profile.id]: profile },
});

/** Écriture atomique : un fichier à moitié écrit ne doit jamais faire perdre la session. */
function write(settings: StoredSettings): void {
  mkdirSync(dirname(file()), { recursive: true });
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(settings, null, 2));
  renameSync(tmp, file());
}

function encrypt(value: string): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("The system keychain is not available: TaskForce cannot keep your session safely");
  }
  return safeStorage.encryptString(value).toString("base64");
}

function decrypt(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return safeStorage.decryptString(Buffer.from(value, "base64"));
  } catch {
    return undefined;
  }
}

export const settings = {
  /** Le profil qui s'ouvre sur ce poste ; aucun au premier lancement : l'accueil s'ouvre. */
  profile(): Profile | undefined {
    return openProfile(read());
  },

  /** Ouvre un profil sans compte, au nom donné à l'accueil : il devient celui du poste. */
  startWithoutAccount(name: string): Profile {
    const profile = localProfile(name);
    write({ ...withProfile(read(), profile), account: undefined });
    return profile;
  },

  /** Ce qu'une connexion à ce compte trouve sur le poste (profiles.ts, `signInMatch`). */
  signInMatch(account: Account): SignInMatch {
    const stored = read();
    return signInMatch(linkedAccount(account), Object.values(stored.profiles ?? {}), openProfile(stored), {
      servers: KNOWN_ACCOUNT_SERVERS,
      hasFolder: (profileId) => existsSync(profileDataDir(profileId)),
    });
  },

  /**
   * Connexion réussie : le compte se relie au profil que donne la réponse de la personne (profiles.ts, `signInProfile`),
   * qui devient celui du poste ; sans réponse, rien de ce qu'il fallait confirmer n'est relié. La session est gardée
   * chiffrée avec les secrets de ce profil.
   */
  signedIn(account: Account, sessionToken: string, answer?: SignInAnswer): Profile {
    const current = read();
    const target = signInProfile(this.signInMatch(account), linkedAccount(account), answer, Object.values(current.profiles ?? {}));
    const profile = linkAccount(target, linkedAccount(account));
    write({ ...withProfile(current, profile), account });
    this.setSecret(profile.id, "sessionToken", sessionToken);
    return profile;
  },

  /** Les profils du poste, l'ouvert compris. */
  profiles(): Profile[] {
    return Object.values(read().profiles ?? {});
  },

  /** Note l'ouverture du profil : la personne le reconnaît ensuite à sa date. */
  touch(profileId: string, now: Date = new Date()): void {
    const current = read();
    const profile = current.profiles?.[profileId];
    if (profile) write({ ...current, profiles: { ...current.profiles, [profileId]: touched(profile, now) } });
  },

  /**
   * Ouvre un autre profil du poste au prochain lancement, sans compte : seulement un travail qui n'en a jamais eu, sous
   * son identité locale (profiles.ts, `listOpening`). Le compte connecté, s'il y en a un, doit être détaché avant : il
   * appartient au profil ouvert.
   */
  openProfile(profileId: string): Profile | undefined {
    const current = read();
    const profile = current.profiles?.[profileId];
    if (!profile || profile.account || current.account) return undefined;
    write({ ...current, current: profileId });
    return profile;
  },

  /**
   * Comptes en ligne éteints (online-accounts.ts) : ouvre au prochain lancement un autre profil du poste, relié à un
   * compte ou non, sans connexion. La personne l'a confirmé dans l'interface, qui nomme le compte. Le travail ne
   * s'efface pas, ni les liens : le profil ouvert garde son lien au compte, celui qu'on quitte le sien. Le compte
   * connecté du poste se détache, et la session du profil quitté s'oublie, comme à une déconnexion : comptes éteints,
   * elle ne sert à rien et n'a pas à rester sur le disque ; comptes rallumés, la personne se reconnecte.
   */
  switchProfile(profileId: string): Profile | undefined {
    const current = read();
    const profiles = current.profiles ?? {};
    if (!Object.hasOwn(profiles, profileId) || profileId === current.current) return undefined;
    const secrets = { ...(current.secrets ?? {}) };
    const left = current.current;
    const entry = left && Object.hasOwn(secrets, left) ? secrets[left] : undefined;
    if (left && entry) secrets[left] = { ...entry, sessionToken: undefined, refreshToken: undefined };
    write({ ...current, current: profileId, account: undefined, secrets });
    return profiles[profileId];
  },

  /**
   * Comptes éteints : le travail d'une version d'avant, que la personne a confirmé, devient un profil du poste, sous
   * l'identifiant du compte lu dans sa base (earlier-work.ts) : son dossier, ses réglages et ses secrets y sont déjà. Le
   * compte n'est qu'un lien : ni compte connecté, ni session. `undefined` si un profil porte déjà cet identifiant.
   */
  addEarlierWork(account: LinkedAccount): Profile | undefined {
    const current = read();
    const profiles = current.profiles ?? {};
    if (Object.hasOwn(profiles, account.subject)) return undefined;
    const profile: Profile = { id: account.subject, account };
    const secrets = { ...(current.secrets ?? {}) };
    const entry = Object.hasOwn(secrets, account.subject) ? secrets[account.subject] : undefined;
    if (entry) secrets[account.subject] = { ...entry, sessionToken: undefined, refreshToken: undefined };
    write({ ...current, profiles: { ...profiles, [profile.id]: profile }, secrets });
    return profile;
  },

  /** Les identifiants dont le poste garde, lisible, le mot de passe d'une base (cf. `addEarlierWork`). */
  withDatabasePassword(): string[] {
    return Object.keys(read().secrets ?? {}).filter((id) => this.secret(id, "databasePassword") !== undefined);
  },

  /**
   * Ouvre au prochain lancement le travail d'un compte, avec ce compte qui vient de se connecter : il s'y relie et sa
   * session est gardée avec les secrets de ce profil. Un autre compte (profiles.ts, `opensWith`) est refusé, sans rien
   * changer : `undefined`.
   */
  openWithAccount(profileId: string, account: Account, sessionToken: string): Profile | undefined {
    const current = read();
    const target = current.profiles?.[profileId];
    // Le travail relié à un compte ne s'ouvre qu'avec ce compte (R159, troisième tour de #568) : le refus tient ici,
    // là où le lien s'écrit, et pas seulement dans le gestionnaire de la coque.
    if (!target || current.account || !opensWith(target, linkedAccount(account), KNOWN_ACCOUNT_SERVERS)) return undefined;
    const profile = linkAccount(target, linkedAccount(account));
    write({ ...withProfile(current, profile), account });
    this.setSecret(profile.id, "sessionToken", sessionToken);
    return profile;
  },

  /**
   * Le profil ouvert continue sans son compte (R159, M4 de la PR 1) : l'adresse du compte est celle d'une autre personne
   * de ce travail. La session est oubliée ; le profil garde son nom et prend une identité locale.
   */
  continueWithoutAccount(): void {
    this.unlinkAccount();
    const current = read();
    const profile = openProfile(current);
    if (profile) write(withProfile(current, withoutAccount(profile)));
  },

  /** Le compte connecté au profil ouvert, s'il y en a un. */
  account(): Account | undefined {
    return read().account;
  },

  /** Le compte relu en ligne (adresse ou nom changés) : le profil s'en souvient aussi. */
  setAccount(account: Account): void {
    const current = read();
    const profile = openProfile(current);
    write({ ...(profile ? withProfile(current, linkAccount(profile, linkedAccount(account))) : current), account });
  },

  /**
   * Détache le compte du profil ouvert (déconnexion, session fermée en ligne, autre service de comptes) : la session est
   * oubliée, le profil et son travail restent, et il se souvient du compte pour la prochaine connexion.
   */
  unlinkAccount(): void {
    const current = read();
    const profile = openProfile(current);
    const secrets = { ...(current.secrets ?? {}) };
    const entry = profile ? secrets[profile.id] : undefined;
    if (profile && entry) secrets[profile.id] = { ...entry, sessionToken: undefined, refreshToken: undefined };
    write({ ...current, account: undefined, secrets });
  },

  aiSettings(profileId: string): AiSettings {
    return { ...DEFAULT_AI_SETTINGS, ...(read().ai?.[profileId] ?? {}) };
  },

  setAiSettings(profileId: string, ai: AiSettings): void {
    const current = read();
    write({ ...current, ai: { ...(current.ai ?? {}), [profileId]: ai } });
  },

  /** Clé du fournisseur d'IA donné, gardée dans le trousseau ; aucune pour Ollama ou sans IA. */
  aiKey(profileId: string, provider: AiSettings["provider"]): string | undefined {
    const slot = keySlot(provider);
    return slot ? this.secret(profileId, slot) : undefined;
  },

  windowPort(profileId: string): number | undefined {
    return read().windowPorts?.[profileId];
  },

  setWindowPort(profileId: string, port: number): void {
    const current = read();
    if (current.windowPorts?.[profileId] === port) return;
    write({ ...current, windowPorts: { ...(current.windowPorts ?? {}), [profileId]: port } });
  },

  secret(profileId: string, name: keyof AccountSecrets): string | undefined {
    return decrypt(read().secrets?.[profileId]?.[name]);
  },

  setSecret(profileId: string, name: keyof AccountSecrets, value: string | undefined): void {
    const current = read();
    const secrets = { ...(current.secrets ?? {}) };
    const entry = { ...(secrets[profileId] ?? {}) } as Record<keyof AccountSecrets, string | undefined>;
    entry[name] = value === undefined ? undefined : encrypt(value);
    secrets[profileId] = entry;
    write({ ...current, secrets });
  },
};
