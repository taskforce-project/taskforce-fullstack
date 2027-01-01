"use client"

import type { ReactNode, Ref } from "react"

import { Fold } from "@/components/ui/fold"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"

const SIZES = {
  page: { as: "h2", title: "text-title", gap: "gap-1.5" },
  section: { as: "h3", title: "text-section", gap: "gap-1" },
  group: { as: "h4", title: "text-sm font-semibold", gap: "gap-0.5" },
} as const

/**
 * L'en-tête d'un endroit, le même partout : un titre, une phrase qui dit à quoi il sert, l'action à droite. Trois tailles :
 * `page` (22 px, un seul par page), `section` (17 px), `group` (14 px, dans une section).
 *
 * L'aide longue ne pousse pas le contenu vers le bas : `help` se replie derrière « Learn more » (`helpLabel` pour un autre
 * mot) et s'ouvre sur place. `headingRef` : le titre peut prendre le focus, quand un lien y amène.
 */
export function SectionHeader({ title, description, help, helpLabel, actions, icon, count, size = "section", as, id, headingRef, danger = false, className }: Readonly<{
  title: ReactNode
  description?: ReactNode
  help?: ReactNode
  helpLabel?: string
  actions?: ReactNode
  icon?: ReactNode
  count?: number
  size?: keyof typeof SIZES
  as?: "h1" | "h2" | "h3" | "h4" | "h5"
  id?: string
  headingRef?: Ref<HTMLHeadingElement>
  danger?: boolean
  className?: string
}>) {
  const learnMore = usePreferencesStore((s) => s.t.common.learnMore)
  const look = SIZES[size]
  const Heading = as ?? look.as
  return (
    <div data-slot="section-header" className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-3", className)}>
      <div className={cn("flex min-w-0 flex-1 basis-60 flex-col", look.gap)}>
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <Heading
            id={id}
            ref={headingRef}
            tabIndex={headingRef ? -1 : undefined}
            // L'anneau ne se voit que sur un titre qui a le focus, donc jamais sur un titre qui ne peut pas le prendre.
            className={cn(
              "min-w-0 text-balance rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              look.title,
              danger ? "text-ink-red" : "text-foreground",
            )}
          >
            {title}
          </Heading>
          {count !== undefined && <span className="text-sm tabular-nums text-muted-foreground">{count.toLocaleString("en-US")}</span>}
        </div>
        {description && <p className="max-w-prose text-sm text-muted-foreground">{description}</p>}
        {help && <Fold title={helpLabel ?? learnMore} contentClassName="flex max-w-prose flex-col gap-2 text-sm text-muted-foreground">{help}</Fold>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}
