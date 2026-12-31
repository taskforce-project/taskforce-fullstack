"use client"

import { useEffect, useState } from "react"
import { useParams } from "next/navigation"
import { ExternalLink, FileCheck2, Loader2, Square } from "lucide-react"
import { toast } from "sonner"

import { LINK } from "@/lib/utils/link"
import { AgentWords } from "@/components/delivery/agent-words"
import { MissionChanges } from "@/components/delivery/mission-changes"
import { MissionFiles } from "@/components/delivery/mission-files"
import { MissionDetailLine, MissionSteps } from "@/components/delivery/mission-steps"
import { MissionWheel } from "@/components/delivery/mission-wheel"
import { SettingsAlert } from "@/components/delivery/settings-alert"
import { PaneLink } from "@/components/layout/pane-link"
import { RunDot } from "@/components/layout/work-dot"
import { MissionResultCard } from "@/components/sheets/mission-result-card"
import { PendingApproval } from "@/components/sheets/pending-approval"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Fold } from "@/components/ui/fold"
import { Switch } from "@/components/ui/switch"
import { useNow } from "@/hooks/use-now"
import type { DeliveryRun, DeliveryRunApproval, DeliveryRunEvent } from "@/lib/api/delivery-service"
import { missionFigure } from "@/lib/delivery/mission-figures"
import { approvalLine, approvalsSentence, missionModel, missionSequence, type MissionStepKey } from "@/lib/delivery/mission-sequence"
import { agentWords, fillText, missionAgentName, pullRequestOf, workMinutes } from "@/lib/delivery/result-card"
import { usePaneNavigation } from "@/lib/hooks/use-pane-navigation"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useUserStore } from "@/lib/store/user-store"
import { cn } from "@/lib/utils"
import { awaitsJudgment, elapsedMinutes, isActiveRun, isMine } from "@/lib/window/missions"
import { verificationPath } from "@/lib/window/address"
import { issuePath } from "@/lib/window/pane"
import { proofLine, proofOf, type Proof } from "@/lib/window/work-view"
import { useFocusReturn } from "@/lib/hooks/use-focus-return"

/** Le rythme des relectures pendant que la mission tourne : son état et sa chronologie, puis son dossier. */
const RUN_MS = 2_000
const PROOF_MS = 5_000

const NO_EVENTS: readonly DeliveryRunEvent[] = []
const NO_APPROVALS: readonly DeliveryRunApproval[] = []

/** Copilot travaille sur GitHub : TaskForce ne sait pas l'y arrêter, le bouton n'existe pas pour lui (R15). */
const CANNOT_STOP = "github-copilot"

/** « Stop » : une question, parce qu'une mission arrêtée ne reprend pas ; la dialogue a une colonne et une action (R133). */
function StopMission({ slug, run, agent }: Readonly<{ slug: string; run: DeliveryRun; agent: string }>) {
  const t = usePreferencesStore((s) => s.t.missionSequence.stop)
  const stopRun = useDeliveryStore((s) => s.stopRun)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const focusReturn = useFocusReturn(asking)

  async function stop() {
    setBusy(true)
    const ok = await stopRun(slug, run.issueId, run.id)
    setBusy(false)
    setAsking(false)
    if (ok) toast.success(t.done)
    else toast.error(t.failed)
  }

  return (
    <>
      <Button variant="outline" size="sm" className="shrink-0" title={t.hint} onClick={() => setAsking(true)}>
        <Square aria-hidden="true" /> {t.action}
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent className="sm:max-w-[420px]" onCloseAutoFocus={focusReturn.onCloseAutoFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.title}</AlertDialogTitle>
            <AlertDialogDescription>{fillText(t.body, { agent })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t.keep}</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); void stop() }}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : t.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** Les accords : une phrase, le détail d'un clic, la commande derrière l'interrupteur (R133). */
function ApprovalsRow({ run, approvals, you, showCommands }: Readonly<{
  run: DeliveryRun
  approvals: readonly DeliveryRunApproval[]
  you: boolean
  showCommands: boolean
}>) {
  const name = usePreferencesStore((s) => s.t.workView.approvals)
  const sequence = usePreferencesStore((s) => s.t.missionSequence)
  return (
    <Fold variant="row" title={name} aside={approvalsSentence(approvals, sequence, you)} contentClassName="pl-9">
      <ol className="flex flex-col">
        {approvals.map((approval) => (
          <MissionDetailLine key={approval.id} line={approvalLine(approval, run, sequence, you)} showCommands={showCommands} />
        ))}
      </ol>
    </Fold>
  )
}

/**
 * La preuve, repliée en une ligne (R138) : le nombre d'événements du dossier, la page de vérification de la mission (R212),
 * qui le vérifie, et le téléchargement du dossier.
 */
