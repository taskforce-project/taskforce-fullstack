"use client"

import { useEffect, useState } from "react"
import { ExternalLink, FileCheck2, Loader2, ShieldCheck } from "lucide-react"
import { toast } from "sonner"

import { LINK } from "@/lib/utils/link"
import { Fold } from "@/components/ui/fold"
import { AgentWords } from "@/components/delivery/agent-words"
import { ChangedFilesLine } from "@/components/delivery/changed-files-line"
import { PaneLink } from "@/components/layout/pane-link"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { agentWords, fillText, missionAgentName, resultCard } from "@/lib/delivery/result-card"
import { usePaneNavigation } from "@/lib/hooks/use-pane-navigation"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useUserStore } from "@/lib/store/user-store"
import { cn } from "@/lib/utils"
import { verificationPath } from "@/lib/window/address"

/**
 * « Relire » (R78, séance n°13 ; J3, R50 ; R138, séance n°20) : la carte de résultat d'une mission finie. Elle se lit de
 * haut en bas : ce qui est rendu, ce que l'agent dit avoir fait, les contrôles tirés du dossier (jamais du résumé de
 * l'agent), ce qui changera si l'on applique, puis trois gestes : « Discard », « Try again », « Apply ». Seule la personne
 * qui a délégué tranche : les gestes ne s'affichent que pour elle, le serveur le vérifie, et la carte dit pourquoi il refuse.
 * Des tests en échec éteignent « Apply » (R87, séance n°14) : on ne passe outre que par « Apply anyway », en écrivant
 * pourquoi. Une mission qui n'a rien changé n'a rien à appliquer : le geste principal devient « Mark as done », qui termine
 * l'issue (rejeu de la 1.8.0, TESTTA-2 : « Apply » restait éteint sans dire pourquoi). Une ligne facultative dit pourquoi
 * l'on écarte, termine ou applique : la raison entre au dossier de la mission avec le geste (TF-J2-7). `embedded` : dans la
 * vue du travail, dont l'en-tête dit déjà le titre et l'état.
 */
