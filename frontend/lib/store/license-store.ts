import { create } from "zustand"

import { getLicenseStatus, type LicenseStatus } from "../api/license-service"
import { IS_DESKTOP } from "../desktop"

// ---------------------------------------------------------------------------
// Store de la licence de l'app desktop (le CEO, 06/12/2026 : gratuit pour une personne seule, payant pour une équipe).
// Le backend local dit ce que vaut la licence du poste ; hors de l'app desktop, il n'y en a pas.
// Erreurs avalées (renvoie null), l'appelant branche sur le retour.
// ---------------------------------------------------------------------------

interface LicenseStore {
  /** La licence du poste ; `null` tant qu'elle n'est pas lue. */
  status: LicenseStatus | null
  /** Le bandeau de la licence a été fermé pour cette session de l'app. */
  noticeDismissed: boolean

  load: () => Promise<LicenseStatus | null>
  dismissNotice: () => void
}

export const useLicenseStore = create<LicenseStore>((set) => ({
  status: null,
  noticeDismissed: false,

  load: async () => {
    if (!IS_DESKTOP) return null
    try {
      const status = await getLicenseStatus()
      set({ status })
      return status
    } catch {
      return null
    }
  },

  dismissNotice: () => set({ noticeDismissed: true }),
}))
