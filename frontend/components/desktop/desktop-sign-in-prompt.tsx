"use client"

import { DesktopSignInQuestionDialog } from "@/components/desktop/desktop-sign-in-question"
import { Button } from "@/components/ui/button"
import { useDesktopAccountStore } from "@/lib/store/desktop-account-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Se connecter depuis l'app desktop, sans compte jusque-là (le compte est facultatif depuis le 06/12/2026). La connexion
 * se fait dans le navigateur, comme au premier lancement ; elle relie le compte au travail de cet ordinateur sans rien
 * déplacer (cf. desktop/src/profiles.ts), puis l'app se relance. Le travail ouvert se souvient-il d'un autre compte,
 * l'app le dit avant (R159, M3 de la PR 1) ; ce que la connexion trouve, elle le demande avant de l'ouvrir.
 */
export function DesktopSignInPrompt() {
  const t = usePreferencesStore((s) => s.t.desktopAccount)
  const signingIn = useDesktopAccountStore((s) => s.signingIn)
  const error = useDesktopAccountStore((s) => s.error)
  const signIn = useDesktopAccountStore((s) => s.signIn)
  const linkedEmail = useDesktopAccountStore((s) => s.profiles?.current?.email ?? "")

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        {linkedEmail ? t.linkedTo.replace("{email}", linkedEmail) : t.linkExplained}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={signingIn} onClick={() => void signIn(false)}>
          {t.signIn}
        </Button>
        <Button size="sm" variant="outline" disabled={signingIn} onClick={() => void signIn(true)}>
          {t.createAccount}
        </Button>
      </div>
      {signingIn && (
        <p role="status" className="text-xs text-muted-foreground">
          {t.continueInBrowser}
        </p>
      )}
      {error && !signingIn && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <DesktopSignInQuestionDialog />
    </div>
  )
}
