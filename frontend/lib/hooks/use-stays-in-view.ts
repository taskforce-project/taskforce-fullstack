"use client"

import { useEffect, useState, type RefObject } from "react"

/** Une rangée collée au bord bas laisse au moins deux tiers du volet à ce qu'on lit. */
const SHARE = 1 / 3

/** Le bloc qui défile autour de l'élément : sa hauteur est celle de la lecture. La page, à défaut. */
function scrollerOf(element: HTMLElement): Element {
  for (let box = element.parentElement; box; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box
  }
  return document.documentElement
}

/**
 * Une rangée de boutons peut-elle rester collée au bas du volet pendant qu'on lit ? Oui tant qu'elle n'en prend pas plus du
 * tiers. Dans une fenêtre basse, avec un grand texte ou des boutons sur deux lignes, elle couvrirait ce qu'on doit lire avant
 * de choisir : elle garde alors sa place, à la fin du texte. La mesure suit la fenêtre, la taille du texte et la rangée.
 */
export function useStaysInView(ref: RefObject<HTMLElement | null>): boolean {
  const [stays, setStays] = useState(true)

  useEffect(() => {
    const row = ref.current
    if (!row) return
    let scroller: Element | null = null
    const watcher = new ResizeObserver(() => {
      // Le bloc qui défile change avec la largeur (une ou deux colonnes) : il se cherche à chaque mesure.
      const now = scrollerOf(row)
      if (now !== scroller) {
        if (scroller) watcher.unobserve(scroller)
        watcher.observe(now)
        scroller = now
      }
      setStays(row.offsetHeight <= now.clientHeight * SHARE)
    })
    watcher.observe(row)
    return () => watcher.disconnect()
  }, [ref])

  return stays
}
