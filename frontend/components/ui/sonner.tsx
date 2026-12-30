"use client"

import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useLayoutEffect, useState } from "react"
import { useTheme } from "next-themes"
import { Toaster as Sonner, useSonner, type ToasterProps } from "sonner"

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

/** La marge des toasts au bord de la fenêtre, et leur largeur, celles de sonner (px). */
const EDGE = 24
const TOAST_WIDTH = 356
/** L'air entre un toast et le champ de la conversation. */
const GAP = 12

/**
 * La distance au bas de la fenêtre où poser les toasts : au-dessus du champ de la conversation quand il est en bas à droite,
 * là où ils se posent ; un toast qui le couvrirait cacherait ce qu'on écrit et le bouton d'envoi. Sinon le bord.
 */
export function toastBottom(field: Pick<DOMRect, "top" | "right" | "bottom" | "width"> | null, view: Readonly<{ width: number; height: number }>): number {
  if (!field || field.width === 0) return EDGE
  const besides = field.right <= view.width - EDGE - TOAST_WIDTH
  // Au milieu de la fenêtre (une conversation qui commence), le champ laisse la place d'un toast sous lui.
  const above = view.height - field.bottom >= EDGE + 72
  return besides || above ? EDGE : Math.round(view.height - field.top) + GAP
}

/** La place des toasts, relue quand il en arrive un, et quand la fenêtre change de taille pendant qu'il est là. */
function useToastBottom(): number {
  const { toasts } = useSonner()
  const count = toasts.length
  const [bottom, setBottom] = useState(EDGE)
  useLayoutEffect(() => {
    if (count === 0) return
    const place = () => {
      const field = document.querySelector('[data-slot="composer"]')
      setBottom(toastBottom(field?.getBoundingClientRect() ?? null, { width: window.innerWidth, height: window.innerHeight }))
    }
    place()
    window.addEventListener("resize", place)
    return () => window.removeEventListener("resize", place)
  }, [count])
  return bottom
}

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()
  const bottom = useToastBottom()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      offset={{ bottom, right: EDGE }}
      mobileOffset={{ bottom: bottom === EDGE ? 16 : bottom }}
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
          "--border-radius": "0.875rem",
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
