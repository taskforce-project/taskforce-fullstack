"use client"

import Image from "next/image"

import { Button } from "@/components/ui/button"
import { SITE_URL } from "@/lib/config/urls"
import { useAuth } from "@/lib/contexts/auth-context"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Le cadre des pages du service en ligne (lib/account-only.ts) : ni barre latérale ni espace de travail, le travail vit
 * dans l'app desktop. La marque, de quoi obtenir l'app, la sortie, et la page du compte au centre.
 */
export function AccountShell({ children }: Readonly<{ children: React.ReactNode }>) {
  const { logout } = useAuth()
  const t = usePreferencesStore((s) => s.t.accountShell)

  return (
    <div className="min-h-svh bg-background">
      <header className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-6">
        <a href={SITE_URL} className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Image
            src="/assets/logo/logo_taskforce_tp.png"
            alt=""
            width={48}
            height={32}
            className="h-6 w-auto dark:invert"
          />
          {t.name}
        </a>
        <div className="flex items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <a href={`${SITE_URL}/download`}>{t.getTheApp}</a>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void logout()}>
            {t.signOut}
          </Button>
        </div>
      </header>
      <main className="px-4 py-8 sm:px-6 sm:py-10">{children}</main>
    </div>
  )
}
