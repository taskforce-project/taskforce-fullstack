"use client"

import { AccountDeletion, AccountInfo, SECTIONS, SettingsPanels } from "@/app/(protected)/[workspace]/settings/page"
import { DataExport } from "@/components/settings/data-export"
import { ACCOUNT_ONLY } from "@/lib/account-only"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/** Le nom d'une section des réglages, titre de son bloc sur cette page. */
const sectionLabel = (key: string) => SECTIONS.find((section) => section.key === key)?.label ?? key

/**
 * Compte TaskForce, hors de tout espace de travail : adresse, mot de passe, double authentification, passkeys, ordinateurs
 * connectés à l'app desktop, ses données, puis son effacement, en dernier. L'app desktop ouvre cette page (« Manage
 * account online ») : un compte créé depuis l'app n'a pas d'espace de travail en ligne, et n'a pas à passer par
 * l'onboarding de la webapp pour la voir. Le service en ligne n'a que cette page (lib/account-only.ts).
 */
export default function AccountPage() {
  const t = usePreferencesStore((s) => s.t.accountPage)

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-8">
      <div>
        <h1 className="text-xl font-semibold text-foreground">{t.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{ACCOUNT_ONLY ? t.accountOnly : t.withWebApp}</p>
      </div>
      {/* Un titre de niveau 2 par section, pour les lecteurs d'écran : les blocs des réglages ont des titres de niveau 3. */}
      <section aria-labelledby="account-section" className="flex flex-col gap-4">
        <h2 id="account-section" className="sr-only">{sectionLabel("account")}</h2>
        <AccountInfo />
      </section>
      <section aria-labelledby="security-section" className="flex flex-col gap-4">
        <h2 id="security-section" className="sr-only">{sectionLabel("security")}</h2>
        <SettingsPanels active="security" />
      </section>
      <section aria-labelledby="data-section" className="flex flex-col gap-4">
        <h2 id="data-section" className="sr-only">{t.yourData}</h2>
        <div className="rounded-xl border border-border bg-card p-5">
          <DataExport description={t.exportHolds} />
        </div>
        <AccountDeletion />
      </section>
    </div>
  )
}
