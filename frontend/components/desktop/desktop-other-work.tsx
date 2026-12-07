"use client"

import { dayOf } from "@/components/desktop/desktop-sign-in-question"
import { Button } from "@/components/ui/button"
import type { DesktopProfileSummary } from "@/lib/desktop"
import { useDesktopAccountStore } from "@/lib/store/desktop-account-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Le travail des autres personnes, ou des autres comptes, gardé sur cet ordinateur (R159, B1 de la PR 1) : une
 * connexion qui garde un travail à part ne le perd pas, il se rouvre d'ici. Le rouvrir détache le compte connecté.
 */
export function DesktopOtherWork({ others }: Readonly<{ others: DesktopProfileSummary[] }>) {
  const t = usePreferencesStore((s) => s.t.desktopAccount)
  const opening = useDesktopAccountStore((s) => s.opening)
  const error = useDesktopAccountStore((s) => s.openError)
  const openProfile = useDesktopAccountStore((s) => s.openProfile)

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-border/70 rounded-md border border-border/70">
        {others.map((profile) => {
          const name = profile.name || t.unnamed
          const opened = dayOf(profile.lastOpened)
          const details = [profile.email, opened ? t.lastOpened.replace("{date}", opened) : ""].filter(Boolean).join(" · ")
          return (
            <li key={profile.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{name}</p>
                {details && <p className="truncate text-xs text-muted-foreground">{details}</p>}
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={opening}
                aria-label={`${t.open} ${name}`}
                onClick={() => void openProfile(profile.id)}
              >
                {t.open}
              </Button>
            </li>
          )
        })}
      </ul>
      {opening && (
        <p role="status" className="text-xs text-muted-foreground">
          {t.opening}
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
