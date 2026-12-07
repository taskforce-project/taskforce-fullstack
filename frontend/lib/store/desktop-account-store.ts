import { create } from "zustand";

import {
  desktopBridge,
  type DesktopAccountState,
  type DesktopProfiles,
  type DesktopSignInAnswer,
  type DesktopSignInQuestion,
} from "../desktop";

// ---------------------------------------------------------------------------
// Store du compte de l'app desktop. Le compte TaskForce y est facultatif (le CEO, 06/12/2026) : sans lui, tout le
// travail d'une personne marche sur l'ordinateur ; une connexion le relie à ce travail sans rien déplacer (cf.
// desktop/src/profiles.ts), puis l'app se relance. Le travail fait sans compte, ou d'un autre compte, ne se relie
// qu'avec l'accord de la personne : la connexion rend alors une question (R159, B1, M1 et M3 de la PR 1). Plusieurs
// personnes, ou comptes, peuvent avoir leur travail sur le poste : chacun se rouvre depuis les réglages.
// Hors de l'app desktop, rien ne se passe.
// Erreurs avalées (renvoie null/false, message dans `error`), l'appelant branche sur le retour.
// ---------------------------------------------------------------------------

const NOT_IN_APP = "Only available in the TaskForce desktop app";
const SIGN_IN_FAILED = "Sign-in didn't finish. Try again.";
const OPEN_FAILED = "TaskForce couldn't open that work. Try again.";

interface DesktopAccountStore {
  /** Le compte du moment ; `null` tant qu'il n'est pas lu. */
  account: DesktopAccountState | null;
  /** Les profils du poste ; `null` tant qu'ils ne sont pas lus, ou avec une coque qui ne les donne pas. */
  profiles: DesktopProfiles | null;
  /** Une connexion attend la personne dans son navigateur, ou l'app se relance après elle. */
  signingIn: boolean;
  /** La question d'une connexion, qui attend la réponse de la personne. */
  question: DesktopSignInQuestion | null;
  /** Le travail d'un autre profil s'ouvre : l'app se relance. */
  opening: boolean;
  /** Ce qui a empêché la dernière connexion, dit pour la personne. */
  error: string | null;
  /** Ce qui a empêché d'ouvrir le travail d'un autre profil. */
  openError: string | null;

  load: () => Promise<DesktopAccountState | null>;
  loadProfiles: () => Promise<DesktopProfiles | null>;
  /**
   * `false` si la connexion n'a pas abouti (`error` dit pourquoi). À `true`, l'app se relance d'elle-même, sauf si
   * `question` attend la personne.
   */
  signIn: (signUp: boolean) => Promise<boolean>;
  /** Répond à la question d'une connexion ; `false` si la réponse n'a pas abouti (`error` dit pourquoi). */
  answer: (answer: DesktopSignInAnswer) => Promise<boolean>;
  /** Rouvre le travail d'un autre profil ; `false` si l'app ne l'a pas pu (`openError` dit pourquoi). */
  openProfile: (profileId: string) => Promise<boolean>;
}

export const useDesktopAccountStore = create<DesktopAccountStore>((set) => ({
  account: null,
  profiles: null,
  signingIn: false,
  question: null,
  opening: false,
  error: null,
  openError: null,

  load: async () => {
    const bridge = desktopBridge();
    if (!bridge) return null;
    // Une coque d'avant le compte facultatif avait toujours un compte connecté.
    const atLaunch: DesktopAccountState = { signedIn: bridge.signedIn ?? true, email: bridge.email };
    let account = atLaunch;
    try {
      account = (await bridge.account?.()) ?? atLaunch;
    } catch {
      account = atLaunch;
    }
    set({ account });
    return account;
  },

  loadProfiles: async () => {
    const bridge = desktopBridge();
    if (!bridge?.profiles) return null;
    try {
      const profiles = await bridge.profiles();
      set({ profiles });
      return profiles;
    } catch {
      return null;
    }
  },

  signIn: async (signUp) => {
    const bridge = desktopBridge();
    if (!bridge?.signIn) {
      set({ error: NOT_IN_APP });
      return false;
    }
    set({ signingIn: true, error: null, question: null });
    try {
      const result = await bridge.signIn(signUp);
      if (!result.ok) {
        set({ signingIn: false, error: result.error || SIGN_IN_FAILED });
        return false;
      }
      // Le travail trouvé attend l'accord de la personne ; sinon l'app se relance : l'écran de la coque prend la place
      // de la fenêtre, on reste « en cours » jusque-là.
      if (result.question) set({ signingIn: false, question: result.question });
      return true;
    } catch {
      set({ signingIn: false, error: SIGN_IN_FAILED });
      return false;
    }
  },

  answer: async (answer) => {
    const bridge = desktopBridge();
    if (!bridge?.answerSignIn) {
      set({ question: null, error: NOT_IN_APP });
      return false;
    }
    set({ question: null, error: null, signingIn: answer !== "cancel" });
    try {
      const result = await bridge.answerSignIn(answer);
      if (!result.ok) {
        set({ signingIn: false, error: result.error || SIGN_IN_FAILED });
        return false;
      }
      // Renoncer ne change rien ; relier ou séparer relance l'app.
      if (answer === "cancel") set({ signingIn: false });
      return true;
    } catch {
      set({ signingIn: false, error: SIGN_IN_FAILED });
      return false;
    }
  },

  openProfile: async (profileId) => {
    const bridge = desktopBridge();
    if (!bridge?.openProfile) {
      set({ openError: NOT_IN_APP });
      return false;
    }
    set({ opening: true, openError: null });
    try {
      const result = await bridge.openProfile(profileId);
      if (!result.ok) {
        set({ opening: false, openError: result.error || OPEN_FAILED });
        return false;
      }
      return true;
    } catch {
      set({ opening: false, openError: OPEN_FAILED });
      return false;
    }
  },
}));
