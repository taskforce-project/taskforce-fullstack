import type { ReactNode } from "react"
import { ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"

const SUMMARY = {
  // Une ligne parmi le texte : soulignée comme un lien, avec le chevron qui dit qu'elle s'ouvre sur place.
  line: "-ml-1 w-fit gap-1 text-xs font-medium text-foreground underline decoration-foreground/50 underline-offset-4 hover:decoration-foreground",
  // Une rangée sur toute la largeur : un titre, et à droite ce qui se sait sans ouvrir.
  row: "min-h-control w-full gap-2 bg-block-soft px-3 py-2 text-sm font-medium text-foreground hover:bg-block-hover",
} as const

/**
 * Le repli, le même partout : ce qui compte se lit d'abord, le détail descend d'un niveau et s'ouvre sur place, d'un clic.
 * `line` : une ligne dans un texte (« Learn more », « Show the command ») ; `row` : une rangée sur toute la largeur, avec
 * `aside` à droite (un nombre, un état) qui se lit sans ouvrir.
 *
 * C'est un vrai `<details>` : la recherche du navigateur trouve ce qui est replié et l'ouvre. `open` et `onOpenChange` le
 * pilotent de dehors ; sinon il se souvient seul, à partir de `defaultOpen`.
 */
export function Fold({ title, aside, variant = "line", open, defaultOpen = false, onOpenChange, className, contentClassName, children }: Readonly<{
  title: ReactNode
  aside?: ReactNode
  variant?: keyof typeof SUMMARY
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  contentClassName?: string
  children: ReactNode
}>) {
  return (
    <details data-slot="fold" open={open ?? defaultOpen} onToggle={(e) => onOpenChange?.(e.currentTarget.open)} className={cn("min-w-0", className)}>
      <summary
        className={cn(
          "flex cursor-pointer list-none items-center rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [&::-webkit-details-marker]:hidden",
          SUMMARY[variant],
        )}
      >
        {/* Le chevron ne suit que son propre repli, jamais celui qui l'entoure. */}
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform [[open]>summary>&]:rotate-90" />
        <span className={cn(variant === "row" && "min-w-0 flex-1")}>{title}</span>
        {aside !== undefined && <span className="shrink-0 text-xs font-normal text-muted-foreground">{aside}</span>}
      </summary>
      <div className={cn(variant === "row" ? "px-3 pb-1 pt-3" : "pt-2", contentClassName)}>{children}</div>
    </details>
  )
}
