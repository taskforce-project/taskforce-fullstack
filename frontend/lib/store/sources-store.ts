import { create } from "zustand"

import { getErrorMessage } from "../api/client"
import { addSource, getSources, removeSource, type WorkspaceSources } from "../api/sources-service"

// ---------------------------------------------------------------------------
// Les sources de l'espace (ADR-032). Un domaine = un store. Erreurs avalées : chaque action rend null ou false, et la raison
// dans `error`.
// ---------------------------------------------------------------------------

interface SourcesState {
  /** Les sources de l'espace ouvert ; null tant qu'elles ne sont pas lues. */
  sources: WorkspaceSources | null
  /** L'espace dont `sources` donne la liste. */
  slug: string | null
  /** La dernière lecture a échoué : l'écran le dit au lieu d'attendre. */
  loadFailed: boolean
  /** Un ajout ou un retrait en cours. */
  saving: boolean
  error: string | null

  fetchSources: (slug: string) => Promise<WorkspaceSources | null>
  /** Ajoute une source ; faux si le serveur la refuse, avec sa raison dans `error`. */
  addSource: (slug: string, url: string, note: string | null) => Promise<boolean>
  removeSource: (slug: string, id: number) => Promise<boolean>
}

export const useSourcesStore = create<SourcesState>((set) => ({
  sources: null,
  slug: null,
  loadFailed: false,
  saving: false,
  error: null,

  fetchSources: async (slug) => {
    set((state) => ({ loadFailed: false, ...(state.slug === slug ? {} : { sources: null, slug }) }))
    try {
      const sources = await getSources(slug)
      set({ sources, slug })
      return sources
    } catch (error) {
      set({ loadFailed: true, error: getErrorMessage(error) })
      return null
    }
  },

  addSource: async (slug, url, note) => {
    set({ saving: true, error: null })
    try {
      const sources = await addSource(slug, url, note)
      set({ sources, slug, saving: false })
      return true
    } catch (error) {
      set({ saving: false, error: getErrorMessage(error) })
      return false
    }
  },

  removeSource: async (slug, id) => {
    set({ saving: true, error: null })
    try {
      const sources = await removeSource(slug, id)
      set({ sources, slug, saving: false })
      return true
    } catch (error) {
      set({ saving: false, error: getErrorMessage(error) })
      return false
    }
  },
}))
