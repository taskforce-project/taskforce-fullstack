"use client"

import { SECTIONS, SettingsPanels } from "@/app/(protected)/[workspace]/settings/page"

/** Le nom d'une section des réglages, titre de son bloc sur cette page. */
const sectionLabel = (key: string) => SECTIONS.find((section) => section.key === key)?.label ?? key

/**
 * Compte TaskForce, hors de tout espace de travail : adresse, mot de passe, double authentification, passkeys et
 * ordinateurs connectés à l'app desktop. L'app desktop ouvre cette page (« Manage your account ») : un compte créé
 * depuis l'app n'a pas d'espace de travail en ligne, et n'a pas à passer par l'onboarding de la webapp pour la voir.
 */
export default function AccountPage() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-8">
      <div>
        <h1 className="text-xl font-semibold text-foreground">Your TaskForce account</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          The same account in the web app and in the desktop app.
        </p>
      </div>
      {/* Un titre de niveau 2 par section, pour les lecteurs d'écran : les blocs des réglages ont des titres de niveau 3. */}
      <section aria-labelledby="account-section" className="flex flex-col gap-4">
        <h2 id="account-section" className="sr-only">{sectionLabel("account")}</h2>
        <SettingsPanels active="account" />
      </section>
      <section aria-labelledby="security-section" className="flex flex-col gap-4">
        <h2 id="security-section" className="sr-only">{sectionLabel("security")}</h2>
        <SettingsPanels active="security" />
      </section>
    </div>
  )
}
