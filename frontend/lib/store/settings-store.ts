/**
 * Store d'ouverture du modal Settings (façon Claude) - ouvrable depuis n'importe quel CTA
 * (sidebar, popover Cortex, menu utilisateur) sans navigation de page. La section active est
 * conservée pour les deep-links / réouvertures sur la bonne section. Un lien peut aussi viser une carte de la section
 * (cf. `useSettingsFocus`) : elle défile dans la vue et son titre prend le focus. Fermé, le modal rend le focus à ce
 * qui l'a ouvert (cf. {@link openerOf}), ou au compositeur si cela a quitté la page (cf. `SettingsModal`).
 */
import { create } from "zustand"

interface SettingsState {
  open: boolean
  section: string
  /** La carte de la section qu'un lien vise, jusqu'à ce qu'elle soit montrée ; `null` sinon. */
  focus: string | null
  /** Ce qui a ouvert le modal : le focus y revient quand il se ferme ; `null` s'il n'y avait rien à qui le rendre. */
  opener: HTMLElement | null
  /** Ouvre le modal (optionnellement sur une section précise, et sur une carte de cette section). */
  openSettings: (section?: string, focus?: string) => void
  closeSettings: () => void
  setSection: (section: string) => void
  /** La carte visée est montrée : la réouverture ne la vise plus. */
  clearFocus: () => void
}

/** Les menus dans les menus que l'on remonte au plus, de l'élément choisi au bouton qui a ouvert le premier. */
const MENU_DEPTH = 5

/**
 * Ce qui ouvre le modal, où le focus revient à sa fermeture : l'élément qui a le focus. Un élément de menu disparaît
 * avec son menu ; c'est alors le bouton qui a ouvert ce menu (`aria-controls`), en remontant les sous-menus.
 */
export function openerOf(active: Element | null): HTMLElement | null {
  let element = active
  for (let depth = 0; element && depth < MENU_DEPTH; depth++) {
    const menu = element.closest('[role="menu"]')
    if (!menu) break
    element = menu.id ? document.querySelector(`[aria-controls~="${menu.id}"]`) : null
  }
  if (!(element instanceof HTMLElement) || element === document.body || element.closest('[role="menu"]')) return null
  return element
}

export const useSettingsStore = create<SettingsState>((set) => ({
  open: false,
  section: "profile",
  focus: null,
  opener: null,
  openSettings: (section, focus) =>
    set((state) => ({
      ...(section ? { section, focus: focus ?? null } : { focus: null }),
      open: true,
      // Déjà ouvert (un lien d'une section vers une autre) : le focus revient toujours à ce qui l'a ouvert d'abord.
      opener: state.open || typeof document === "undefined" ? state.opener : openerOf(document.activeElement),
    })),
  closeSettings: () => set({ open: false, focus: null }),
  setSection: (section) => set({ section, focus: null }),
  clearFocus: () => set({ focus: null }),
}))
