import { create } from "zustand";

import { desktopBridge, type DesktopGateHold } from "../desktop";

// ---------------------------------------------------------------------------
// Store de l'alerte de la porte du runner dans l'app desktop (cf. desktop/src/runner-gate.ts) : ce qu'elle a vu changer,
// et l'accepter, comme le fait `npm run accept-settings` (N1, revue de #571). Hors de l'app desktop, ou avec une coque
// qui ne connaît pas ces canaux, rien ne se passe : l'écran montre alors la commande.
// Erreurs avalées (renvoie null/false, message dans `error`), l'appelant branche sur le retour.
// ---------------------------------------------------------------------------

const FAILED = "Your settings weren't accepted. Please try again.";

interface DesktopRunnerState {
  /** L'alerte qui tient ; `null` : aucune, ou pas encore lue (`checked`). */
  hold: DesktopGateHold | null;
  checked: boolean;
  accepting: boolean;
  error: string | null;

  /** Relit l'alerte qui tient ; null sans alerte, ou hors de l'app desktop. */
  fetchHold: () => Promise<DesktopGateHold | null>;
  /** Accepte les réglages de Claude Code tels qu'ils sont : vrai quand l'alerte est levée. */
  acceptSettings: () => Promise<boolean>;
}

/** L'app desktop accepte elle-même : sa coque offre les canaux de l'alerte. */
export function acceptsInApp(): boolean {
  return Boolean(desktopBridge()?.runner);
}

export const useDesktopRunnerStore = create<DesktopRunnerState>((set) => ({
  hold: null,
  checked: false,
  accepting: false,
  error: null,

  fetchHold: async () => {
    const runner = desktopBridge()?.runner;
    if (!runner) return null;
    try {
      const hold = await runner.gateHold();
      set({ hold: hold ?? null, checked: true });
      return hold ?? null;
    } catch {
      set({ checked: true });
      return null;
    }
  },

  acceptSettings: async () => {
    const runner = desktopBridge()?.runner;
    if (!runner) return false;
    set({ accepting: true, error: null });
    try {
      const result = await runner.acceptSettings();
      if (!result.ok || !result.value) {
        set({ accepting: false, error: result.ok ? FAILED : result.error });
        return false;
      }
      set({ accepting: false, hold: null });
      return true;
    } catch {
      set({ accepting: false, error: FAILED });
      return false;
    }
  },
}));
