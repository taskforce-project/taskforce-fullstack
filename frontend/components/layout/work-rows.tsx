"use client"

import { useMemo, useState, type FormEvent } from "react"
import Link from "next/link"
import { useParams, usePathname } from "next/navigation"
import { ArrowUp, ChevronRight, ExternalLink, Loader2, Undo2, Workflow } from "lucide-react"

import { UndoAction } from "@/components/agent/undo-action"
import { PANEL_ITEM, PanelRow } from "@/components/layout/panel-row"
import { PaneLink } from "@/components/layout/pane-link"
import { RunDot, WorkDot } from "@/components/layout/work-dot"
import { useNow } from "@/hooks/use-now"
import type { AnalysisJob } from "@/lib/api/analysis-service"
import { isUndoable } from "@/lib/api/assistant-service"
import type { DeliveryRun } from "@/lib/api/delivery-service"
import { fillText, pullRequestOf, type PullRequest } from "@/lib/delivery/result-card"
import { usePaneNavigation } from "@/lib/hooks/use-pane-navigation"
import { deletionKey, useCortexStore } from "@/lib/store/cortex-store"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useProjectStore } from "@/lib/store/project-store"
import { useUserStore } from "@/lib/store/user-store"
import { useWorkflowStore } from "@/lib/store/workflow-store"
import { cn } from "@/lib/utils"
import { missionPath } from "@/lib/window/address"
import { changesOf, type Change } from "@/lib/window/changes"
import { projectInView } from "@/lib/window/environment"
import {
  elapsedMinutes, isActiveJob, isActiveRun, isMine, jobState, resultsToJudge, runLabel,
} from "@/lib/window/missions"
import { issuePath, workflowPath } from "@/lib/window/pane"

function useSlug(): string {
  const params = useParams()
  return typeof params?.workspace === "string" ? params.workspace : ""
}

/**
 * Une mission, par sa ligne : son état en un point, son issue. Dans « Missions », un clic ouvre sa vue du travail ; dans
 * « Results », son issue et sa carte de résultat, dans le volet.
 */
function RunLine({ slug, run, aside, opens }: Readonly<{
  slug: string
  run: DeliveryRun
  aside?: string | null
  opens: "work" | "issue"
}>) {
  const { openIssue, openMission } = usePaneNavigation()
  const inner = (
    <>
      <RunDot run={run} />
      <span className="min-w-0 flex-1 truncate text-foreground">{runLabel(run)}</span>
      {aside && <span className="shrink-0 tabular-nums text-muted-foreground">{aside}</span>}
    </>
  )
  if (opens === "work") {
    return <PaneLink href={missionPath(slug, run.id)} open={() => openMission(run.id)} className={PANEL_ITEM}>{inner}</PaneLink>
  }
  const projectId = run.projectId
  if (projectId === null) return <div className={PANEL_ITEM}>{inner}</div>
  return (
    <PaneLink href={issuePath(slug, projectId, run.issueId)} open={() => openIssue({ projectId, issueId: run.issueId })} className={PANEL_ITEM}>
      {inner}
    </PaneLink>
  )
}

/**
 * « Undo » d'un archivage fait sur la carte de suppression : l'issue revient sur son tableau, et la ligne part de
 * « Changes ». Son état est celui de la carte, dans `useCortexStore`.
 */
function ArchiveUndo({ slug, change }: Readonly<{ slug: string; change: Change }>) {
  const t = usePreferencesStore((s) => s.t.window)
  const state = useCortexStore((s) => s.deletions[deletionKey(change.call)])
  const archiveFromCard = useCortexStore((s) => s.archiveFromCard)
  const running = state?.status === "restoring"
  return (
    <>
      <button
        type="button"
        onClick={() => void archiveFromCard(slug, change.call, false)}
        disabled={running}
        className="my-1 flex h-6 w-fit items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground disabled:opacity-60 motion-reduce:transition-none"
      >
        <Undo2 className="size-4" /> {running ? t.undoingArchive : t.undoArchive}
      </button>
      {state?.failed?.gesture === "archive" && <p className="text-destructive">{t.undoArchiveFailed}</p>}
    </>
  )
}

/**
 * Changes : d'un regard, le dernier changement de la conversation dans TaskForce, et leur nombre ; un clic plus loin, tous
 * (créé, déplacé, assigné, commenté, archivé, supprimé), avec « Undo » là où la conversation l'offre, et les pull requests
 * ouvertes par ses missions. L'archivage et la suppression faits sur la carte de suppression y entrent aussi : la carte
 * tient son résultat dans le store. Rien n'a changé : pas de carte.
 */
