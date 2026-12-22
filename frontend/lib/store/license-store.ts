import { create } from "zustand"
import { createJSONStorage, persist } from "zustand/middleware"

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
  /** La dernière lecture a échoué (le backend local n'a pas répondu) ; une lecture réussie l'efface. */
  failed: boolean
  /** Le bandeau sans échéance (l'offre perdue hors ligne, l'horloge) a été fermé pour cette session de l'app. */
  noticeDismissed: boolean
  /** Les bandeaux fermés, retenus d'un lancement à l'autre par leur clé (`noticeKey`) : l'état, sa date, la phase. */
  dismissed: string[]

  load: () => Promise<LicenseStatus | null>
  /**
   * Relit la licence quand elle a pu changer : la coque l'a relue en ligne, ou la fenêtre revient au premier plan (une
   * date a pu passer, l'horloge a pu être remise à l'heure). Rend de quoi arrêter.
   */
  watch: () => () => void
  /** Ferme le bandeau : retenu par sa clé, ou jusqu'au prochain lancement sans clé. */
  dismissNotice: (key: string | null) => void
}

/** Les fermetures retenues au plus : les plus anciennes partent. */
const MAX_DISMISSED = 20

export const useLicenseStore = create<LicenseStore>()(persist((set, get) => ({
  status: null,
  failed: false,
  noticeDismissed: false,
  dismissed: [],

  load: async () => {
    if (!IS_DESKTOP) return null
    try {
      const status = await getLicenseStatus()
      set({ status, failed: false })
      return status
    } catch {
      set({ failed: true })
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

  dismissNotice: (key) => set((s) => key === null
    ? { noticeDismissed: true }
    : { dismissed: [...s.dismissed.filter((other) => other !== key), key].slice(-MAX_DISMISSED) }),
}), {
  name: "tf-license",
  storage: createJSONStorage(() => localStorage),
  partialize: (s) => ({ dismissed: s.dismissed }),
}))
