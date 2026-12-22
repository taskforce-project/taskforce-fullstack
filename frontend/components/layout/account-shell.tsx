"use client"

import Image from "next/image"

import { AppFooter } from "@/components/layout/app-footer"
import { Button } from "@/components/ui/button"
import { SITE_URL } from "@/lib/config/urls"
import { useAuth } from "@/lib/contexts/auth-context"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Le cadre des pages du service en ligne (lib/account-only.ts) : ni barre latérale ni espace de travail, le travail vit
 * dans l'app desktop. La marque, de quoi obtenir l'app, la sortie, la page du compte au centre, et le pied des pages de
 * connexion, avec la politique de confidentialité et les mentions légales.
 */
export function AccountShell({ children }: Readonly<{ children: React.ReactNode }>) {
  const { logout } = useAuth()
  const t = usePreferencesStore((s) => s.t.accountShell)

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-6">
        <a href={SITE_URL} className="flex items-center gap-2 whitespace-nowrap text-sm font-semibold text-foreground">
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
          {/* Pas sur un téléphone : l'app s'installe sur un ordinateur, et la marque tiendrait sur deux lignes. */}
          <Button asChild size="sm" variant="outline" className="hidden sm:inline-flex">
            <a href={`${SITE_URL}/download`}>{t.getTheApp}</a>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void logout()}>
            {t.signOut}
          </Button>
        </div>
      </header>
      <main className="flex-1 px-4 py-8 sm:px-6 sm:py-10">{children}</main>
      <AppFooter bleed={false} />
    </div>
  )
}
