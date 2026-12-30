"use client"

import { CommandText, MarkedName } from "@/components/sheets/approval-command"
import type { PullRequestCommit, PullRequestDelivery } from "@/lib/api/delivery-service"
import { textCodes } from "@/lib/delivery/approval-command"
import { fillText } from "@/lib/delivery/result-card"
import { usePreferencesStore } from "@/lib/store/preferences-store"

const FOCUS = "rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"

const SOURCE = "whitespace-pre-wrap wrap-anywhere bg-block-soft px-2.5 py-2 font-mono text-xs leading-relaxed text-foreground"

/**
 * Ce que le runner déclare de la pull request (B2) : le commit qu'elle aura pour tête, sa base, le dépôt et sa visibilité,
 * dits comme ce qu'il dit, pas comme ce que TaskForce a vu sur GitHub.
 */
function RunnerSays({ delivery }: Readonly<{ delivery: PullRequestDelivery }>) {
  const t = usePreferencesStore((s) => s.t.missions.delivery)
  const rows: Array<[string, string]> = [
    [t.repo, delivery.repo],
    [t.base, delivery.base],
    [t.head, delivery.head],
    [t.visibility, delivery.visibility ?? t.visibilityUnknown],
  ]
  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium text-muted-foreground">{t.runnerSays}</span>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-block-soft px-2.5 py-2">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-all font-mono text-foreground [unicode-bidi:bidi-override]" dir="ltr"><MarkedName text={value} /></dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/**
 * Un texte de la pull request, en entier, chaque caractère qui ne se voit pas, sens d'écriture compris, marqué par son code ;
 * un symbole qui se voit reste lui-même. Rendu par React. Sur la
 * carte entière, il ne prend pas la molette : la page défile, et les boutons restent en vue (B3 de #609). Sur la carte
 * compacte, une boîte basse (`boxed`), son nombre de lignes à côté de l'intitulé. Un titre, d'une ligne, sans numéro (m1) ;
 * un texte d'une ligne non plus (m2 de #614).
 */
function Source({ label, text, boxed = false, numbered = true }: Readonly<{ label: string; text: string; boxed?: boolean; numbered?: boolean }>) {
  const t = usePreferencesStore((s) => s.t.missions)
  const codes = textCodes(text)
  const lines = text.split("\n").length
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-medium text-muted-foreground">
        {label}{numbered && lines > 1 && `, ${fillText(t.delivery.lines, { lines: lines.toLocaleString("en-US") })}`}
      </span>
      <pre className={`${SOURCE} ${boxed ? "max-h-48 overflow-auto" : ""} ${FOCUS}`} tabIndex={boxed ? 0 : undefined} aria-label={label}>
        <code dir="ltr">{text === "" ? <span className="text-muted-foreground">{t.delivery.empty}</span> : <CommandText text={text} numbered={numbered && lines > 1} plain />}</code>
      </pre>
      {codes.length > 0 && <p className="text-ink-yellow">{fillText(t.textUnseen, { codes: codes.join(", ") })}</p>}
    </div>
  )
}

/**
 * Les commits de la pull request, du plus ancien au plus récent, chacun son message entier : ce sont aussi des textes du
 * modèle, que la pull request montre (B2). Chacun se nomme par le début de son SHA ; la tête entière est plus bas.
 */
function Commits({ commits, boxed }: Readonly<{ commits: readonly PullRequestCommit[]; boxed: boolean }>) {
  const t = usePreferencesStore((s) => s.t.missions.delivery)
  // L'intitulé du groupe les compte, au style des autres intitulés de la pull request, pas de ses éléments (m1 de #614).
  const heading = commits.length === 1 ? t.commitsOne : fillText(t.commitsMany, { count: commits.length.toLocaleString("en-US") })
  return (
    <div className="flex min-w-0 flex-col gap-2" role="group" aria-label={heading}>
      <span className="font-semibold text-foreground">{heading}</span>
      {commits.map((commit) => (
        <Source key={commit.sha} label={fillText(t.commit, { sha: commit.sha.slice(0, 7) })} text={commit.message} boxed={boxed} />
      ))}
    </div>
  )
}

/**
 * La pull request telle qu'elle partira, là où l'on accorde (B2) : son titre et son corps en entier, le texte que GitHub
 * recevra, jamais replié, ses commits, puis ce que le runner déclare. `folded` : sur la carte compacte, derrière « Show the pull
 * request » ; `onShow` : la personne vient de l'ouvrir (la carte n'accorde la pull request qu'après).
 */
export function DeliveryPreview({ delivery, folded = false, onShow }: Readonly<{
  delivery: PullRequestDelivery
  folded?: boolean
  onShow?: () => void
}>) {
  const t = usePreferencesStore((s) => s.t.missions.delivery)
  const content = (
    <div className="flex min-w-0 flex-col gap-3 text-xs">
      <Source label={t.title} text={delivery.title} numbered={false} />
      <Source label={t.body} text={delivery.body} boxed={folded} />
      {delivery.commits && delivery.commits.length > 0 && <Commits commits={delivery.commits} boxed={folded} />}
      <RunnerSays delivery={delivery} />
    </div>
  )
  if (!folded) {
    return (
      <section className="flex min-w-0 flex-col gap-2 text-xs" aria-label={t.heading}>
        <span className="text-sm font-semibold text-foreground">{t.heading}</span>
        {content}
      </section>
    )
  }
  return (
    <details className="min-w-0 text-xs" onToggle={(e) => { if (e.currentTarget.open) onShow?.() }}>
      <summary className={`w-fit cursor-pointer text-muted-foreground hover:text-foreground ${FOCUS}`}>{t.show}</summary>
      <div className="mt-2">{content}</div>
    </details>
  )
}