export function ChangesRow() {
  const slug = useSlug()
  const t = usePreferencesStore((s) => s.t.window)
  const turns = useCortexStore((s) => s.turns)
  const done = useCortexStore((s) => s.done)
  const runs = useDeliveryStore((s) => s.workspaceRuns)
  const me = useUserStore((s) => s.user?.id)
  const changes = useMemo(() => changesOf(turns, done), [turns, done])
  // Les pull requests des missions que la conversation a confiées : celles de la personne, sur ces issues (R57).
  const pulls = useMemo(() => {
    const issues = new Set(changes.flatMap((change) => (change.kind === "delegated" && change.call.target ? [change.call.target.issueId] : [])))
    return runs
      .filter((run) => issues.has(run.issueId) && isMine(run, me))
      .map((run) => pullRequestOf(run.resultUrl))
      .filter((pull): pull is PullRequest => pull !== null)
  }, [changes, runs, me])

  if (changes.length === 0) return null
  // Le plus récent d'abord (`changesOf`) : la première ligne dit ce qui vient de se passer.
  const [latest] = changes

  return (
    <PanelRow row="changes" summary={`${t.changeKinds[latest.kind]} ${latest.what}`} value={changes.length > 1 ? changes.length : undefined}>
      <ul className="flex flex-col gap-1">
        {changes.map((change) => (
          <li key={change.id} className="px-2 py-1 text-xs">
            <p className="min-w-0 break-words text-foreground">
              <span className="text-muted-foreground">{t.changeKinds[change.kind]}</span> {change.what}
            </p>
            {isUndoable(change.call) && <UndoAction slug={slug} call={change.call} />}
            {change.kind === "archived" && <ArchiveUndo slug={slug} change={change} />}
          </li>
        ))}
      </ul>
      {pulls.length > 0 && (
        <ul className="mt-1 flex flex-col border-t border-border pt-1">
          {pulls.map((pull) => (
            <li key={pull.url}>
              <a href={pull.url} target="_blank" rel="noopener noreferrer" className={PANEL_ITEM}>
                <ExternalLink className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-foreground">{fillText(t.pullRequest, { repo: pull.repo, number: pull.number })}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </PanelRow>
  )
}

/**
 * La réponse à la question d'une analyse qui attend la personne (le dialogue de l'analyse approfondie), dans
 * « Missions » et sur le tableau de décision, où l'analyse se lance.
 */
export function AnalysisReply({ slug, job, className }: Readonly<{ slug: string; job: AnalysisJob; className?: string }>) {
  const t = usePreferencesStore((s) => s.t.window)
  const answer = useWorkflowStore((s) => s.answer)
  const [reply, setReply] = useState("")
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)

  async function send(e: FormEvent) {
    e.preventDefault()
    if (!reply.trim() || sending) return
    setSending(true)
    setFailed(false)
    const ok = await answer(slug, job.id, reply.trim())
    setSending(false)
    if (ok) setReply("")
    else setFailed(true)
  }

  return (
    <div className={cn("flex flex-col gap-1.5 px-2 pb-1.5 pl-5.5 text-xs", className)}>
      {job.question && <p className="text-foreground">{job.question}</p>}
      <form onSubmit={(e) => void send(e)} className="flex items-center gap-1.5">
        <input
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          placeholder={t.reply}
          aria-label={t.reply}
          className="h-control-sm min-w-0 flex-1 rounded-md px-2 text-xs outline-none focus:border-ring border border-input bg-field focus:ring-[3px] focus:ring-ring/30"
        />
        <button
          type="submit"
          disabled={!reply.trim() || sending}
          aria-label={t.sendReply}
          title={t.sendReply}
          className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground transition-colors duration-150 hover:bg-primary-hover disabled:opacity-40"
        >
          {sending ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
        </button>
      </form>
      {failed && <p className="text-destructive">{t.replyFailed}</p>}
    </div>
  )
}

/** Une analyse, par sa ligne : son état, son projet ; un clic mène à son résultat, sur la page Analytics. */
function JobLine({ slug, job, aside }: Readonly<{ slug: string; job: AnalysisJob; aside?: string | null }>) {
  const t = usePreferencesStore((s) => s.t.window)
  return (
    <Link href={`/${slug}/analytics`} className={PANEL_ITEM}>
      <WorkDot state={jobState(job)} />
      <span className="min-w-0 flex-1 truncate text-foreground">{fillText(t.analysis, { project: job.projectName })}</span>
      {aside && <span className="shrink-0 tabular-nums text-muted-foreground">{aside}</span>}
    </Link>
  )
}

/**
 * Missions, le travail de fond : d'un regard, ce qui tourne et ce qui attend le jugement de la personne ; un clic plus
 * loin, les résultats à juger (leur issue et leur carte), ce qui tourne avec sa durée, puis « Done: N », qui déplie
 * l'historique sans répéter ce qui attend. Les missions sont celles de la personne, les analyses celles de l'espace
 * qu'elle voit ; aucune mesure d'agent, aucun classement (R57). Une mission ne s'arrête pas encore depuis l'app : pas de
 * bouton « Stop ». Aucune mission ni analyse : pas de carte.
 */
export function MissionsRow() {
  const slug = useSlug()
  const t = usePreferencesStore((s) => s.t.window)
  const r = usePreferencesStore((s) => s.t.rail.missions)
  const runs = useDeliveryStore((s) => s.workspaceRuns)
  const jobs = useWorkflowStore((s) => s.jobs)
  const me = useUserStore((s) => s.user?.id)
  const now = useNow(30_000)
  const [showDone, setShowDone] = useState(false)
  const pathname = usePathname()
  const projects = useProjectStore((s) => s.projects)
  const conversation = useCortexStore((s) => s.conversations.find((c) => c.id === s.conversationId))
  const { openWorkflow } = usePaneNavigation()

  const mine = runs.filter((run) => isMine(run, me))
  // Le projet du workflow : celui en vue, sinon celui de la dernière mission de la personne.
  const inView = projectInView(pathname, conversation, projects)
  const lastProjectId = mine.find((run) => run.projectId !== null)?.projectId ?? null
  const workflowProject = inView ?? projects.find((p) => p.id === lastProjectId) ?? null
  const results = resultsToJudge(runs, me)
  const toJudge = new Set(results.map((run) => run.id))
  const runningRuns = mine.filter((run) => isActiveRun(run.status))
  const runningJobs = jobs.filter((job) => isActiveJob(job.status))
  const doneRuns = mine.filter((run) => !isActiveRun(run.status) && !toJudge.has(run.id))
  const doneJobs = jobs.filter((job) => !isActiveJob(job.status))
  const running = runningRuns.length + runningJobs.length
  const doneCount = doneRuns.length + doneJobs.length

  if (running + results.length + doneCount === 0) return null

  const glance = [
    running > 0 ? fillText(r.running, { count: running }) : null,
    results.length > 0 ? fillText(r.toReview, { count: results.length }) : null,
  ].filter(Boolean).join(", ") || r.nothing

  const duration = (since: string | null | undefined): string | null => {
    const minutes = elapsedMinutes(since, now)
    if (minutes === null) return null
    return minutes < 1 ? t.underAMinute : fillText(t.minutes, { minutes })
  }

  return (
    <PanelRow row="missions" summary={glance}>
      {results.length > 0 && (
        <ul className="flex flex-col">
          {results.map((run) => (
            <li key={`result-${run.id}`}>
              <RunLine slug={slug} run={run} aside={r.review} opens="issue" />
            </li>
          ))}
        </ul>
      )}
      {running > 0 && (
        <ul className="flex flex-col">
          {runningRuns.map((run) => (
            <li key={`run-${run.id}`}>
              <RunLine slug={slug} run={run} aside={duration(run.claimedAt ?? run.createdAt)} opens="work" />
            </li>
          ))}
          {runningJobs.map((job) => (
            <li key={`job-${job.id}`}>
              <JobLine slug={slug} job={job} aside={duration(job.createdAt)} />
              {job.status === "WAITING_FOR_INPUT" && <AnalysisReply slug={slug} job={job} />}
            </li>
          ))}
        </ul>
      )}
      {doneCount > 0 && (
        <>
          <button
            type="button"
            onClick={() => setShowDone((v) => !v)}
            aria-expanded={showDone}
            className={cn(PANEL_ITEM, "mt-1 text-muted-foreground")}
          >
            <ChevronRight className={cn("size-4 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none", showDone && "rotate-90")} />
            {fillText(t.doneCount, { count: doneCount })}
          </button>
          {showDone && (
            <ul className="flex flex-col">
              {doneRuns.map((run) => (
                <li key={`run-${run.id}`}>
                  <RunLine slug={slug} run={run} opens="work" />
                </li>
              ))}
              {doneJobs.map((job) => (
                <li key={`job-${job.id}`}>
                  <JobLine slug={slug} job={job} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {/* La carte mène au workflow du projet en vue (séance n°25), sinon à celui de la dernière mission : la vue a son adresse. */}
      {workflowProject && (
        <PaneLink
          href={workflowPath(slug, workflowProject.id)}
          open={() => openWorkflow(workflowProject.id)}
          className={cn(PANEL_ITEM, "mt-1 text-muted-foreground")}
        >
          <Workflow className="size-4 shrink-0" />
          <span className="min-w-0 truncate">{fillText(t.openWorkflow, { project: workflowProject.name })}</span>
        </PaneLink>
      )}
    </PanelRow>
  )
}