function ProofRow({ slug, runId, proof }: Readonly<{ slug: string; runId: number; proof: Proof }>) {
  const t = usePreferencesStore((s) => s.t.missionSequence.proof)
  const page = usePreferencesStore((s) => s.t.verification)
  const downloadEvidence = useDeliveryStore((s) => s.downloadEvidence)
  const { openVerification } = usePaneNavigation()
  const count = proof.count
  // Ce que la ligne sait, un dossier fini ou en cours, jamais « signed » sans vérifier : la page vérifie (v-g de #552).
  const said = proofLine(proof, t)

  async function download(format: "json" | "md") {
    if (!(await downloadEvidence(slug, runId, format))) toast.error(t.failed)
  }

  return (
    <p className="flex min-h-control flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-block-soft px-3 py-2 text-xs text-muted-foreground" title={t.hint}>
      <span role="img" aria-label={t.name} title={t.name} className="-mr-1 inline-flex shrink-0">
        <FileCheck2 className="size-4" aria-hidden="true" />
      </span>
      <span className="text-sm font-medium tabular-nums text-foreground">{said}</span>
      {count > 0 && (
        <PaneLink href={verificationPath(slug, runId)} open={() => openVerification(runId)} title={page.openHint}
          className={LINK}>
          {page.open}
        </PaneLink>
      )}
      {count > 0 && (
        <span className="ml-auto flex items-center gap-1.5">
          {t.download}
          <button type="button" className={LINK} onClick={() => void download("json")}>JSON</button>
          <span aria-hidden="true">·</span>
          <button type="button" className={LINK} onClick={() => void download("md")}>Markdown</button>
        </span>
      )}
    </p>
  )
}

/**
 * La vue du travail d'une mission (R95, point 3 ; R138, séance n°20) : un volet pour une mission, en direct. Un en-tête dit
 * où elle en est en une phrase ; le résultat vient tout de suite après, dès que l'agent le rend : c'est ce que la personne
 * vient lire. Puis cinq étapes, toujours les mêmes, racontent ce que l'agent a fait ; les accords et la preuve se replient en
 * une ligne chacun, et les commandes reviennent d'un interrupteur.
 * Rien n'y juge ni ne classe l'agent (R57). Elle se lit dans ce que TaskForce a déjà : la mission, sa chronologie, son dossier.
 */
