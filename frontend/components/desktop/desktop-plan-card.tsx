"use client"

import { useEffect } from "react"

import { Skeleton } from "@/components/ui/skeleton"
import { cardLines, planName } from "@/lib/desktop-license"
import { useLicenseStore } from "@/lib/store/license-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * L'offre du poste, dans Réglages > Compte de l'app desktop : gratuite pour une personne seule, l'équipe sinon, avec son
 * échéance (le CEO, 06/12/2026). La licence est vérifiée par le backend local, sans réseau. Des lignes fantômes le temps
 * de la lire, une ligne discrète si elle n'a pas pu l'être.
 */
export function DesktopPlanCard() {
  const t = usePreferencesStore((s) => s.t.desktopLicense)
  const status = useLicenseStore((s) => s.status)
  const failed = useLicenseStore((s) => s.failed)
  const load = useLicenseStore((s) => s.load)

  useEffect(() => {
    void load()
  }, [load])

  if (!status && failed) return <p className="text-sm text-muted-foreground">{t.unreadable}</p>
  if (!status) {
    return (
      <div className="flex flex-col gap-1.5 py-0.5" aria-hidden>
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-foreground">{planName(t, status)}</p>
      {cardLines(t, status).map((line) => (
        <p key={line} className="text-sm text-muted-foreground">{line}</p>
      ))}
    </div>
  )
}
