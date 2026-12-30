import { useSyncExternalStore } from "react"

import { usePreferencesStore } from "@/lib/store/preferences-store"

const SYSTEM = "(prefers-reduced-motion: reduce)"

const systemAsks = (): boolean => window.matchMedia(SYSTEM).matches

function followSystem(changed: () => void): () => void {
  const query = window.matchMedia(SYSTEM)
  query.addEventListener("change", changed)
  return () => query.removeEventListener("change", changed)
}

/**
 * Faut-il éviter le mouvement, au moment où l'on demande ? Le réglage de l'app allumé suffit, quoi que dise le système ;
 * éteint, c'est le système qui décide : l'app ne remet jamais du mouvement là où il le refuse. Même règle en CSS, dans
 * `globals.css` ; tout ce qui bouge par JavaScript passe par ici, jamais par la requête média seule.
 */
export function prefersReducedMotion(): boolean {
  return usePreferencesStore.getState().reducedMotion || systemAsks()
}

/** La même réponse pour un composant : elle suit le réglage de l'app et celui du système quand ils changent. */
export function useReducedMotion(): boolean {
  const asked = usePreferencesStore((s) => s.reducedMotion)
  const system = useSyncExternalStore(followSystem, systemAsks, () => false)
  return asked || system
}
