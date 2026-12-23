"use client"

import { useEffect, useRef, type RefObject } from "react"

import { useSettingsStore } from "@/lib/store/settings-store"

/**
 * Montre la carte qu'un lien a visée en ouvrant les réglages (`openSettings(section, target)`) : son titre prend le
 * focus, au lieu de la recherche des réglages, et la carte défile dans la vue, à la taille minimale de la fenêtre
 * comprise. Elle défile une seconde fois une fois la section remplie (`settled`) : ce qui se lit au-dessus d'elle a pu
 * la pousser vers le bas. Le titre a `tabIndex={-1}` : il prend le focus sans entrer dans l'ordre de tabulation.
 */
export function useSettingsFocus(
  target: string,
  card: RefObject<HTMLElement | null>,
  heading: RefObject<HTMLElement | null>,
  settled: boolean,
): void {
  const focus = useSettingsStore((s) => s.focus)
  const clearFocus = useSettingsStore((s) => s.clearFocus)
  const shown = useRef(false)

  useEffect(() => {
    if (focus !== target || !card.current) return
    // Avant le piège à focus du dialogue, qui le donnerait sinon à la recherche : il garde un focus déjà dans le dialogue.
    heading.current?.focus({ preventScroll: true })
    card.current.scrollIntoView({ block: "nearest" })
    shown.current = true
    clearFocus()
  }, [focus, target, card, heading, clearFocus])

  useEffect(() => {
    if (!settled || !shown.current) return
    shown.current = false
    card.current?.scrollIntoView({ block: "nearest" })
  }, [settled, card])
}