export function WorkView({ runId }: Readonly<{ runId: number }>) {
  const params = useParams()
  const slug = typeof params?.workspace === "string" ? params.workspace : ""
  const t = usePreferencesStore((s) => s.t.workView)
  const missions = usePreferencesStore((s) => s.t.missions)
  const sequenceTexts = usePreferencesStore((s) => s.t.missionSequence)
  const rulesTexts = usePreferencesStore((s) => s.t.rules)
  const listed = useDeliveryStore((s) => s.workspaceRuns.find((r) => r.id === runId))
  const latest = useDeliveryStore((s) => (listed ? s.runs[listed.issueId] : undefined))
  const activity = useDeliveryStore((s) => s.activity[runId])
  const evidence = useDeliveryStore((s) => s.evidence[runId])
  // Le runner relève les changements (R139) : la liste d'après la chronologie ne sert plus qu'aux missions d'avant.
  const changes = useDeliveryStore((s) => s.missionChanges[runId])
  const tracked = Boolean(changes?.mode)
  const fetchWorkspaceRuns = useDeliveryStore((s) => s.fetchWorkspaceRuns)
  const fetchRun = useDeliveryStore((s) => s.fetchRun)
  const fetchActivity = useDeliveryStore((s) => s.fetchActivity)
  const fetchEvidence = useDeliveryStore((s) => s.fetchEvidence)
  const viewerId = useUserStore((s) => s.user?.id)
  const { openIssue } = usePaneNavigation()
  const now = useNow(30_000)
  const [checked, setChecked] = useState(false)
  const [showCommands, setShowCommands] = useState(false)
  // L'étape que la personne désigne, sur la roue ou dans la liste : l'autre la suit.
  const [pointed, setPointed] = useState<MissionStepKey | null>(null)

  // La mission la plus fraîche : celle de son issue quand c'est elle, sinon celle de la liste de l'espace.
  const run: DeliveryRun | undefined = latest?.id === runId ? latest : listed
  const issueId = run?.issueId ?? null
  const active = run ? isActiveRun(run.status) : false
  const running = run?.status === "RUNNING"
  const known = run !== undefined

  // Une mission que la liste de l'espace n'a pas encore : elle se relit une fois, puis la vue dit qu'elle ne la trouve pas.
  useEffect(() => {
    if (!slug || listed) return
    let live = true
    void fetchWorkspaceRuns(slug).then(() => { if (live) setChecked(true) })
    return () => { live = false }
  }, [slug, listed, fetchWorkspaceRuns])

  // Son état avance quand on la lit (le serveur relance un runner perdu) : relue pendant qu'elle tourne.
  useEffect(() => {
    if (!slug || issueId === null) return
    void fetchRun(slug, issueId)
    if (!active) return
    const id = setInterval(() => { void fetchRun(slug, issueId) }, RUN_MS)
    return () => clearInterval(id)
  }, [slug, issueId, active, fetchRun])

  // Sa chronologie et ses demandes : en continu pendant le travail, une dernière fois à la fin.
  useEffect(() => {
    if (!slug || !known) return
    void fetchActivity(slug, runId)
    if (!running) return
    const id = setInterval(() => { void fetchActivity(slug, runId) }, RUN_MS)
    return () => clearInterval(id)
  }, [slug, runId, running, known, fetchActivity])

  // La preuve, qui se construit avec la mission ; scellée à sa fin.
  useEffect(() => {
    if (!slug || !known) return
    void fetchEvidence(slug, runId)
    if (!active) return
    const id = setInterval(() => { void fetchEvidence(slug, runId) }, PROOF_MS)
    return () => clearInterval(id)
  }, [slug, runId, active, known, fetchEvidence])

  if (!run) {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        {checked ? t.notFound : <><Loader2 className="size-4 animate-spin" /> {t.loading}</>}
      </p>
    )
  }

  const events = activity?.events ?? NO_EVENTS
  const approvals = activity?.approvals ?? NO_APPROVALS
  const proof = proofOf(evidence)
  const you = isMine(run, viewerId)
  const sequence = missionSequence(run, activity, sequenceTexts, you, rulesTexts)
  const pull = pullRequestOf(run.resultUrl)
  const minutes = workMinutes(run) ?? elapsedMinutes(run.claimedAt ?? run.createdAt, now)
  const agent = missionAgentName(run, missions.agent)
  const model = run.providerKey === "taskforce-agent" ? null : missionModel(run, events)
  const pending = running ? approvals.filter((a) => a.status === "PENDING") : []
  const answered = approvals.filter((a) => a.status !== "PENDING")
  const key = run.issueKey ?? `#${run.issueId}`
  const goal = run.issueTitle ? `${run.issueTitle} (${key})` : key
  const worker = model ? `${agent} · ${model}` : agent
  const facts = [
    run.startedByName ? fillText(t.agentFor, { agent: worker, who: run.startedByName }) : worker,
    minutes === null ? null : minutes < 1 ? t.underAMinute : fillText(t.elapsed, { minutes }),
    // Des mots du métier : ils restent à l'interrupteur, comme les commandes.
    showCommands && run.branch ? fillText(t.branch, { branch: run.branch }) : null,
    showCommands && run.commits ? (run.commits === 1 ? t.oneCommit : fillText(t.commits, { count: run.commits })) : null,
  ].filter(Boolean).join(" · ")
  const projectId = run.projectId
  // La carte de résultat lit la dernière mission de l'issue : elle ne se montre que sur celle-ci.
  const judged = latest?.id === runId && run.status === "DONE" && !run.outcome
  const words = run.status === "DONE" && run.summary ? agentWords(run.summary) : ""
  // Ce que la roue montre : l'étape désignée, sinon celle où en est la mission.
  const shown = sequence.steps.find((step) => step.key === pointed) ?? sequence.steps.find((step) => step.current)
  const figure = shown ? missionFigure(shown.key, { run, sequence, changes, pending }, sequenceTexts.figures) : null
  const asks = pending.some((approval) => approval.canDecide)
  const waits = asks || (awaitsJudgment(run) && you)
  const result = judged ? (
    <section aria-label={t.result} className="min-w-0 @min-[372px]:col-span-full">
      <MissionResultCard slug={slug} issueId={run.issueId} issueKey={run.issueKey} issueTitle={run.issueTitle ?? key} responsible={null} embedded />
    </section>
  ) : words ? (
    <section aria-label={t.result} className="flex min-w-0 flex-col gap-2 @min-[372px]:col-span-full">
      <h3 className="text-section text-foreground">{missions.result.inItsWords}</h3>
      <AgentWords words={words} />
    </section>
  ) : null

  return (
    <div className="@container mx-auto flex w-full max-w-4xl flex-col gap-7">
      {/* La roue tient à côté de l'en-tête dans un volet, à côté des étapes en grand, et s'efface quand la place manque. Dans un
          volet, l'interrupteur se range à côté d'elle, sous l'en-tête : la roue ne prend pas de hauteur à la carte qui attend,
          et ses boutons restent au-dessus du compositeur. En grand, elle suit la lecture : l'étape montrée reste en vue tant que
          la liste défile. */}
      <div className="grid grid-cols-1 gap-x-4 gap-y-4 @min-[372px]:grid-cols-[9.25rem_minmax(0,1fr)] @min-[660px]:grid-cols-[264px_minmax(0,1fr)] @min-[660px]:gap-x-9 @min-[660px]:gap-y-7">
        <header className="flex min-w-0 flex-col gap-1.5 @min-[372px]:col-start-2 @min-[372px]:row-start-1 @min-[372px]:justify-center @min-[660px]:col-span-full @min-[660px]:col-start-1">
          <h3 className="min-w-0 text-section text-foreground @min-[660px]:text-title">
            {projectId === null ? key : (
              <PaneLink
                href={issuePath(slug, projectId, run.issueId)}
                open={() => openIssue({ projectId, issueId: run.issueId })}
                title={fillText(t.openIssue, { key })}
                className="underline-offset-4 hover:underline"
              >
                {key}
              </PaneLink>
            )}
            {run.issueTitle && <span> {run.issueTitle}</span>}
          </h3>
          <p className="text-xs text-muted-foreground">{facts}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <p className={cn("flex min-w-0 gap-2", waits ? "items-center rounded-full bg-tint-yellow px-3 py-1 text-sm font-medium text-ink-yellow" : "items-start text-sm text-foreground")}>
              <RunDot run={run} asks={asks} className={waits ? undefined : "mt-[7px]"} />
              <span className="min-w-0 break-words">{sequence.status}</span>
            </p>
            {active && you && run.providerKey !== CANNOT_STOP && <StopMission slug={slug} run={run} agent={agent} />}
          </div>
          {/* Arrêtée, ou pas partie, sur les réglages de Claude Code : comment accepter un changement qu'on a fait soi-même. */}
          <SettingsAlert run={run} />
          {/* La carte de résultat a son propre lien : un seul à l'écran. */}
          {pull && !judged && (
            <a href={pull.url} target="_blank" rel="noopener noreferrer"
              className="mt-1 inline-flex w-fit items-center gap-1.5 rounded-full bg-soft px-3 py-1 text-sm text-foreground transition-colors duration-150 hover:bg-soft-hover">
              <ExternalLink className="size-3.5" aria-hidden="true" /> {fillText(t.pullRequest, { repo: pull.repo, number: pull.number })}
            </a>
          )}
        </header>

        {result}

        <MissionWheel
          steps={sequence.steps}
          shown={shown}
          figure={figure}
          live={running || waits}
          onPoint={setPointed}
          className={cn(
            "hidden self-center @min-[372px]:col-start-1 @min-[372px]:row-span-2 @min-[372px]:row-start-1 @min-[372px]:block @min-[660px]:sticky @min-[660px]:top-4 @min-[660px]:row-span-1 @min-[660px]:self-start",
            result ? "@min-[660px]:row-start-3" : "@min-[660px]:row-start-2",
          )}
        />

        <section aria-label={t.steps} className="flex min-w-0 flex-col gap-1.5 @min-[372px]:contents @min-[660px]:col-start-2 @min-[660px]:flex">
          <label className="flex items-center justify-end gap-2 self-end text-xs text-muted-foreground @min-[372px]:col-start-2 @min-[372px]:row-start-2">
            {sequenceTexts.showCommands}
            <Switch checked={showCommands} onCheckedChange={setShowCommands} aria-label={sequenceTexts.showCommands} />
          </label>
          <div className="min-w-0 @min-[372px]:col-span-full">
            <MissionSteps
              steps={sequence.steps}
              showCommands={showCommands}
              pointed={pointed}
              onPoint={setPointed}
              waitingLabel={sequence.waitsForYou ? undefined : sequenceTexts.states.waitingOther}
              waiting={pending.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {pending.map((approval) => (
                    <PendingApproval key={approval.id} slug={slug} runId={runId} approval={approval} goal={goal} run={run} showCommand={showCommands} />
                  ))}
                </div>
              ) : undefined}
            />
          </div>
        </section>
      </div>

      <MissionChanges run={run} />
      {/* Le relevé du runner tient la liste des fichiers : ceux d'après la chronologie ne servent qu'aux missions d'avant (R139). */}
      <MissionFiles run={run} events={events} documentsOnly={tracked} />

      <div className="flex flex-col gap-2">
        {answered.length > 0 && <ApprovalsRow run={run} approvals={answered} you={you} showCommands={showCommands} />}
        <ProofRow slug={slug} runId={runId} proof={proof} />
      </div>
    </div>
  )
}
