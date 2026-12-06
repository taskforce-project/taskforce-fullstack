import { create } from "zustand";

import { desktopBridge, type DesktopAccountState } from "../desktop";

// ---------------------------------------------------------------------------
// Store du compte de l'app desktop. Le compte TaskForce y est facultatif (le CEO, 06/12/2026) : sans lui, tout le
// travail d'une personne marche sur l'ordinateur ; une connexion le relie à ce travail sans rien déplacer (cf.
// desktop/src/profiles.ts), puis l'app se relance. Hors de l'app desktop, rien ne se passe.
// Erreurs avalées (renvoie null/false, message dans `error`), l'appelant branche sur le retour.
// ---------------------------------------------------------------------------

const NOT_IN_APP = "Only available in the TaskForce desktop app";
const SIGN_IN_FAILED = "Sign-in didn't finish. Try again.";

interface DesktopAccountStore {
  /** Le compte du moment ; `null` tant qu'il n'est pas lu. */
  account: DesktopAccountState | null;
  /** Une connexion attend la personne dans son navigateur. */
  signingIn: boolean;
  /** Ce qui a empêché la dernière connexion, dit pour la personne. */
  error: string | null;

  load: () => Promise<DesktopAccountState | null>;
  /** `false` si la connexion n'a pas abouti (`error` dit pourquoi) ; à `true`, l'app se relance d'elle-même. */
  signIn: (signUp: boolean) => Promise<boolean>;
}

export const useDesktopAccountStore = create<DesktopAccountStore>((set) => ({
  account: null,
  signingIn: false,
  error: null,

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

  signIn: async (signUp) => {
    const bridge = desktopBridge();
    if (!bridge?.signIn) {
      set({ error: NOT_IN_APP });
      return false;
    }
    set({ signingIn: true, error: null });
    try {
      const result = await bridge.signIn(signUp);
      if (!result.ok) {
        set({ signingIn: false, error: result.error || SIGN_IN_FAILED });
        return false;
      }
      // L'app se relance : l'écran de la coque prend la place de la fenêtre, on reste « en cours » jusque-là.
      return true;
    } catch {
      set({ signingIn: false, error: SIGN_IN_FAILED });
      return false;
    }
  },
}));