export function MissionResultCard({ slug, issueId, issueKey, issueTitle, responsible, embedded = false }: Readonly<{
  slug: string
  issueId: number
  issueKey: string | null
  issueTitle: string
  responsible: string | null
  embedded?: boolean
}>) {
  const t = usePreferencesStore((s) => s.t.missions)
  const page = usePreferencesStore((s) => s.t.verification)
  const unconfirmed = usePreferencesStore((s) => s.t.missionSequence.lines.pullRequestUnconfirmed)
  const { openVerification } = usePaneNavigation()
  const run = useDeliveryStore((s) => s.runs[issueId])
  const activity = useDeliveryStore((s) => (run ? s.activity[run.id] : undefined))
  const error = useDeliveryStore((s) => (run ? s.resultErrors[run.id] : undefined))
  const applyRun = useDeliveryStore((s) => s.applyRun)
  const discardRun = useDeliveryStore((s) => s.discardRun)
  const markRunDone = useDeliveryStore((s) => s.markRunDone)
  const retryRun = useDeliveryStore((s) => s.retryRun)
  const downloadEvidence = useDeliveryStore((s) => s.downloadEvidence)
  // Un geste a pu changer la mission (un fichier remis) : tant qu'elle n'est pas relue, la carte ne dit pas ses tests passés.
  const reread = useDeliveryStore((s) => (run ? s.missionRereads[run.id] : undefined))
  const rereadMission = useDeliveryStore((s) => s.rereadMission)
  const watchMission = useDeliveryStore((s) => s.watchMission)
  // `id` est typé `string` mais l'API /users/me le sérialise en `number` : comparer en chaînes.
  const viewerId = useUserStore((s) => s.user?.id)
  const [busy, setBusy] = useState<Gesture | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [note, setNote] = useState("")
  const [overriding, setOverriding] = useState(false)
  const [reason, setReason] = useState("")
  // Pourquoi la personne écarte, termine ou applique : facultatif, il entre au dossier avec le geste (TF-J2-7).
  const [why, setWhy] = useState("")

  // Un fichier qui revient comme avant pendant que la carte se monte (une autre page, un retour sur la mission) : elle le sait
  // par le magasin, que le bloc des fichiers soit monté ou non.
  const runId = run?.id
  const undecided = run?.status === "DONE" && !run.outcome
  useEffect(() => {
    if (runId !== undefined && undecided) void watchMission(slug, issueId, runId)
  }, [slug, issueId, runId, undecided, watchMission])

  if (!run || run.status !== "DONE" || run.outcome) return null
  const r = t.result
  const card = resultCard(run, activity, issueKey, r, reread)
  // Apply, Apply anyway et Mark as done attendent une mission relue : ils jugent sur ses tests.
  const held = reread !== undefined
  const decides = run.startedById !== null && viewerId !== undefined && String(run.startedById) === String(viewerId)
  // Des tests lancés par le runner et en échec : « Apply » s'éteint, le serveur exige une raison pour passer outre.
  const testsFailed = run.tests?.ran === true && !run.tests.passed
  const who = [
    responsible ? fillText(r.responsible, { who: responsible }) : null,
    fillText(r.delegatedTo, { agent: missionAgentName(run, t.agent) }),
    card.minutes === null ? null : card.minutes < 1 ? r.underAMinute : fillText(r.minutes, { minutes: card.minutes }),
  ].filter(Boolean).join(" · ")

  async function act(kind: Gesture) {
    if (!run) return
    setBusy(kind)
    const said = why.trim() || undefined
    const ok = kind === "apply" ? await applyRun(slug, issueId, run.id, overriding ? reason : said)
      : kind === "discard" ? await discardRun(slug, issueId, run.id, said)
      : kind === "done" ? await markRunDone(slug, issueId, run.id, said)
      : (await retryRun(slug, issueId, run.id, note)) !== null
    setBusy(null)
    if (ok) toast.success({ apply: r.apply, discard: r.discard, done: r.markedDone, retry: r.tryAgain }[kind])
  }

  async function download(format: "json" | "md") {
    if (run) await downloadEvidence(slug, run.id, format)
  }

  return (
    <section className="flex flex-col gap-5 rounded-lg bg-card p-5 text-sm shadow-raised" aria-label={`${r.theResult}: ${issueTitle}`}>
      {!embedded && (
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-semibold text-foreground">{issueTitle}</span>
            <span className="text-xs text-muted-foreground">{who}</span>
          </div>
          <Badge className="bg-tint-green text-ink-green">{r.ready}</Badge>
        </div>
      )}

      {/* Ce qui est rendu, puis ce que l'agent en dit : le rapport se lit en premier (R138), rendu comme une description. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="text-section text-foreground">{card.delivered}</p>
        {card.notPushed && <p className="w-full text-ink-red">{card.notPushed}</p>}
        {card.pr && (
          <Button asChild variant="outline" size="sm">
            <a href={card.pr.url} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden="true" /> {r.openPullRequest}
            </a>
          </Button>
        )}
        {/* La carte se lit avant les étapes : ce qui doit retenir la main au moment d'appliquer se dit ici aussi. */}
        {card.unconfirmed && <p className="w-full break-words rounded-md bg-tint-yellow px-3 py-2 font-medium text-foreground">{unconfirmed}</p>}
      </div>

      {run.summary && (
        <Zone label={r.inItsWords}>
          <AgentWords words={agentWords(run.summary)} />
        </Zone>
      )}

      <Zone label={r.isItGood}>
        <ul className="flex flex-col gap-2">
          {card.checks.map((check) => (
            <li key={check.label} className="grid grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-2.5">
              <span aria-hidden="true" className={cn("size-2 rounded-full",
                check.ok === true ? "bg-shape-green" : check.ok === false ? "bg-shape-red" : "bg-muted-foreground/40")} />
              <span className="text-foreground">{check.label}</span>
              <span className="tabular-nums text-muted-foreground">{check.value}</span>
            </li>
          ))}
        </ul>
        <ChangedFilesLine slug={slug} run={run} nothingToApply={card.noChange} pullRequest={card.pr !== null} canRetry={reread !== "unread"} />
        {reread === "unread" && (
          <p role="alert" className="flex flex-wrap items-baseline gap-x-2 text-ink-red">
            {r.unread}
            <button type="button" className="text-foreground underline underline-offset-2"
              onClick={() => void rereadMission(slug, issueId, run.id)}>
              {r.reload}
            </button>
          </p>
        )}
        {/* La page de vérification, là où l'on juge (R208, R161 M8) : ce qui a été demandé, jugé, vérifié et décidé. */}
        <PaneLink href={verificationPath(slug, run.id)} open={() => openVerification(run.id)} title={page.openHint}
          className={cn("mt-1 inline-flex w-fit items-center gap-1.5", LINK)}>
          <ShieldCheck className="size-4" aria-hidden="true" /> {page.open}
        </PaneLink>
      </Zone>

      {card.changes.length > 0 && (
        <Zone label={card.noChange ? r.willChangeDone : r.willChange}>
          <ul className="flex flex-col gap-2 rounded-md bg-block-soft px-3 py-2.5">
            {card.changes.map((change) => (
              <li key={change.text} className="flex items-baseline justify-between gap-2">
                <span className="text-foreground">{change.text}</span>
                <span className={change.final ? "text-ink-red" : "text-ink-green"}>{change.final ? r.final : r.canBeUndone}</span>
              </li>
            ))}
          </ul>
        </Zone>
      )}

      <div className="flex flex-col gap-2">
        {!decides ? (
          <p className="text-muted-foreground">{r.onlyDelegator}</p>
        ) : retrying ? (
          <div className="flex flex-col gap-1.5">
            <Textarea aria-label={r.tryAgain} placeholder={r.retryNote} rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000}
              className="min-h-16" />
            <div className="flex gap-2">
              <Button disabled={busy !== null} onClick={() => void act("retry")}>
                {busy === "retry" ? <Loader2 className="size-3 animate-spin" /> : r.tryAgain}
              </Button>
              <Button variant="outline" disabled={busy !== null} onClick={() => setRetrying(false)}>
                {r.cancel}
              </Button>
            </div>
          </div>
        ) : overriding ? (
          <div className="flex flex-col gap-1.5">
            <Textarea aria-label={r.applyAnyway} placeholder={r.applyAnywayReason} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000}
              className="min-h-16" />
            <div className="flex gap-2">
              <Button variant="destructive" disabled={busy !== null || held || !reason.trim()} onClick={() => void act("apply")}>
                {busy === "apply" ? <Loader2 className="size-3 animate-spin" /> : r.applyAnyway}
              </Button>
              <Button variant="outline" disabled={busy !== null} onClick={() => setOverriding(false)}>
                {r.cancel}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* Facultatif : la raison entre au dossier avec le geste, quel qu'il soit. */}
            <Fold title={r.addReason}>
              <Input type="text" aria-label={r.gestureReason} placeholder={r.gestureReasonHint} value={why} maxLength={2000}
                onChange={(e) => setWhy(e.target.value)} />
            </Fold>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" disabled={busy !== null} onClick={() => void act("discard")}>
                {busy === "discard" ? <Loader2 className="size-3 animate-spin" /> : r.discard}
              </Button>
              <Button variant="outline" disabled={busy !== null} onClick={() => setRetrying(true)}>
                {r.tryAgain}
              </Button>
              {card.noChange ? (
                // Rien à appliquer : le travail était déjà fait, l'issue se termine.
                <Button disabled={busy !== null || held} onClick={() => void act("done")}>
                  {busy === "done" ? <Loader2 className="size-3 animate-spin" /> : r.markDone}
                </Button>
              ) : (
                <Button disabled={busy !== null || held || !card.pr || testsFailed} onClick={() => void act("apply")}>
                  {busy === "apply" ? <Loader2 className="size-3 animate-spin" /> : r.apply}
                </Button>
              )}
            </div>
            {testsFailed && card.pr && (
              <p className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
                {r.testsFailedApplyOff}
                <button type="button" className="text-foreground underline underline-offset-2 hover:text-ink-red disabled:opacity-50"
                  disabled={busy !== null || held} onClick={() => setOverriding(true)}>
                  {r.applyAnyway}
                </button>
              </p>
            )}
          </>
        )}
        {error && <p className="whitespace-pre-wrap break-words text-destructive">{error}</p>}
      </div>

      <Fold title={r.howItWasDone}>
        <p className="text-muted-foreground">{card.how}</p>
        {/* Dans la vue du travail, le dossier se télécharge depuis la ligne de la preuve, juste en dessous. */}
        {!embedded && (
          <p className="mt-1 flex items-center gap-1.5 text-muted-foreground">
            <FileCheck2 className="size-3 shrink-0" />
            {r.downloadRecord}
            <button type="button" className={LINK} onClick={() => void download("json")}>JSON</button>
            <span aria-hidden="true">·</span>
            <button type="button" className={LINK} onClick={() => void download("md")}>Markdown</button>
          </p>
        )}
      </Fold>
    </section>
  )
}

/** Les gestes de la carte : « done » termine l'issue d'une mission qui n'a rien changé. */
type Gesture = "apply" | "discard" | "done" | "retry"

function Zone({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="flex flex-col gap-2">
      <span className="font-semibold text-foreground">{label}</span>
      {children}
    </div>
  )
}
