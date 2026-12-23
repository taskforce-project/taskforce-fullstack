"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cardLines, planName } from "@/lib/desktop-license"
import { useLicenseStore } from "@/lib/store/license-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Le temps que « Trying again… » reste au moins à l'écran : une lecture qui échoue tout de suite le remplacerait avant
 * qu'on l'ait vu, et la ligne semblerait ne pas avoir bougé.
 */
export const SHOW_READING_MS = 600

/**
 * L'offre du poste, dans Réglages > Compte de l'app desktop : gratuite pour une personne seule, l'équipe sinon, avec son
 * échéance (le CEO, 06/12/2026). La licence est vérifiée par le backend local, sans réseau. Des lignes fantômes le temps
 * de la lire, une ligne discrète si elle n'a pas pu l'être, avec de quoi la relire tout de suite. La ligne est une zone
 * annoncée (`role="status"`) : elle dit la nouvelle lecture, le bouton inactif le temps qu'elle dure, puis un nouvel
 * échec, pas avant que la nouvelle lecture ait pu se lire (cf. {@link SHOW_READING_MS}). Inactif, le bouton garde le
 * focus (`aria-disabled`, pas `disabled`). Relue après un échec, par ce bouton ou ailleurs (un signal de la coque, le
 * retour sur la fenêtre), l'offre prend le focus du bouton qui disparaît s'il l'avait encore, au lieu de le laisser
 * tomber sur la page entière ; un focus mis ailleurs entre-temps y reste. Elle vient alors dans la vue : plus haute que
 * la ligne qu'elle remplace, elle peut finir sous le bord des réglages. Sa marge de défilement garde son anneau de focus
 * entier dans la vue.
 */
export function DesktopPlanCard() {
  const t = usePreferencesStore((s) => s.t.desktopLicense)
  const status = useLicenseStore((s) => s.status)
  const failed = useLicenseStore((s) => s.failed)
  const load = useLicenseStore((s) => s.load)
  const plan = useRef<HTMLDivElement>(null)
  // Le focus était sur « Try again » quand la ligne a disparu : l'offre qui la remplace le prend.
  const focusWasOnRetry = useRef(false)
  // React détache la ref du bouton avant de l'ôter de la page : le focus y est encore, ou non.
  const retryButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      focusWasOnRetry.current = document.activeElement === button
    }
  }, [])
  // La nouvelle lecture demandée par la personne : en cours, puis son échec.
  const [retry, setRetry] = useState<"reading" | "failed" | null>(null)

  useEffect(() => {
    void load()
  }, [load])

  useLayoutEffect(() => {
    if (!status || !focusWasOnRetry.current) return
    focusWasOnRetry.current = false
    plan.current?.focus({ preventScroll: true })
    plan.current?.scrollIntoView({ block: "nearest" })
  }, [status])

  const tryAgain = async () => {
    if (retry === "reading") return
    setRetry("reading")
    const shown = new Promise((resolve) => setTimeout(resolve, SHOW_READING_MS))
    const read = await load()
    if (read === null) await shown
    setRetry(read === null ? "failed" : null)
  }

  if (!status && failed) {
    const reading = retry === "reading"
    const line = reading ? t.tryingAgain : retry === "failed" ? t.stillUnreadable : t.unreadable
    return (
      <p className="text-sm text-muted-foreground">
        <span role="status">{line}</span>{" "}
        <Button
          ref={retryButton}
          variant="link"
          className="h-auto p-0 align-baseline text-ink-blue underline aria-disabled:cursor-default aria-disabled:opacity-50"
          aria-disabled={reading || undefined}
          onClick={() => void tryAgain()}
        >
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
