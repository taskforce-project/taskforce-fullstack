/**
 * Les sources de l'espace (ADR-032) : les adresses du web que ses agents lisent sans demander, même après avoir lu autre chose
 * sur le web. Une adresse finie par « / » couvre aussi ce qui est sous elle. Le serveur refuse ce qui n'est pas du web public.
 */
import { apiClient } from "./client"
import { SOURCES_ROUTES } from "../config/api-routes"

/** Une source de l'espace. */
export interface WorkspaceSource {
  id: number
  url: string
  /** Pourquoi elle y est ; null sans note. */
  note: string | null
  /** Qui l'a donnée : son nom affiché, sinon son adresse ; null quand cette personne n'existe plus. */
  addedBy: string | null
  /** Quand, en UTC sans fuseau, comme toute date du serveur. */
  addedAt: string | null
}

/** Les sources de l'espace, et ce que l'appelant peut en faire. */
export interface WorkspaceSources {
  sources: WorkspaceSource[]
  /** Propriétaire ou administrateur de l'espace : il ajoute et retire des sources. */
  canEdit: boolean
  /** Ce qu'un espace garde de sources, au plus. */
  max: number
}

export async function getSources(slug: string): Promise<WorkspaceSources> {
  const res = await apiClient.get<{ data: WorkspaceSources }>(SOURCES_ROUTES.SOURCES(slug), { silentError: true })
  return res.data.data
}

/** Ajoute une source ; la réponse rend la liste, avec elle. */
export async function addSource(slug: string, url: string, note: string | null): Promise<WorkspaceSources> {
  const res = await apiClient.post<{ data: WorkspaceSources }>(SOURCES_ROUTES.SOURCES(slug), { url, note })
  return res.data.data
}

/** Retire une source ; la réponse rend la liste, sans elle. */
export async function removeSource(slug: string, id: number): Promise<WorkspaceSources> {
  const res = await apiClient.delete<{ data: WorkspaceSources }>(SOURCES_ROUTES.SOURCE(slug, id))
  return res.data.data
}
