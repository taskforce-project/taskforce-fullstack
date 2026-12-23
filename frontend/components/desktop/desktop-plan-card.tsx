"use client"

import { useEffect, useRef } from "react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cardLines, planName } from "@/lib/desktop-license"
import { useLicenseStore } from "@/lib/store/license-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * L'offre du poste, dans Réglages > Compte de l'app desktop : gratuite pour une personne seule, l'équipe sinon, avec son
 * échéance (le CEO, 06/12/2026). La licence est vérifiée par le backend local, sans réseau. Des lignes fantômes le temps
 * de la lire, une ligne discrète si elle n'a pas pu l'être, avec de quoi la relire tout de suite. Relue après un échec,
 * l'offre prend le focus du bouton qui disparaît, au lieu de le laisser tomber sur la page entière, et vient dans la vue :
 * plus haute que la ligne qu'elle remplace, elle peut finir sous le bord des réglages. Sa marge de défilement garde son
 * anneau de focus entier dans la vue.
 */
export function DesktopPlanCard() {
  const t = usePreferencesStore((s) => s.t.desktopLicense)
  const status = useLicenseStore((s) => s.status)
  const failed = useLicenseStore((s) => s.failed)
  const load = useLicenseStore((s) => s.load)
  const plan = useRef<HTMLDivElement>(null)
  const retried = useRef(false)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!status || !retried.current) return
    retried.current = false
    plan.current?.focus({ preventScroll: true })
    plan.current?.scrollIntoView({ block: "nearest" })
  }, [status])

  const tryAgain = async () => {
    retried.current = true
    if ((await load()) === null) retried.current = false
  }

  if (!status && failed) {
    return (
      <p className="text-sm text-muted-foreground">
        {t.unreadable}{" "}
        <Button variant="link" className="h-auto p-0 align-baseline text-ink-blue underline" onClick={() => void tryAgain()}>
          {t.tryAgain}
        </Button>
      </p>
    )
  }
  if (!status) {
    return (
      <div className="flex flex-col gap-1.5 py-0.5" aria-hidden>
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
    )
  }
  return (
    <div
      ref={plan}
      tabIndex={-1}
      className="flex scroll-m-1 flex-col gap-1 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <p className="text-sm text-foreground">{planName(t, status)}</p>
      {cardLines(t, status).map((line) => (
        <p key={line} className="text-sm text-muted-foreground">{line}</p>
      ))}
    </div>
  )
}
