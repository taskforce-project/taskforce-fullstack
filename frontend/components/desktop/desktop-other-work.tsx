"use client"

import { useState } from "react"

import { dayOf } from "@/components/desktop/desktop-sign-in-question"
import { Button } from "@/components/ui/button"
import type { DesktopProfileSummary } from "@/lib/desktop"
import { useDesktopAccountStore } from "@/lib/store/desktop-account-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Le travail des autres personnes, ou des autres comptes, gardé sur cet ordinateur (R159, B1 de la PR 1) : une
 * connexion qui garde un travail à part ne le perd pas, il se rouvre d'ici. Un travail relié à un compte ne se rouvre
 * qu'en se connectant à ce compte, jamais sous son identité sans elle ; un travail sans compte s'ouvre sous son nom, et
 * le bouton le dit (R159, second tour). Le rouvrir détache le compte connecté.
 */
export function DesktopOtherWork({ others }: Readonly<{ others: DesktopProfileSummary[] }>) {
  const t = usePreferencesStore((s) => s.t.desktopAccount)
  const opening = useDesktopAccountStore((s) => s.opening)
  const error = useDesktopAccountStore((s) => s.openError)
  const openProfile = useDesktopAccountStore((s) => s.openProfile)
  const [chosen, setChosen] = useState<DesktopProfileSummary | null>(null)

  function open(profile: DesktopProfileSummary) {
    setChosen(profile)
    void openProfile(profile.id)
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-border/70 rounded-md border border-border/70">
        {others.map((profile) => {
          const name = profile.name || t.unnamed
          const opened = dayOf(profile.lastOpened)
          const details = [profile.email, opened ? t.lastOpened.replace("{date}", opened) : ""].filter(Boolean).join(" · ")
          const signIn = profile.needsSignIn === true
          const label = signIn
            ? t.signInToOpenLabel.replace("{email}", profile.email).replace("{name}", name)
            : t.openAs.replace("{name}", name)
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
                aria-label={label}
                onClick={() => open(profile)}
              >
                {signIn ? t.signInToOpen : label}
              </Button>
            </li>
          )
        })}
      </ul>
      {opening && (
        <p role="status" className="text-xs text-muted-foreground">
          {chosen?.needsSignIn ? t.continueInBrowser : t.opening}
        </p>
      )}
      {error && !opening && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
