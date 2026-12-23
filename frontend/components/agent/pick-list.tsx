"use client"

import { useEffect, useRef } from "react"
import { CircleDot, FolderKanban, Sparkles, User, type LucideIcon } from "lucide-react"

import type { PickOption } from "@/lib/cortex/composer-picker"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"

const ICONS: Record<PickOption["group"], LucideIcon> = {
  issues: CircleDot,
  people: User,
  projects: FolderKanban,
  gestures: Sparkles,
}

const ORDER: readonly PickOption["group"][] = ["issues", "people", "projects", "gestures"]

/** L'id du DOM d'une option, que le champ nomme comme l'option active (`aria-activedescendant`). */
export const optionDomId = (listId: string, option: PickOption): string => `${listId}-${option.id.replace(/[^\w-]/g, "-")}`

/**
 * Une liste du compositeur (R123) : les issues, les personnes, les projets ou les gestes que propose ce qui est tapé,
 * rangés par groupe, au-dessus du compositeur. Le clavier d'abord : le champ garde le focus et nomme l'option active ;
 * la souris choisit aussi, sans voler le focus au champ. Un choix remplit le compositeur, il n'envoie rien. L'option
 * active au clavier reste en vue : la liste défile jusqu'à elle.
 */
export function PickList({ id, options, active, searching, onPick, onActive, className }: Readonly<{
  id: string
  options: readonly PickOption[]
  /** L'option active au clavier, son index dans `options`. */
  active: number
  searching?: boolean
  onPick: (option: PickOption) => void
  onActive: (index: number) => void
  className?: string
}>) {
  const t = usePreferencesStore((s) => s.t.conversation)
  const groups = ORDER.filter((group) => options.some((option) => option.group === group))
  const listRef = useRef<HTMLDivElement>(null)
  // L'option que la souris vient de rendre active : elle est sous le pointeur, déjà en vue, la liste ne bouge pas.
  const pointed = useRef(false)
  const activeOption = options[active]
  const activeDomId = activeOption ? optionDomId(id, activeOption) : null

  // Seule la liste défile : `scrollIntoView` ferait aussi défiler les conteneurs de l'app, même ceux qui masquent leur
  // débordement, et décalerait la fenêtre quand la liste dépasse en haut.
  useEffect(() => {
    if (pointed.current) {
      pointed.current = false
      return
    }
    const list = listRef.current
    const option = activeDomId ? document.getElementById(activeDomId) : null
    if (!list || !option) return
    const top = list.getBoundingClientRect().top + list.clientTop
    const bottom = top + list.clientHeight
    const box = option.getBoundingClientRect()
    // La première option d'un groupe ramène aussi le titre du groupe, juste au-dessus d'elle.
    const before = option.previousElementSibling
    const reach = before && before.getAttribute("role") !== "option" ? before.getBoundingClientRect().top : box.top
    if (reach < top) list.scrollTop -= top - reach
    else if (box.bottom > bottom) list.scrollTop += box.bottom - bottom
  }, [activeDomId])

  return (
    <div
      ref={listRef}
      id={id}
      role="listbox"
      aria-label={t.listLabel}
      className={cn("max-h-72 overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg", className)}
    >
      {options.length === 0 && (
        <p className="px-2 py-1.5 text-sm text-muted-foreground">{searching ? t.searching : t.attachNone}</p>
      )}
      {groups.map((group) => {
        const Icon = ICONS[group]
        return (
          <div key={group} role="group" aria-label={t[group]}>
            <p className="px-2 pb-0.5 pt-1.5 text-xs font-medium text-muted-foreground" aria-hidden="true">{t[group]}</p>
            {options.map((option, index) => option.group !== group ? null : (
              <div
                key={option.id}
                id={optionDomId(id, option)}
                role="option"
                aria-selected={index === active}
                // Le champ garde le focus : la souris choisit sans le lui prendre.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onPick(option)}
                onMouseEnter={() => {
                  if (index !== active) pointed.current = true
                  onActive(index)
                }}
                className={cn(
                  "flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm transition-colors duration-150 motion-reduce:transition-none",
                  // L'option qu'Entrée choisirait : un filet à gauche, à 3:1 au moins sur son fond et sur la liste.
                  index === active ? "bg-tint-blue text-foreground shadow-[inset_3px_0_0_var(--ink-blue)]" : "text-foreground/90",
                )}
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="shrink-0 font-medium">{option.label}</span>
                {option.detail && <span className="min-w-0 truncate text-muted-foreground">{option.detail}</span>}
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}
