/**
 * Store d'ouverture du modal Settings (façon Claude) - ouvrable depuis n'importe quel CTA
 * (sidebar, popover Cortex, menu utilisateur) sans navigation de page. La section active est
 * conservée pour les deep-links / réouvertures sur la bonne section. Un lien peut aussi viser une carte de la section
 * (cf. `useSettingsFocus`) : elle défile dans la vue et son titre prend le focus.
 */
import { create } from "zustand"

interface SettingsState {
  open: boolean
  section: string
  /** La carte de la section qu'un lien vise, jusqu'à ce qu'elle soit montrée ; `null` sinon. */
  focus: string | null
  /** Ouvre le modal (optionnellement sur une section précise, et sur une carte de cette section). */
  openSettings: (section?: string, focus?: string) => void
  closeSettings: () => void
  setSection: (section: string) => void
  /** La carte visée est montrée : la réouverture ne la vise plus. */
  clearFocus: () => void
}

export const useSettingsStore = create<SettingsState>((set) => ({
  open: false,
  section: "profile",
  focus: null,
  openSettings: (section, focus) => set(section ? { open: true, section, focus: focus ?? null } : { open: true, focus: null }),
  closeSettings: () => set({ open: false, focus: null }),
  setSection: (section) => set({ section, focus: null }),
  clearFocus: () => set({ focus: null }),
}))
