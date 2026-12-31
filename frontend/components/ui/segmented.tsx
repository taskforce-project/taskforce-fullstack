"use client"

import type { KeyboardEvent, ReactNode } from "react"

import { cn } from "@/lib/utils"

export interface SegmentedOption<T extends string> {
  readonly value: T
  readonly label: string
  readonly count?: number
  /** Une icône à la place du mot : le mot reste lu par un lecteur d'écran, et dans la bulle. */
  readonly icon?: ReactNode
}

const STEP: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

/**
 * Un choix parmi quelques-uns qui se valent, toujours tous visibles : filtrer une liste, choisir une échelle, une vue. Le
 * choisi se pose en clair ; le noir plein reste à l'endroit où l'on est et à l'action de la page. Tab y entre une fois,
 * les flèches choisissent.
 */
export function Segmented<T extends string>({ label, options, value, onChange, size = "default", className }: Readonly<{
  label: string
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  size?: "default" | "sm"
  className?: string
}>) {
  const chosen = options.findIndex((option) => option.value === value)

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = STEP[event.key]
    if (step === undefined) return
    event.preventDefault()
    event.stopPropagation()
    const at = (Math.max(chosen, 0) + step + options.length) % options.length
    const next = options[at]
    if (!next) return
    onChange(next.value)
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[at]?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-slot="segmented"
      onKeyDown={onKeyDown}
      className={cn(
        "flex w-fit max-w-full shrink-0 items-center overflow-x-auto rounded-full bg-soft p-0.5 [scrollbar-width:none]",
        size === "sm" ? "h-control-sm" : "h-control",
        className,
      )}
    >
      {options.map((option, i) => {
        const on = i === chosen
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={option.icon ? option.label : undefined}
            title={option.icon ? option.label : undefined}
            tabIndex={on || (chosen < 0 && i === 0) ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex h-full shrink-0 items-center gap-1.5 rounded-full text-xs font-medium whitespace-nowrap outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none [&_svg]:size-4",
              option.icon ? "px-2" : "px-3",
              on ? "bg-card text-foreground shadow-card dark:bg-block-hover" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.icon ?? option.label}
            {option.count !== undefined && <span className="font-normal tabular-nums text-muted-foreground">{option.count}</span>}
          </button>
        )
      })}
    </div>
  )
}
