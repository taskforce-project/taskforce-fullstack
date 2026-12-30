"use client"

import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"

import { prefersReducedMotion } from "@/lib/hooks/use-reduced-motion"
import { cn } from "@/lib/utils"

/** La largeur d'un chevron, au bord de la bande : un onglet dessous ne se lit pas. */
const CHEVRON = 28

/** Où l'onglet de la page s'arrête : passé le chevron, avec un peu d'air. */
const CHEVRON_EDGE = CHEVRON + 4

/**
 * Ce qu'un chevron recouvre de son côté : sa largeur, et l'onglet que le bord couperait. Un onglet se lit en entier ou ne se
 * montre pas, jamais une lettre.
 */
function covered(strip: HTMLElement, side: "left" | "right"): number {
  const view = strip.getBoundingClientRect()
  const tabs = Array.from(strip.children, (tab) => tab.getBoundingClientRect())
  if (side === "right") {
    const last = tabs.filter((tab) => tab.left >= view.left && tab.right <= view.right - CHEVRON).at(-1)
    return last && last.width > 0 ? Math.round(view.right - last.right) : CHEVRON
  }
  const first = tabs.find((tab) => tab.left >= view.left + CHEVRON && tab.right <= view.right)
  return first && first.width > 0 ? Math.round(first.left - view.left) : CHEVRON
}

/**
 * Bande d'onglets sur **une seule ligne**, scrollable horizontalement, avec des
 * chevrons gauche/droite qui n'apparaissent qu'en cas de débordement.
 * Remplace les `flex-wrap` qui cassaient l'alignement (sheet d'issue, nav projet).
 *
 * Les enfants sont les onglets eux-mêmes (boutons / `Link`). Le composant ne
 * gère que le défilement, pas l'état actif ; il garde entier l'onglet de la page
 * (`aria-current="page"`), au-delà des chevrons : à 375 px, « Workflow » se lisait
 * « Wo... » sous celui de droite (R161, M9). Un autre onglet que le bord couperait
 * passe sous le chevron, entier.
 */
export function ScrollableTabs({
  children,
  className,
  scrollClassName,
  step = 200,
  activeKey = null,
}: Readonly<{
  children: React.ReactNode
  className?: string
  /** Classes sur le conteneur scrollable (ex. `border-b` pour la ligne de base des onglets). */
  scrollClassName?: string
  /** Distance (px) défilée à chaque clic sur un chevron. */
  step?: number
  /** Ce qui change quand la page change d'onglet (son chemin) : l'onglet actif revient en vue. */
  activeKey?: string | null
}>) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  // Ce que chaque chevron recouvre ; 0 : rien ne déborde de ce côté.
  const [left, setLeft] = React.useState(0)
  const [right, setRight] = React.useState(0)

  const update = React.useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const { scrollLeft, scrollWidth, clientWidth } = el
    setLeft(scrollLeft > 1 ? covered(el, "left") : 0)
    setRight(scrollLeft + clientWidth < scrollWidth - 1 ? covered(el, "right") : 0)
  }, [])

  // L'onglet de la page, entier, hors de la largeur d'un chevron.
  const revealActive = React.useCallback(() => {
    const el = scrollRef.current
    const active = el?.querySelector<HTMLElement>("[aria-current='page']")
    if (!el || !active) return
    const view = el.getBoundingClientRect()
    // Rien n'est en page (une bande cachée) : rien à faire.
    if (view.width === 0) return
    const tab = active.getBoundingClientRect()
    if (tab.right > view.right - CHEVRON_EDGE) el.scrollLeft += tab.right - (view.right - CHEVRON_EDGE)
    else if (tab.left < view.left + CHEVRON_EDGE && el.scrollLeft > 0) el.scrollLeft -= view.left + CHEVRON_EDGE - tab.left
  }, [])

  React.useEffect(() => {
    update()
    const el = scrollRef.current
    if (!el) return
    el.addEventListener("scroll", update, { passive: true })
    // La bande rétrécit quand ce qui la suit se charge (les membres, les boutons) : l'onglet actif reste en vue.
    const ro = new ResizeObserver(() => {
      revealActive()
      update()
    })
    ro.observe(el)
    // Un onglet s'élargit sans que la bande change : son compteur arrive, sa police se charge.
    for (const tab of Array.from(el.children)) ro.observe(tab)
    return () => {
      el.removeEventListener("scroll", update)
      ro.disconnect()
    }
  }, [update, revealActive])

  React.useEffect(() => {
    revealActive()
    update()
  }, [activeKey, revealActive, update])

  function scrollBy(dir: 1 | -1) {
    scrollRef.current?.scrollBy({ left: dir * step, behavior: prefersReducedMotion() ? "auto" : "smooth" })
  }

  return (
    <div className={cn("relative flex items-center", className)}>
      {left > 0 && (
        <button
          type="button"
          aria-label="Scroll left"
          onClick={() => scrollBy(-1)}
          style={{ width: left }}
          className="absolute left-0 z-10 flex h-full items-center justify-start bg-background text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft className="size-4" />
        </button>
      )}

      <div
        ref={scrollRef}
        className={cn(
          "flex min-w-0 flex-1 flex-nowrap items-center overflow-x-auto scroll-px-8 scrollbar-hide scroll-smooth",
          scrollClassName,
        )}
      >
        {children}
      </div>

      {right > 0 && (
        <button
          type="button"
          aria-label="Scroll right"
          onClick={() => scrollBy(1)}
          style={{ width: right }}
          className="absolute right-0 z-10 flex h-full items-center justify-end bg-background text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight className="size-4" />
        </button>
      )}
    </div>
  )
}
