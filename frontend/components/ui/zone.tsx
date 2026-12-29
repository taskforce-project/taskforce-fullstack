import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * `Zone` - conteneur encadré à sémantique de couleur, façon « Danger Zone » de GitHub, réutilisable pour
 * toute mise en garde ou action sensible (suppression, opération CRUD globale…). Un seul composant, plusieurs
 * variantes (`danger` / `warning` / `info` / `success` / `neutral`) pour rester cohérent partout : on choisit
 * la variante, on remplit avec le contenu (texte + action). En-tête optionnel (titre + description).
 *
 * <p>Contraste avec les sections de réglages « card-less » : ici on VEUT une boîte, précisément parce que
 * l'action est sensible et doit se distinguer visuellement du reste du panneau.</p>
 */
type ZoneVariant = "neutral" | "info" | "success" | "warning" | "danger"

/** Le fond teinté de l'en-tête, par variante : la zone se reconnaît à lui, sans cadre de couleur. */
const HEADER_TINT: Record<ZoneVariant, string> = {
  neutral: "bg-muted",
  info: "bg-tint-blue",
  success: "bg-tint-green",
  warning: "bg-tint-yellow",
  danger: "bg-tint-red",
}

/** Couleur du titre par variante. */
const TITLE_TINT: Record<ZoneVariant, string> = {
  neutral: "text-foreground",
  info: "text-ink-blue",
  success: "text-ink-green",
  warning: "text-ink-yellow",
  danger: "text-ink-red",
}

export interface ZoneProps extends React.ComponentProps<"section"> {
  readonly variant?: ZoneVariant
  readonly title?: string
  readonly description?: string
  /** Classe du corps (padding par défaut `px-5 py-4`). */
  readonly bodyClassName?: string
}

export function Zone({
  variant = "neutral",
  title,
  description,
  className,
  bodyClassName,
  children,
  ...props
}: ZoneProps) {
  return (
    <section className={cn("overflow-hidden rounded-xl shadow-card", className)} {...props}>
      {title && (
        <div className={cn("px-5 py-3.5", HEADER_TINT[variant])}>
          <h3 className={cn("text-sm font-semibold", TITLE_TINT[variant])}>{title}</h3>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
      )}
      <div className={cn("px-5 py-4", bodyClassName)}>{children}</div>
    </section>
  )
}
