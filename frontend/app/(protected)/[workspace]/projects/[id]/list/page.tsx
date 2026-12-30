"use client"

import { useEffect, useMemo, useState } from "react"
import { useParams } from "next/navigation"
import {
  Circle,
  RefreshCw,
  CheckCircle2,
  XCircle,
  ArrowUpRight,
  ChevronDown,
} from "lucide-react"
import { toast } from "sonner"
import { LabelChip } from "@/components/ui/label-chip"
import { UserAvatar } from "@/components/ui/user-avatar"
import { cn } from "@/lib/utils"
import { CONSTANTS_EN } from "@/lib/constants_en"
import { PRIORITY_DOT } from "@/lib/palette"
import { useIssueStore } from "@/lib/store/issue-store"
import { usePaneNavigation } from "@/lib/hooks/use-pane-navigation"
import { InlineIssueFilters } from "@/components/issues/issue-filters"
import { Skeleton } from "@/components/ui/skeleton"
import { type IssueFilterState, EMPTY_ISSUE_FILTERS, applyIssueFilters } from "@/lib/issue-filters"
import type { Issue, IssueStatus, IssueStatusCategory } from "@/lib/api/issue-service"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type IssuePriority = "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE"

function getCategoryIcon(category: IssueStatusCategory, color: string) {
  switch (category) {
    case "BACKLOG":   return <Circle       className="size-3.5" style={{ color }} />
    case "UNSTARTED": return <Circle       className="size-3.5" style={{ color }} />
    case "STARTED":   return <RefreshCw   className="size-3.5" style={{ color }} />
    case "COMPLETED": return <CheckCircle2 className="size-3.5" style={{ color }} />
    case "CANCELLED": return <XCircle     className="size-3.5" style={{ color }} />
  }
}

function extractParam(p: string | string[] | undefined): string {
  if (typeof p === "string") return p
  if (Array.isArray(p)) return p[0] ?? ""
  return ""
}

// ---------------------------------------------------------------------------
// IssueRow
// ---------------------------------------------------------------------------

function IssueRow({ issue, onOpen, onToggleDone }: { readonly issue: Issue; readonly onOpen: (issue: Issue) => void; readonly onToggleDone: (issue: Issue) => void }) {
  const isDone = issue.status.category === "COMPLETED"
  return (
    <div
      onClick={() => onOpen(issue)}
      className="group relative flex w-full cursor-pointer items-center gap-3 border-b border-border px-4 py-2.5 text-left transition-colors last:border-0 hover:bg-block-soft"
    >
      <div className={cn("h-2 w-2 rounded-full shrink-0", PRIORITY_DOT[issue.priority as IssuePriority] ?? "bg-muted-foreground/30")} />
      {/* Icône cliquable → marque la tâche terminée (QA3-9) */}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onToggleDone(issue) }}
        title={isDone ? CONSTANTS_EN.accessibility.reopenTask : CONSTANTS_EN.accessibility.markAsDone}
        aria-label={isDone ? CONSTANTS_EN.accessibility.reopenTask : CONSTANTS_EN.accessibility.markAsDone}
        className={cn("relative z-10 -m-1.5 grid size-6.5 shrink-0 place-items-center rounded-sm transition-colors hover:bg-soft", isDone ? "text-ink-green" : "text-muted-foreground hover:text-ink-green")}
      >
        {isDone ? <CheckCircle2 className="size-3.5" /> : getCategoryIcon(issue.status.category, issue.status.color)}
      </button>
      <span className="text-xs text-muted-foreground font-mono w-14 shrink-0">{issue.identifier}</span>
      {/* Le titre est le bouton de la ligne, étendu à toute sa surface : un clic remonte à la ligne, Entrée aussi. */}
      <button type="button" className={cn("min-w-0 flex-1 cursor-[inherit] truncate text-left text-sm outline-none after:absolute after:inset-0 after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring", isDone ? "text-muted-foreground line-through" : "text-foreground")}>
        {issue.title}
      </button>
      <div className="hidden w-36 shrink-0 justify-end gap-1 @min-[640px]:flex">
        {issue.labels.slice(0, 2).map((l) => (
          <LabelChip key={l.id} name={l.name} color={l.color} />
        ))}
      </div>
      <span className="hidden w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground @min-[420px]:block">
        {issue.dueDate ? new Date(issue.dueDate).toLocaleDateString("en-US", { day: "numeric", month: "short" }) : "-"}
      </span>
      <div className="flex w-6 shrink-0 items-center justify-center">
        {issue.assignee && (
          <UserAvatar
            email={issue.assignee.email}
            name={issue.assignee.displayName ?? issue.assignee.email}
            avatarUrl={issue.assignee.avatarUrl}
            className="h-5 w-5"
            fallbackClassName="text-[0.5625rem]"
          />
        )}
      </div>
      <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
    </div>
  )
}

// ---------------------------------------------------------------------------
// StatusGroup
// ---------------------------------------------------------------------------

