"use client"

import type { Ref } from "react"
import Link from "next/link"
import { ArrowLeft } from "lucide-react"

import { PaneLink } from "@/components/layout/pane-link"
import { Button } from "@/components/ui/button"
import { fillText } from "@/lib/delivery/result-card"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"

/**
 * Le retour, le même partout : une flèche et le nom de l'endroit où l'on revient (« Integrations »), sur le fond d'un
 * bouton secondaire. Toujours en haut à gauche du contenu, seul sur sa ligne ou en tête de la barre du haut, jamais parmi
 * d'autres boutons. Un lecteur d'écran lit « Back to Integrations ».
 *
 * `href` : un lien, qui s'ouvre aussi dans un autre onglet ; avec `open`, un clic simple passe par le geste de la fenêtre
 * ({@link PaneLink}). Sans `href`, un bouton, et `onClick` ramène.
 */
export function BackButton({ place, href, open, onClick, buttonRef, disabled, className }: Readonly<{
  place: string
  href?: string
  open?: () => void
  onClick?: () => void
  buttonRef?: Ref<HTMLButtonElement>
  disabled?: boolean
  className?: string
}>) {
  const label = usePreferencesStore((s) => fillText(s.t.common.backTo, { place }))
  const inside = (
    <>
      <ArrowLeft aria-hidden="true" />
      <span className="truncate">{place}</span>
    </>
  )
  const look = { variant: "secondary", className: cn("max-w-full shrink-0", className) } as const
  if (href !== undefined) {
    return (
      <Button asChild {...look}>
        {open ? <PaneLink href={href} open={open} aria-label={label}>{inside}</PaneLink> : <Link href={href} aria-label={label}>{inside}</Link>}
      </Button>
    )
  }
  return <Button ref={buttonRef} type="button" {...look} onClick={onClick} disabled={disabled} aria-label={label}>{inside}</Button>
}
