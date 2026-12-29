import { Fragment, type ReactNode } from "react"
import Link from "next/link"
import { ArrowLeft } from "lucide-react"

import { ACCOUNT_HOME } from "@/lib/account-only"
import { analyticsConfigured } from "@/lib/analytics/consent"
import { CONSTANTS_EN } from "@/lib/constants_en"

const t = CONSTANTS_EN.accountPrivacy
const CONTACT = "contact@taskforce-project.fr"
const LINK = "text-foreground underline underline-offset-2"

/** Les liens d'une phrase, écrits entre accolades dans les textes. */
const LINKS: Record<string, ReactNode> = {
  "{contact}": <a href={`mailto:${CONTACT}`} className={LINK}>{CONTACT}</a>,
  "{account}": <Link href={ACCOUNT_HOME} className={LINK}>{t.accountLink}</Link>,
  "{cnil}": <a href="https://www.cnil.fr" target="_blank" rel="noopener noreferrer" className={LINK}>cnil.fr</a>,
}

function Text({ children }: Readonly<{ children: string }>) {
  return (
    <p>
      {children.split(/(\{\w+\})/).map((part, index) => (
        // Les morceaux d'une phrase fixe : leur place les désigne.
        <Fragment key={index}>{LINKS[part] ?? part}</Fragment>
      ))}
    </p>
  )
}

function Terms({ items }: Readonly<{ items: readonly Readonly<{ term: string; text: string }>[] }>) {
  return (
    <ul className="list-disc space-y-1.5 pl-5">
      {items.map(({ term, text }) => (
        <li key={term}>
          <strong className="text-foreground">{term}</strong>: {text}
        </li>
      ))}
    </ul>
  )
}

function Section({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <section className="space-y-2">
      <h2 className="mb-3 text-lg font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  )
}

/**
 * Politique de confidentialité du seul service que TaskForce fait tourner : les comptes (docker-compose.cloud.yml). Le
 * travail vit dans l'app desktop, qui a la sienne (DesktopLegal). Les textes suivent ce que fait le service, et le guide de
 * qui l'installe donne les mêmes durées (ops/cloud/README.md, « What it keeps about people »).
 */
export function AccountPrivacy() {
  // La mesure d'audience n'existe que dans un build qui en a la clé : celui du service en ligne n'en a pas.
  const measured = analyticsConfigured()

  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto max-w-3xl px-6 py-12">
        <Link
          href="/"
          className="mb-8 inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t.back}
        </Link>

        <h1 className="mb-2 text-3xl font-bold text-foreground">{t.title}</h1>
        <p className="mb-10 text-sm text-muted-foreground">{t.updated}</p>

        <div className="space-y-8 text-sm leading-relaxed text-muted-foreground">
          <Text>{t.scope}</Text>

          <Section title={t.controllerTitle}>
            <Text>{t.controller}</Text>
          </Section>

          <Section title={t.collectTitle}>
            <Terms items={t.collect} />
          </Section>

          <Section title={t.basisTitle}>
            <Terms items={t.basis} />
          </Section>

          <Section title={t.browserTitle}>
            <Text>{t.browser}</Text>
            <Terms items={t.browserKeeps} />
            <Text>{measured ? t.measured : t.notMeasured}</Text>
          </Section>

          <Section title={t.sharingTitle}>
            <Text>{t.sharing}</Text>
            <Terms items={measured ? [...t.sharedWith, t.postHog] : t.sharedWith} />
            <Text>{t.social}</Text>
          </Section>

          <Section title={t.retentionTitle}>
            <Terms items={t.retention} />
          </Section>

          <Section title={t.rightsTitle}>
            <Text>{t.rights}</Text>
            <Terms items={t.rightsList} />
            <Text>{t.rightsHow}</Text>
          </Section>

          <Section title={t.securityTitle}>
            <Text>{t.security}</Text>
          </Section>

          <Section title={t.complaintsTitle}>
            <Text>{t.complaints}</Text>
          </Section>

          <Section title={t.changesTitle}>
            <Text>{t.changes}</Text>
          </Section>
        </div>
      </div>
    </main>
  )
}
