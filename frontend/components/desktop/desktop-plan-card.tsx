"use client"

import { useEffect } from "react"

import { keepsLine, organizationLine, planName, validityLine } from "@/lib/desktop-license"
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
  const organization = organizationLine(t, status)
  const keeps = keepsLine(t, status)
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-foreground">{planName(t, status)}</p>
      {organization && <p className="text-sm text-muted-foreground">{organization}</p>}
      <p className="text-sm text-muted-foreground">{validityLine(t, status)}</p>
      {keeps && <p className="text-sm text-muted-foreground">{keeps}</p>}
    </div>
  )
}
