"use client"

import { useRef, useState } from "react"

import { dayOf } from "@/components/desktop/desktop-sign-in-question"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { fillText } from "@/lib/delivery/result-card"
import type { DesktopProfileSummary } from "@/lib/desktop"
import { desktopAccountsOn } from "@/lib/desktop-accounts"
import { useDesktopAccountStore } from "@/lib/store/desktop-account-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Le travail des autres personnes, ou des autres comptes, gardé sur cet ordinateur (R159, B1 de la PR 1) : une
 * connexion qui garde un travail à part ne le perd pas, il se rouvre d'ici. Un travail relié à un compte ne se rouvre
 * qu'en se connectant à ce compte, jamais sous son identité sans elle ; un travail sans compte s'ouvre sous son nom, et
 * le bouton le dit (R159, second tour). Le rouvrir détache le compte connecté.
 *
 * Comptes en ligne éteints (lib/desktop-accounts.ts), personne ne perd son travail faute de service : un travail relié à
 * un compte s'ouvre sans connexion, après une confirmation qui nomme le compte et dit que le travail reste sur cet
 * ordinateur, son lien gardé. Rien ne s'efface (desktop/src/settings.ts, `switchProfile`). Le travail d'une version
 * d'avant que la coque a lu s'y trouve aussi, et s'ouvre de même. La confirmation fermée, le focus revient au bouton qui
 * l'a ouverte.
 */
export function DesktopOtherWork({ others }: Readonly<{ others: DesktopProfileSummary[] }>) {
  const t = usePreferencesStore((s) => s.t.desktopAccount)
  const opening = useDesktopAccountStore((s) => s.opening)
  const error = useDesktopAccountStore((s) => s.openError)
  const openProfile = useDesktopAccountStore((s) => s.openProfile)
  const [chosen, setChosen] = useState<DesktopProfileSummary | null>(null)
  // Comptes éteints : le travail relié à un compte qui attend la confirmation de la personne.
  const [confirming, setConfirming] = useState<DesktopProfileSummary | null>(null)
  const askedFrom = useRef<HTMLButtonElement | null>(null)
  const online = desktopAccountsOn()

  function open(profile: DesktopProfileSummary) {
    setChosen(profile)
    void openProfile(profile.id)
  }

  function ask(profile: DesktopProfileSummary, button: HTMLButtonElement) {
    if (!online && profile.email) {
      askedFrom.current = button
      setConfirming(profile)
    } else open(profile)
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-border/70 rounded-md bg-block-soft">
        {others.map((profile) => {
          const name = profile.name || t.unnamed
          const opened = dayOf(profile.lastOpened)
          const details = [profile.email, opened ? t.lastOpened.replace("{date}", opened) : ""].filter(Boolean).join(" · ")
          const signIn = online && profile.needsSignIn === true
          const label = signIn
            ? t.signInToOpenLabel.replace("{email}", profile.email).replace("{name}", name)
            : t.openAs.replace("{name}", name)
          // The accessible name starts with the text on the button, then names the account (WCAG 2.5.3).
          const accessible = !signIn && !online && profile.email ? t.openAsLabel.replace("{name}", name).replace("{email}", profile.email) : label
          return (
            <li key={profile.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{name}</p>
                {details && <p className="truncate text-xs text-muted-foreground">{details}</p>}
              </div>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                disabled={opening}
                aria-label={accessible}
                onClick={(event) => ask(profile, event.currentTarget)}
              >
                {signIn ? t.signInToOpen : label}
              </Button>
            </li>
          )
        })}
      </ul>
      {opening && (
        <p role="status" className="text-xs text-muted-foreground">
          {online && chosen?.needsSignIn ? t.continueInBrowser : t.opening}
        </p>
      )}
      {error && !opening && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            askedFrom.current?.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{fillText(t.openLinkedTitle, { email: confirming?.email ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t.openLinked}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirming) open(confirming)
                setConfirming(null)
              }}
            >
              {t.openIt}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
