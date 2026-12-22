import { create } from "zustand"

import { getLicenseStatus, type LicenseStatus } from "../api/license-service"
import { desktopBridge, IS_DESKTOP } from "../desktop"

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
  /**
   * Relit la licence quand elle a pu changer : la coque l'a relue en ligne, ou la fenêtre revient au premier plan (une
   * date a pu passer, l'horloge a pu être remise à l'heure). Rend de quoi arrêter.
   */
  watch: () => () => void
  dismissNotice: () => void
}

export const useLicenseStore = create<LicenseStore>((set, get) => ({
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

  watch: () => {
    if (!IS_DESKTOP) return () => {}
    const reload = () => void get().load()
    const visible = () => {
      if (document.visibilityState === "visible") reload()
    }
    window.addEventListener("focus", reload)
    document.addEventListener("visibilitychange", visible)
    const stopShell = desktopBridge()?.onLicenseChanged?.(reload)
    return () => {
      window.removeEventListener("focus", reload)
      document.removeEventListener("visibilitychange", visible)
      stopShell?.()
    }
  },

  dismissNotice: () => set({ noticeDismissed: true }),
}))
