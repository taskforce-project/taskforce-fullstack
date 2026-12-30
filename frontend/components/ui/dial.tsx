"use client"

import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import type { LucideIcon } from "lucide-react"

import { DIAL_CORNER, DIAL_TICKS, dialBetween, dialShapes, dialWeights } from "@/lib/dial"
import { prefersReducedMotion } from "@/lib/hooks/use-reduced-motion"
import { cn } from "@/lib/utils"

const MOVE_MS = 220

/** Les poids des secteurs, qui glissent d'un secteur désigné à l'autre ; d'un coup quand la personne ne veut pas de mouvement. */
function useDialWeights(count: number, active: number): readonly number[] {
  const [weights, setWeights] = useState(() => dialWeights(count, active))
  const shown = useRef(weights)

  useEffect(() => {
    const from = shown.current
    const to = dialWeights(count, active)
    if (to.length === from.length && to.every((weight, index) => weight === from[index])) return
    const calm = prefersReducedMotion()
    let began: number | null = null
    let frame = requestAnimationFrame(function move(now) {
      began ??= now
      const progress = calm ? 1 : Math.min(1, (now - began) / MOVE_MS)
      shown.current = dialBetween(from, to, progress)
      setWeights(shown.current)
      if (progress < 1) frame = requestAnimationFrame(move)
    })
    return () => cancelAnimationFrame(frame)
  }, [count, active])

  return weights
}

export interface DialSegment {
  readonly key: string
  readonly icon: LucideIcon
  /** Un secteur en retrait : ce qui n'a pas encore eu lieu. */
  readonly quiet?: boolean
  /** Un échec : le secteur prend la teinte rouge, désigné ou non. Désigné, il sort de la roue comme les autres. */
  readonly failed?: boolean
}

/** Les couleurs d'un secteur, son aplat puis son icône : l'échec d'abord, puis le noir plein de celui qu'on désigne. */
function paintOf({ quiet, failed }: DialSegment, on: boolean): readonly [shape: string, icon: string] {
  if (failed) return ["fill-tint-red stroke-tint-red", "text-ink-red"]
  if (on) return ["fill-primary stroke-primary", "text-primary-foreground"]
  return quiet ? ["fill-block-soft stroke-block-soft", "text-subtle"] : ["fill-block stroke-block", "text-muted-foreground"]
}

/**
 * La roue : des secteurs autour d'un moyeu, celui qu'on désigne en noir plein, ou en rouge pour un échec, un peu sorti de la roue. Elle montre ce
 * qu'une liste dit déjà : elle reste donc hors du clavier et des lecteurs d'écran (`aria-hidden`), et ne porte jamais une
 * information ou un geste que la liste n'a pas. Sa taille vient de son conteneur ; le texte du moyeu garde la sienne.
 */
export function Dial({ segments, active, glow = false, onPoint, onPick, iconClassName, className, children }: Readonly<{
  segments: readonly DialSegment[]
  /** Le secteur désigné ; aucun quand la clé n'est pas dans la roue. */
  active: string | null
  /** Le halo, sur le secteur désigné : quelque chose y travaille ou y attend. */
  glow?: boolean
  /** Le secteur sous la souris ; null quand elle quitte la roue. */
  onPoint?: (key: string | null) => void
  onPick?: (key: string) => void
  /** L'échelle des icônes, quand la roue est petite. */
  iconClassName?: string
  className?: string
  /** Ce que dit le moyeu. */
  children?: ReactNode
}>) {
  const id = useId()
  const at = segments.findIndex((segment) => segment.key === active)
  const shapes = dialShapes(useDialWeights(segments.length, at))
  const lit = glow ? shapes[at] : undefined

  return (
    <div aria-hidden="true" data-slot="dial" className={cn("relative aspect-square select-none", className)} onPointerLeave={() => onPoint?.(null)}>
      <svg viewBox="-150 -150 300 300" className="block size-full overflow-visible" focusable="false">
        <defs>
          <linearGradient id={`${id}-halo`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--glow-a)" />
            <stop offset=".35" stopColor="var(--glow-d)" />
            <stop offset=".62" stopColor="var(--glow-b)" />
            <stop offset="1" stopColor="var(--glow-c)" />
          </linearGradient>
          <filter id={`${id}-blur`} x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="5" />
          </filter>
        </defs>
        <g className="stroke-control-line/70" strokeWidth={1.2} strokeLinecap="round">
          {DIAL_TICKS.map((tick) => <line key={`${tick.x1} ${tick.y1}`} {...tick} />)}
        </g>
        {lit && (
          <path
            d={lit.path}
            data-slot="dial-halo"
            fill={`url(#${id}-halo)`}
            stroke={`url(#${id}-halo)`}
            strokeWidth={DIAL_CORNER * 2 + 7}
            strokeLinejoin="round"
            filter={`url(#${id}-blur)`}
          />
        )}
        {segments.map((segment, index) => {
          const shape = shapes[index]
          if (!shape) return null
          const { key, icon: Icon } = segment
          const on = index === at
          const [fill, ink] = paintOf(segment, on)
          return (
            <g
              key={key}
              data-slot="dial-segment"
              data-active={on || undefined}
              onPointerEnter={() => onPoint?.(key)}
              onClick={onPick ? () => onPick(key) : undefined}
              className={cn(onPick && "cursor-pointer")}
            >
              <path
                d={shape.path}
                strokeWidth={DIAL_CORNER * 2}
                strokeLinejoin="round"
                className={cn("transition-[fill,stroke] duration-150 motion-reduce:transition-none", fill)}
              />
              <g transform={`translate(${shape.x} ${shape.y})`}>
                <Icon
                  x={-9} y={-9} width={18} height={18}
                  className={cn(iconClassName, ink)}
                />
              </g>
            </g>
          )
        })}
      </svg>
      {/* Le moyeu : du texte à sa vraie taille, quelle que soit celle de la roue. */}
      <div className="pointer-events-none absolute inset-[30%] flex flex-col items-center justify-center rounded-full bg-card text-center shadow-raised">
        {children}
      </div>
    </div>
  )
}
