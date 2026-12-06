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
}

/** Préfixe d'un profil ouvert sans compte. */
export const LOCAL_PREFIX = "local-";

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

/**
 * Le profil qu'ouvre une connexion au compte `account`, parmi les profils du poste et celui qui est ouvert :
 * 1. celui qui est déjà relié à ce compte (même service, même identifiant) ;
 * 2. sinon celui relié à la même adresse, l'ouvert d'abord : le compte a changé de service (un nouvel annuaire en
 *    ligne lui donne un autre identifiant), la personne retrouve son travail ;
 * 3. sinon le profil ouvert, s'il n'a jamais eu de compte : le travail fait sans compte passe au compte ;
 * 4. sinon un profil rangé sous l'identifiant du compte, comme avant le compte facultatif : il retrouve le dossier qu'un
 *    lancement d'avant y a laissé.
 */
export function profileFor(account: LinkedAccount, profiles: readonly Profile[], current: Profile | undefined): Profile {
  const linked = profiles.find((p) => p.account?.issuer === account.issuer && p.account.subject === account.subject);
  if (linked) return linked;
  const candidates = current ? [current, ...profiles] : profiles;
  const sameEmail = candidates.find((p) => p.account !== undefined && sameAddress(p.account.email, account.email));
  if (sameEmail) return sameEmail;
  if (current && isLocalProfile(current)) return current;
  return profiles.find((p) => p.id === account.subject) ?? { id: account.subject };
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
 * (règle 4 de `profileFor`).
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
