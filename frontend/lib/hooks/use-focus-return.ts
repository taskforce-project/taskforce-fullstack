"use client"

import { useCallback, useLayoutEffect, useRef } from "react"

import { openerOf } from "@/lib/store/settings-store"

/** Le compositeur, d'où l'on repart quand ce qui avait le focus a quitté la page. */
const COMPOSER = "command-bar-input"

/**
 * Le focus d'un dialogue que rien ne déclenche : un store ou un raccourci l'ouvre. À la fermeture, Radix le rend au
 * déclencheur du dialogue, qu'il n'a pas, et il tombait sur la page. Ouvert, le dialogue note ce qui avait le focus
 * (le bouton d'un menu plutôt que son élément, qui part avec lui, cf. {@link openerOf}) ; fermé, il le lui rend, ou au
 * compositeur si cela a quitté la page. Une action qui l'a déjà mis ailleurs (un autre dialogue, le compositeur) le
 * garde. `onCloseAutoFocus` est à passer à `DialogContent`.
 */
export function useFocusReturn(open: boolean): Readonly<{ onCloseAutoFocus: (event: Event) => void }> {
  const origin = useRef<HTMLElement | null>(null)

  // Noté quand `open` passe à vrai, avant que le contenu n'entre dans la page (le portail de Radix le monte au rendu
  // suivant) : au moment de `onOpenAutoFocus`, un champ `autoFocus` du dialogue a déjà pris le focus.
  useLayoutEffect(() => {
    if (open) origin.current = openerOf(document.activeElement)
  }, [open])

  const onCloseAutoFocus = useCallback((event: Event) => {
    event.preventDefault()
    const now = document.activeElement
    if (now && now !== document.body) return
    const target = origin.current?.isConnected ? origin.current : document.getElementById(COMPOSER)
    target?.focus()
  }, [])

  return { onCloseAutoFocus }
}
