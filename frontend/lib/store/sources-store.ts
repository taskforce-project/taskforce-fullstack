import { create } from "zustand"

import { getErrorCode, getErrorMessage, getErrorStatus } from "../api/client"
import { addSource, getSources, removeSource, type WorkspaceSources } from "../api/sources-service"

// ---------------------------------------------------------------------------
// Les sources de l'espace (ADR-032). Un domaine = un store. Erreurs avalées : chaque action rend null ou false, et la raison
// dans `error`.
// ---------------------------------------------------------------------------

/** Le code du refus d'un nom que le serveur ne lit pas comme un navigateur (`MissionSources.READ_OTHERWISE`). */
const READ_OTHERWISE = "SITE_NAME_READ_OTHERWISE"

/**
 * Le refus d'une adresse par le serveur : sa raison, qui se lit sous le champ comme celles que l'app voit avant l'envoi, et
 * si le nom est de ceux qu'il ne lit pas comme un navigateur : l'écran donne alors l'adresse telle que le navigateur la lit
 * (R161 de #595, M2).
 */
export interface SourceRefusal {
  readonly reason: string
  readonly readOtherwise: boolean
}

/** Une adresse refusée (400, sa raison écrite pour la personne) ; null pour une panne, ou tout autre échec. */
function refusalOf(error: unknown, reason: string): SourceRefusal | null {
  return getErrorStatus(error) === 400 ? { reason, readOtherwise: getErrorCode(error) === READ_OTHERWISE } : null
}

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
  /** Le dernier ajout, refusé par le serveur pour son adresse ; null après un ajout fait, ou un échec d'une autre sorte. */
  refusal: SourceRefusal | null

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
  refusal: null,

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
    set({ saving: true, error: null, refusal: null })
    try {
      const sources = await addSource(slug, url, note)
      set({ sources, slug, saving: false })
      return true
    } catch (error) {
      const reason = getErrorMessage(error)
      set({ saving: false, error: reason, refusal: refusalOf(error, reason) })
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
