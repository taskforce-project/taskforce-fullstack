"use client"

import { useEffect } from "react"

import { cardLines, planName } from "@/lib/desktop-license"
import { useLicenseStore } from "@/lib/store/license-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * L'offre du poste, dans Réglages > Compte de l'app desktop : gratuite pour une personne seule, l'équipe sinon, avec son
 * échéance (le CEO, 06/12/2026). La licence est vérifiée par le backend local, sans réseau.
 */
export function DesktopPlanCard() {
  const t = usePreferencesStore((s) => s.t.desktopLicense)
  const status = useLicenseStore((s) => s.status)
  const load = useLicenseStore((s) => s.load)

  useEffect(() => {
    void load()
  }, [load])

  if (!status) return null
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-foreground">{planName(t, status)}</p>
      {cardLines(t, status).map((line) => (
        <p key={line} className="text-sm text-muted-foreground">{line}</p>
      ))}
    </div>
  )
}
