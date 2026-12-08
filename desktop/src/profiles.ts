import { randomUUID } from "node:crypto";

import type { Account } from "./settings";

/**
 * Les personnes qui travaillent sur ce poste, avec ou sans compte TaskForce (le CEO, le 06/12/2026 : le compte devient
 * facultatif, l'app gratuite fait tout en local). Un profil range le travail d'une personne : son dossier de données,
 * ses réglages et ses secrets. Un compte en ligne s'y relie quand elle se connecte et s'en détache quand elle se
 * déconnecte, sans rien emporter : le travail reste sur l'ordinateur. Pur, sans Electron : la coque le garde dans ses
 * réglages (settings.ts).
 */

/** Ce qu'un profil garde du dernier compte relié, même déconnecté : de quoi le retrouver, et le nom de la personne. */
export interface LinkedAccount {
  /** Service de comptes qui l'a connecté (l'adresse de son API). */
  issuer: string;
  subject: string;
  email: string;
  givenName: string;
  familyName: string;
}

export interface Profile {
  /**
   * Clé du profil sur ce poste : dossier de données, réglages, secrets. L'identifiant du compte qui l'a ouvert (tous les
   * profils d'avant le compte facultatif, et ceux qu'ouvre une connexion), ou `local-` suivi d'un UUID.
   */
  id: string;
  /** Nom donné à l'accueil, sans compte. */
  name?: string;
  /** Le dernier compte relié ; absent tant que le profil n'en a jamais eu. */
  account?: LinkedAccount;
  /** Dernière ouverture du profil sur ce poste (ISO 8601) : de quoi le reconnaître avant de le relier à un compte. */
  lastOpened?: string;
}

/** Préfixe d'un profil ouvert sans compte. */
export const LOCAL_PREFIX = "local-";

/** Préfixe d'un espace à part ouvert par un compte dont l'identifiant range déjà un autre travail (cf. `signInProfile`). */
export const ACCOUNT_PREFIX = "account-";

/**
 * Domaine de l'adresse d'un profil sans compte. Le backend local reconnaît la personne à son adresse ; `.invalid` est
 * réservé (RFC 2606) et ne reçoit jamais de courrier. Chaque profil a la sienne : un fichier d'espace exporté par l'un
 * et importé par l'autre garde ainsi ses auteurs.
 */
export const LOCAL_DOMAIN = "local.invalid";

/** Plus long nom accepté à l'accueil. */
export const MAX_NAME_LENGTH = 60;

/** Un profil sans compte, au nom donné à l'accueil. */
export function localProfile(name: string, id: string = `${LOCAL_PREFIX}${randomUUID()}`): Profile {
  return { id, name: name.trim() };
}

/** Le profil n'a jamais eu de compte. */
export function isLocalProfile(profile: Profile): boolean {
  return profile.account === undefined;
}

/** L'adresse d'un profil sans compte. */
export function localAddress(profileId: string): string {
  return `${profileId}@${LOCAL_DOMAIN}`;
}

/** Nom saisi à l'accueil, débarrassé de ses blancs ; `null` s'il est vide, trop long ou fait de caractères de contrôle. */
export function readName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name || name.length > MAX_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

/** Ce qu'un profil garde d'un compte connecté. */
export function linkedAccount(account: Account): LinkedAccount {
  return {
    issuer: account.issuer,
    subject: account.subject,
    email: account.email,
    givenName: account.givenName,
    familyName: account.familyName,
  };
}

const sameAddress = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Le même compte, ou la même personne sous un autre identifiant ou sur un autre service : même identifiant, ou même adresse. */
const samePerson = (known: LinkedAccount, account: LinkedAccount): boolean =>
  known.subject === account.subject || sameAddress(known.email, account.email);

/**
 * Le nom d'un profil, pour que la personne le reconnaisse : celui donné à l'accueil, sinon celui du dernier compte relié,
 * sinon son adresse.
 */
export function profileName(profile: Profile): string {
  const fromAccount = profile.account ? `${profile.account.givenName} ${profile.account.familyName}`.trim() : "";
  return profile.name?.trim() || fromAccount || profile.account?.email || "";
}

/** Ce que l'interface montre d'un profil du poste (Settings > Account). */
export interface ProfileSummary {
  id: string;
  /** Son nom (cf. `profileName`). */
  name: string;
  /** L'adresse du compte qui y est relié ou l'a été ; vide s'il n'en a jamais eu. */
  email: string;
  /** Sa dernière ouverture (ISO 8601) ; vide si l'app ne la connaît pas. */
  lastOpened: string;
  /** Relié à un compte : il ne se rouvre qu'en se connectant à ce compte (cf. `listOpening`). */
  needsSignIn: boolean;
}

export function profileSummary(profile: Profile): ProfileSummary {
  return {
    id: profile.id,
    name: profileName(profile),
    email: profile.account?.email ?? "",
    lastOpened: profile.lastOpened ?? "",
    needsSignIn: listOpening(profile).kind === "sign-in",
  };
}

