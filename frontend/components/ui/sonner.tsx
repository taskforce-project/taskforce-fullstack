"use client"

import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"

/** La teinte de l'app pour chaque toast de couleur (`richColors`). */
const RICH_HUES = { success: "green", info: "blue", warning: "yellow", error: "red" } as const

/**
 * Les toasts de couleur prennent les paires de l'app, fond teinté et encre lisible (`--tint-*`, `--ink-*` dans
 * globals.css), en clair comme en sombre. Celles de sonner restent sous les 4,5:1 de WCAG AA en clair, de 3,1:1 (alerte)
 * à 4,35:1 (erreur, information).
 */
const RICH_COLORS = Object.fromEntries(
  Object.entries(RICH_HUES).flatMap(([kind, hue]) => [
    [`--${kind}-bg`, `var(--tint-${hue})`],
    [`--${kind}-border`, `color-mix(in srgb, var(--ink-${hue}) 20%, var(--tint-${hue}))`],
    [`--${kind}-text`, `var(--ink-${hue})`],
  ]),
)

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      // Bouton (×) sur CHAQUE toast : sans lui, impossible de fermer à la main (surtout les toasts
      // persistants / empilés) - on attendait l'auto-dismiss ou on restait coincé.
      closeButton
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          ...RICH_COLORS,
        } as React.CSSProperties
      }
      // `pointer-events-auto` sur CHAQUE toast : quand un sheet/dialog Radix modal est ouvert (ex.
      // l'issue-sheet), Radix pose `body { pointer-events: none }` → le portail sonner (dans le body)
      // devenait NON cliquable (× injoignable). On réactive les événements au niveau du toast.
      toastOptions={{ className: "pointer-events-auto" }}
      {...props}
    />
  )
}

export { Toaster }