function StatusGroup({
  status,
  issues,
  onOpenIssue,
  onToggleDone,
}: {
  readonly status: IssueStatus
  readonly issues: Issue[]
  readonly onOpenIssue: (issue: Issue) => void
  readonly onToggleDone: (issue: Issue) => void
}) {
  // QA: groupes repliables (Backlog & co.)
  const [open, setOpen] = useState(true)
  return (
    <div>
      {/* Group header - cliquable pour replier/déplier */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 sticky top-9 z-20 border-b border-border bg-block-soft px-4 py-2 text-left transition-colors hover:bg-block-hover"
      >
        <ChevronDown className={cn("size-3.5 text-muted-foreground transition-transform", !open && "-rotate-90")} />
        {getCategoryIcon(status.category, status.color)}
        <span className="text-xs font-medium text-foreground">{status.name}</span>
        <span className="text-xs text-muted-foreground ml-1">{issues.length}</span>
      </button>

      {open && issues.map((issue) => (
        <IssueRow key={issue.id} issue={issue} onOpen={onOpenIssue} onToggleDone={onToggleDone} />
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// List page
// ---------------------------------------------------------------------------

export default function ProjectListPage() {
  const params = useParams()
  const workspace = extractParam(params.workspace)
  const projectId = Number(extractParam(params.id))

  const { issues, statuses, isLoading, fetchIssues, fetchStatuses, updateIssue } = useIssueStore()
  const { openIssue } = usePaneNavigation()
  const [filters, setFilters] = useState<IssueFilterState>(EMPTY_ISSUE_FILTERS)

  // QA3-9 : clic sur l'icône → bascule terminé / rouvert
  async function handleToggleDone(issue: Issue) {
    const done   = statuses.find((s) => s.category === "COMPLETED")
    const reopen = statuses.find((s) => s.isDefault)
      ?? statuses.find((s) => s.category === "UNSTARTED")
      ?? statuses.find((s) => s.category === "BACKLOG")
    const target = issue.status.category === "COMPLETED" ? reopen : done
    if (target && target.id !== issue.status.id) {
      // Succès muet : la ligne bascule (barré / coché). On ne signale que l'échec (updateIssue → null).
      const ok = await updateIssue(workspace, projectId, issue.id, { statusId: target.id })
      if (!ok) toast.error("Couldn't update status")
    }
  }

  useEffect(() => {
    if (!workspace || !projectId) return
    if (statuses.length === 0) fetchStatuses(workspace, projectId)
    fetchIssues(workspace, projectId)
  }, [workspace, projectId]) // eslint-disable-line react-hooks/exhaustive-deps

  const sortedStatuses = useMemo(
    () => [...statuses].sort((a, b) => a.position - b.position),
    [statuses]
  )

  const issuesByStatus = useMemo(() => {
    const map = new Map<number, Issue[]>()
    for (const s of statuses) map.set(s.id, [])
    for (const issue of applyIssueFilters(issues, filters)) {
      const col = map.get(issue.status.id)
      if (col) col.push(issue)
    }
    return map
  }, [issues, statuses, filters])

  if (isLoading && statuses.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-7 w-20" />
        <div className="overflow-hidden rounded-lg bg-card shadow-card">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-0">
              <Skeleton className="size-2 rounded-full" />
              <Skeleton className="size-3.5 rounded-full" />
              <Skeleton className="h-4 w-12" />
              <Skeleton className="h-4 flex-1 max-w-md" />
              <Skeleton className="ml-auto size-5 rounded-full" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      {/* Filtres en ligne - restent fixes pendant le scroll (QA2-30) */}
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <InlineIssueFilters issues={issues} value={filters} onChange={setFilters} />
      </div>
      <div className="@container m-px min-h-0 flex-1 overflow-y-auto rounded-lg bg-card shadow-card">
      {/* Header row - sticky en haut du scroll */}
      <div className="sticky top-0 z-30 flex items-center gap-3 px-4 py-2.5 border-b border-border bg-card text-xs text-muted-foreground">
        <div className="w-2 shrink-0" />
        <div className="w-3.5 shrink-0" />
        <div className="w-14 shrink-0">ID</div>
        <div className="flex-1">Title</div>
        <div className="hidden w-36 shrink-0 text-right @min-[640px]:block">Labels</div>
        <div className="hidden w-16 shrink-0 text-right @min-[420px]:block">Due</div>
        <div className="w-6 shrink-0" />
        <div className="w-3.5 shrink-0" />
      </div>

      {sortedStatuses.map((status) => {
        const groupIssues = issuesByStatus.get(status.id) ?? []
        return (
          <StatusGroup
            key={status.id}
            status={status}
            issues={groupIssues}
            onOpenIssue={(issue) => openIssue({ projectId, issueId: issue.id })}
            onToggleDone={handleToggleDone}
          />
        )
      })}
      </div>
    </div>
  )
}