/** Le profil, ouvert à l'instant : sa dernière ouverture est notée. */
export function touched(profile: Profile, now: Date): Profile {
  return { ...profile, lastOpened: now.toISOString() };
}

/**
 * Ce qu'une connexion au compte `account` trouve sur le poste, avant d'ouvrir un profil. Le travail d'une personne ne
 * passe jamais à un compte sans qu'elle le dise (R159, B1 et M1 de la PR 1) :
 * 1. `linked` : le profil déjà relié à ce compte, même service et même identifiant ;
 * 2. `folder` : le dossier que ce compte a sur le poste, d'un lancement d'avant le compte facultatif, rangé sous son
 *    identifiant ; il passe avant le travail fait sans compte (M2). S'il a continué sans compte (« Continue without the
 *    account »), quelqu'un a pu y travailler entre-temps : il se demande, comme `unlinked` (R159, second tour). S'il
 *    est relié depuis au compte d'une autre personne (ni le même identifiant, ni la même adresse), il est à elle : il se
 *    demande comme `other-account`, et le compte ouvre un espace à part (R159, troisième tour) ;
 * 3. `same-email` : un profil relié à la même adresse sur un service de comptes que l'app connaît (le sien, dont
 *    l'annuaire a pu être refait) ; à confirmer : l'adresse a pu changer de mains ;
 * 4. `unlinked` : le profil ouvert, qui n'a jamais eu de compte ; à confirmer en le nommant ;
 * 5. `other-account` : le profil ouvert, relié à un autre compte ; ce compte ouvrira un espace à part, à confirmer ;
 * 6. `new` : un profil neuf, rangé sous l'identifiant du compte, comme avant le compte facultatif.
 */
export interface SignInMatch {
  kind: "linked" | "folder" | SignInQuestionKind | "new";
  profile: Profile;
}

/** Ce qui demande l'accord de la personne avant d'ouvrir le profil. */
export type SignInQuestionKind = "same-email" | "unlinked" | "other-account";

/** Ce que l'app connaît du poste : ses services de comptes, et les dossiers déjà là. */
export interface SignInContext {
  /** Les services de comptes de l'app, l'actuel et ceux d'avant : la seule source d'un rapprochement par l'adresse. */
  servers: readonly string[];
  /** Un dossier de données existe pour ce profil (cf. paths.ts, `profileDataDir`). */
  hasFolder: (profileId: string) => boolean;
}

export function signInMatch(account: LinkedAccount, profiles: readonly Profile[], current: Profile | undefined,
                            context: SignInContext): SignInMatch {
  const linked = profiles.find((p) => p.account?.issuer === account.issuer && p.account.subject === account.subject);
  if (linked) return { kind: "linked", profile: linked };
  const own = profiles.find((p) => p.id === account.subject);
  if (own && isLocalProfile(own)) return { kind: "unlinked", profile: own };
  // Rangé sous l'identifiant de ce compte, mais relié depuis au compte d'une autre personne (R159, troisième tour de
  // #568) : ce travail est le sien maintenant, la connexion ne le reprend jamais sans le demander.
  if (own?.account && !samePerson(own.account, account)) return { kind: "other-account", profile: own };
  if (own || context.hasFolder(account.subject)) return { kind: "folder", profile: own ?? { id: account.subject } };
  const candidates = current ? [current, ...profiles] : profiles;
  const sameEmail = candidates.find((p) => p.account !== undefined && context.servers.includes(p.account.issuer)
    && sameAddress(p.account.email, account.email));
  if (sameEmail) return { kind: "same-email", profile: sameEmail };
  if (current && isLocalProfile(current)) return { kind: "unlinked", profile: current };
  if (current) return { kind: "other-account", profile: current };
  return { kind: "new", profile: { id: account.subject } };
}

/** La connexion attend la réponse de la personne. */
export function needsAnswer(match: SignInMatch): match is SignInMatch & { kind: SignInQuestionKind } {
  return match.kind === "same-email" || match.kind === "unlinked" || match.kind === "other-account";
}

/** La réponse de la personne : relier le travail trouvé au compte, ou ouvrir un espace à part pour ce compte. */
export type SignInAnswer = "link" | "separate";

/**
 * Le profil qu'ouvre la connexion. Sans réponse, ou à `separate`, rien de ce qu'il faut confirmer n'est relié : le
 * compte ouvre un espace à part, sous son identifiant, ou sous un identifiant neuf si un profil le porte déjà. Le travail
 * d'un autre compte ne se relie jamais.
 */
export function signInProfile(match: SignInMatch, account: LinkedAccount, answer?: SignInAnswer,
                              profiles: readonly Profile[] = []): Profile {
  if (!needsAnswer(match)) return match.profile;
  if (answer === "link" && match.kind !== "other-account") return match.profile;
  const taken = match.profile.id === account.subject || profiles.some((p) => p.id === account.subject);
  return { id: taken ? `${ACCOUNT_PREFIX}${randomUUID()}` : account.subject };
}

/**
 * Ce qu'il faut pour rouvrir un autre travail du poste depuis les réglages (R159, second tour) : un travail relié à un
 * compte ne s'ouvre qu'en se connectant à ce compte, jamais sous son identité sans elle ; un travail sans compte
 * s'ouvre sous son identité locale, et le bouton dit laquelle.
 */
export type ListOpening = { kind: "sign-in"; email: string } | { kind: "local"; name: string };

export function listOpening(profile: Profile): ListOpening {
  return profile.account ? { kind: "sign-in", email: profile.account.email } : { kind: "local", name: profileName(profile) };
}

/**
 * Le compte qui vient de se connecter est-il celui de ce travail ? Même service et même identifiant ; ou même adresse
 * sur un service que l'app connaît, dont l'annuaire a pu être refait (comme `same-email`, la personne ayant choisi ce
 * travail-là).
 */
export function opensWith(profile: Profile, account: LinkedAccount, servers: readonly string[]): boolean {
  const known = profile.account;
  if (!known) return false;
  if (known.issuer === account.issuer && known.subject === account.subject) return true;
  return servers.includes(known.issuer) && sameAddress(known.email, account.email);
}

/** La question posée à la personne, avec de quoi reconnaître le travail trouvé. */
export interface SignInQuestion {
  kind: SignInQuestionKind;
  /** L'adresse du compte qui vient de se connecter. */
  email: string;
  /** Le nom du travail trouvé (cf. `profileName`). */
  workName: string;
  /** L'adresse du compte auquel ce travail est relié ; vide s'il n'en a jamais eu. */
  workEmail: string;
  /** Sa dernière ouverture (ISO 8601) ; vide si l'app ne la connaît pas. */
  lastOpened: string;
}

export function signInQuestion(match: SignInMatch & { kind: SignInQuestionKind }, account: LinkedAccount): SignInQuestion {
  return {
    kind: match.kind,
    email: account.email,
    workName: profileName(match.profile),
    workEmail: match.profile.account?.email ?? "",
    lastOpened: match.profile.lastOpened ?? "",
  };
}

/**
 * Le profil sans son compte (R159, M4 de la PR 1) : quand l'adresse du compte est déjà celle d'une autre personne dans
 * ce travail, la personne continue sans le compte. Le profil garde son nom ; son identité devient locale.
 */
export function withoutAccount(profile: Profile): Profile {
  const name = profileName(profile);
  return { id: profile.id, ...(name ? { name } : {}), ...(profile.lastOpened ? { lastOpened: profile.lastOpened } : {}) };
}

/** Le profil relié au compte : son dossier ne change pas, il se souvient du compte. */
export function linkAccount(profile: Profile, account: LinkedAccount): Profile {
  return { ...profile, account };
}

/** Identité de la personne que la coque passe au backend local (`TF_DESKTOP_ACCOUNT_*`, cf. backend.ts). */
export interface BackendIdentity {
  /** Clé de l'utilisateur local : l'identifiant du profil, qui ne change pas quand un compte s'y relie. */
  subject: string;
  email: string;
  givenName: string;
  familyName: string;
  /** Réglages du compte en ligne, repris une fois par poste : seulement quand le compte est connecté. */
  profile?: Record<string, unknown>;
}

/**
 * L'identité du profil pour le backend local : celle du compte connecté ; celle du dernier compte relié après une
 * déconnexion (la personne est la même) ; sinon le nom donné à l'accueil et une adresse locale.
 */
export function backendIdentity(profile: Profile, account: Account | undefined): BackendIdentity {
  const known = account ? linkedAccount(account) : profile.account;
  if (known) {
    return {
      subject: profile.id,
      email: known.email,
      givenName: known.givenName,
      familyName: known.familyName,
      ...(account?.profile ? { profile: account.profile } : {}),
    };
  }
  return { subject: profile.id, email: localAddress(profile.id), givenName: profile.name ?? "", familyName: "" };
}

/** Réglages de la coque, tels qu'ils gardent les profils. */
export interface ProfileSettings {
  /** Le profil qui s'ouvre au lancement. */
  current?: string;
  profiles?: Record<string, Profile>;
  /** Le compte connecté au profil ouvert, s'il y en a un. */
  account?: Account;
}

/**
 * Réglages écrits avant le compte facultatif : le compte connecté devient le profil ouvert, rangé sous son identifiant.
 * Le dossier de données, les réglages et les secrets, déjà rangés sous cet identifiant, restent où ils sont. Un poste où
 * personne n'est connecté n'a pas de profil : l'accueil s'ouvre, et une connexion retrouve le dossier de son compte
 * (`folder`, cf. `signInMatch`).
 */
export function migrate<T extends ProfileSettings>(stored: T): T {
  if (stored.current !== undefined || stored.account === undefined) return stored;
  const account = stored.account;
  return {
    ...stored,
    current: account.subject,
    profiles: { ...(stored.profiles ?? {}), [account.subject]: { id: account.subject, account: linkedAccount(account) } },
  };
}
