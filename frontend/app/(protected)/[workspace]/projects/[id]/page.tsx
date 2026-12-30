"use client"

import { useEffect, useMemo, useState, useRef } from "react"
import { useParams } from "next/navigation"
import {
  Circle,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Plus,
  MoreHorizontal,
  Check,
  ChevronDown,
  Download,
  Pin,
  Flag,
  CalendarDays,
} from "lucide-react"
import { format } from "date-fns"
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core"

import { useTranslation } from "@/lib/i18n"
import { Button } from "@/components/ui/button"
import { LabelChip } from "@/components/ui/label-chip"
import { UserAvatar } from "@/components/ui/user-avatar"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { ColorPicker } from "@/components/ui/color-picker"
import { InlineIssueFilters } from "@/components/issues/issue-filters"
import { BulkAssignDialog } from "@/components/dialogs/bulk-assign-dialog"
import { CreateIssueDialog } from "@/components/dialogs/create-issue-dialog"
import { type IssueFilterState, EMPTY_ISSUE_FILTERS, applyIssueFilters } from "@/lib/issue-filters"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import { CONSTANTS_EN } from "@/lib/constants_en"
import { fillText } from "@/lib/delivery/result-card"
import { useIssueStore } from "@/lib/store/issue-store"
import { usePaneNavigation } from "@/lib/hooks/use-pane-navigation"
import { useProjectRealtime } from "@/lib/hooks/use-project-realtime"
import { downloadProjectBundle, downloadProjectExport } from "@/lib/api/project-service"
import { notifyProgress } from "@/lib/notify"
import { toast } from "sonner"
import type { Issue, IssueStatus, IssueStatusCategory, IssuePriority } from "@/lib/api/issue-service"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CATEGORY_OPTIONS: { value: IssueStatusCategory; label: string; color: string }[] = [
  { value: "BACKLOG",   label: "Backlog",    color: "#736e67" },
  { value: "UNSTARTED", label: "Not started", color: "#2f6bf6" },
  { value: "STARTED",   label: "In progress",   color: "#ffaa0d" },
  { value: "COMPLETED", label: "Done",    color: "#418b5c" },
  { value: "CANCELLED", label: "Cancelled",     color: "#e14322" },
]

function getCategoryIcon(category: IssueStatusCategory, color: string, size = "size-3.5") {
  const cls = `${size} shrink-0`
  switch (category) {
    case "BACKLOG":   return <Circle       className={cls} style={{ color }} />
    case "UNSTARTED": return <Circle       className={cls} style={{ color }} />
    case "STARTED":   return <RefreshCw   className={cls} style={{ color }} />
    case "COMPLETED": return <CheckCircle2 className={cls} style={{ color }} />
    case "CANCELLED": return <XCircle     className={cls} style={{ color }} />
  }
}

function extractParam(p: string | string[] | undefined): string {
  if (typeof p === "string") return p
  if (Array.isArray(p)) return p[0] ?? ""
  return ""
}

// ---------------------------------------------------------------------------
// Chips de carte (priorite, echeance) - structure facon Linear, style TaskForce
// ---------------------------------------------------------------------------

/** Chip de priorite : teinte douce par niveau (rien pour NONE). */
const PRIORITY_CHIP: Record<IssuePriority, { label: string; cls: string } | null> = {
  URGENT: { label: "Urgent", cls: "bg-tint-red text-ink-red" },
  HIGH:   { label: "High",   cls: "bg-tint-yellow text-ink-yellow" },
  MEDIUM: { label: "Medium", cls: "bg-tint-blue text-ink-blue" },
  LOW:    { label: "Low",    cls: "bg-soft text-muted-foreground" },
  NONE:   null,
}

function PriorityChip({ priority }: { readonly priority: IssuePriority }) {
  const p = PRIORITY_CHIP[priority]
  if (!p) return null
  return (
    <span className={cn("inline-flex h-5 items-center gap-1 rounded-full px-2 text-2xs font-medium leading-none", p.cls)}>
      <Flag className="size-2.5 shrink-0" strokeWidth={2.5} />
      {p.label}
    </span>
  )
}

/** Echeance proche (aujourd'hui, demain ou depassee) -> peinte en ambre. */
function isDueSoon(due?: string | null): boolean {
  if (!due) return false
  const d = new Date(due)
  if (Number.isNaN(d.getTime())) return false
  const limit = new Date()
  limit.setHours(0, 0, 0, 0)
  limit.setDate(limit.getDate() + 1)
  return d <= limit
}

function formatDue(due?: string | null): string | null {
  if (!due) return null
  const d = new Date(due)
  if (Number.isNaN(d.getTime())) return null
  return format(d, "d MMM")
}

/** Echeance : icone calendrier + date courte, ambre si proche. */
function DueChip({ due }: { readonly due?: string | null }) {
  const label = formatDue(due)
  if (!label) return null
  return (
    <span className={cn("inline-flex items-center gap-1 text-2xs tabular-nums",
      isDueSoon(due) ? "text-ink-yellow" : "text-muted-foreground")}>
      <CalendarDays className="size-3 shrink-0" strokeWidth={2.25} />
      {label}
    </span>
  )
}

// ---------------------------------------------------------------------------
// IssueCard (draggable)
// ---------------------------------------------------------------------------

function IssueCard({
  issue,
  statuses,
  onStatusChange,
  onOpen,
  arrived = false,
  onArrived,
}: {
  readonly issue: Issue
  readonly statuses: IssueStatus[]
  readonly onStatusChange: (issueId: number, statusId: number) => void
  readonly onOpen: (issue: Issue) => void
  /** L'issue vient d'arriver sur le board : la carte s'allume une fois. */
  readonly arrived?: boolean
  readonly onArrived?: () => void
}) {
  // Seule la souris (ou le doigt) déplace une carte : pas de rôle ni d'aide de dnd-kit pour un geste au clavier qui n'existe pas.
  // Au clavier, le titre ouvre l'issue et le menu change son statut.
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `card-${issue.id}`,
    data: { issueId: issue.id, statusId: issue.status.id },
  })

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      onClick={() => onOpen(issue)}
      onAnimationEnd={arrived ? onArrived : undefined}
      className={cn(
        "group/card relative rounded-md bg-card p-3 shadow-card transition-shadow duration-150 cursor-grab active:cursor-grabbing motion-reduce:transition-none",
        // Le clone suit le curseur via <DragOverlay> ; on laisse un placeholder estompe en place
        isDragging ? "opacity-40" : "hover:shadow-raised",
        arrived && "card-arrive"
      )}
    >
      {/* Priorite + labels */}
      {(issue.priority !== "NONE" || issue.labels.length > 0) && (
        <div className="mb-2 flex flex-wrap items-center gap-1">
          <PriorityChip priority={issue.priority} />
          {issue.labels.map((label) => (
            <LabelChip key={label.id} name={label.name} color={label.color} />
          ))}
        </div>
      )}

      {/* Titre */}
      <p className="text-sm font-medium leading-snug tracking-[-0.005em] text-foreground line-clamp-2">
        {issue.pinned && <Pin className="mr-1 -mt-0.5 inline size-3 fill-shape-yellow text-shape-yellow" aria-label="Pinned" />}
        {/* Le titre est le bouton de la carte, étendu à toute sa surface : un clic remonte à la carte, Entrée aussi. */}
        <button type="button" className="cursor-[inherit] text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring">
          {issue.title}
        </button>
      </p>

      {/* Note (description) */}
      {issue.description && (
        <p className="mt-1 line-clamp-2 text-xs leading-snug text-muted-foreground">{issue.description}</p>
      )}

      {/* Footer : identifiant + echeance + points | assigne + statut */}
      <div className="mt-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="shrink-0 font-mono text-2xs text-muted-foreground">{issue.identifier}</span>
          <DueChip due={issue.dueDate} />
          {issue.storyPoints != null && (
            <span className="inline-flex shrink-0 items-center rounded-full bg-soft px-1.5 py-0.5 text-2xs font-medium tabular-nums text-muted-foreground">
              {issue.storyPoints} pts
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Raccourci de statut : discret, apparait au survol */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                className="relative z-10 flex h-6 items-center gap-0.5 rounded-sm px-1 text-muted-foreground opacity-0 transition-opacity hover:bg-soft hover:text-foreground focus-visible:opacity-100 group-hover/card:opacity-100 data-[state=open]:opacity-100"
                title={CONSTANTS_EN.accessibility.changeStatus}
                aria-label={CONSTANTS_EN.accessibility.changeStatus}
              >
                {getCategoryIcon(issue.status.category, issue.status.color, "size-3")}
                <ChevronDown className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {[...statuses].sort((a, b) => a.position - b.position).map((s) => (
                <DropdownMenuItem
                  key={s.id}
                  className="gap-2 text-xs"
                  onClick={() => onStatusChange(issue.id, s.id)}
                >
                  {getCategoryIcon(s.category, s.color)}
                  {s.name}
                  {s.id === issue.status.id && <Check className="ml-auto size-3.5" aria-hidden="true" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {issue.assignee && (
            <UserAvatar
              email={issue.assignee.email}
              name={issue.assignee.displayName ?? issue.assignee.email}
              avatarUrl={issue.assignee.avatarUrl}
              className="size-5"
              fallbackClassName="text-[0.5625rem]"
            />
          )}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// IssueCardPreview - clone rendu dans le <DragOverlay> (suit le curseur, fluide)
// ---------------------------------------------------------------------------

function IssueCardPreview({ issue }: { readonly issue: Issue }) {
  return (
    <div className="w-64 rotate-2 cursor-grabbing rounded-md bg-card p-3 shadow-window">
      {(issue.priority !== "NONE" || issue.labels.length > 0) && (
        <div className="mb-2 flex flex-wrap items-center gap-1">
          <PriorityChip priority={issue.priority} />
          {issue.labels.map((label) => (
            <LabelChip key={label.id} name={label.name} color={label.color} />
          ))}
        </div>
      )}
      <p className="text-sm font-medium leading-snug tracking-[-0.005em] text-foreground line-clamp-2">{issue.title}</p>
      {issue.description && (
        <p className="mt-1 line-clamp-2 text-xs leading-snug text-muted-foreground">{issue.description}</p>
      )}
      <div className="mt-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="font-mono text-2xs text-muted-foreground">{issue.identifier}</span>
          <DueChip due={issue.dueDate} />
        </div>
        {issue.assignee && (
          <UserAvatar
            email={issue.assignee.email}
            name={issue.assignee.displayName ?? issue.assignee.email}
            avatarUrl={issue.assignee.avatarUrl}
            className="size-5"
            fallbackClassName="text-[0.5625rem]"
          />
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// BoardColumn (droppable)
// ---------------------------------------------------------------------------

function BoardColumn({
  status,
  issues,
  statuses,
  workspaceSlug,
  projectId,
  onStatusChange,
  onDeleteStatus,
  onRenameStatus,
  onChangeColor,
  onOpenIssue,
  isOver,
  arrivedId,
  onArrived,
  t,
}: {
  readonly status: IssueStatus
  readonly issues: Issue[]
  readonly statuses: IssueStatus[]
  readonly workspaceSlug: string
  readonly projectId: number
  readonly onStatusChange: (issueId: number, statusId: number) => void
  readonly onDeleteStatus: (statusId: number) => void
  readonly onRenameStatus: (statusId: number, name: string) => void
  readonly onChangeColor: (statusId: number, color: string) => void
  readonly onOpenIssue: (issue: Issue) => void
  readonly isOver: boolean
  readonly arrivedId: number | null
  readonly onArrived: () => void
  readonly t: (k: string) => string
}) {
  const [editing, setEditing] = useState(false)
  const [editName, setEditName] = useState(status.name)
  const inputRef = useRef<HTMLInputElement>(null)

  const { setNodeRef } = useDroppable({ id: `col-${status.id}`, data: { statusId: status.id } })

  function startEdit() {
    setEditName(status.name)
    setEditing(true)
    setTimeout(() => inputRef.current?.focus(), 50)
  }

  function commitEdit() {
    const trimmed = editName.trim()
    if (trimmed && trimmed !== status.name) {
      onRenameStatus(status.id, trimmed)
    }
    setEditing(false)
  }

  function onEditKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") { e.preventDefault(); commitEdit() }
    if (e.key === "Escape") { setEditing(false); setEditName(status.name) }
  }

  return (
    <div className="flex h-full min-h-0 w-70 shrink-0 flex-col rounded-lg bg-well p-2.5">
      {/* En-tete : pastille de couleur + nom (renommable) + compteur + menu */}
      <div className="group/col flex shrink-0 items-center gap-2 px-1 pb-1">
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: status.color }} />
        {editing ? (
          <input
            ref={inputRef}
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            onKeyDown={onEditKeyDown}
            onBlur={commitEdit}
            aria-label={CONSTANTS_EN.accessibility.columnName}
            className="min-w-0 flex-1 rounded-sm bg-card px-1.5 py-0.5 text-ui font-medium tracking-[-0.005em] text-foreground outline-none ring-2 ring-ring"
          />
        ) : (
          <button
            type="button"
            className="min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left text-ui font-medium tracking-[-0.005em] text-foreground hover:text-foreground"
            onDoubleClick={startEdit}
            onKeyDown={(e) => e.key === "Enter" && startEdit()}
            title="Double-click to rename"
          >
            {status.name}
          </button>
        )}
        <span className="grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full bg-soft px-1.5 text-2xs font-medium tabular-nums text-muted-foreground">
          {issues.length}
        </span>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={fillText(CONSTANTS_EN.accessibility.columnOptionsOf, { name: status.name })}
              title={CONSTANTS_EN.accessibility.columnOptions}
              className="ml-auto flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity hover:bg-soft hover:text-foreground focus-visible:opacity-100 group-hover/col:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem className="gap-2 text-xs" onClick={startEdit}>
              Rename
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-2xs font-normal text-muted-foreground">Color</DropdownMenuLabel>
            <div className="px-2 py-1.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <ColorPicker value={status.color} onChange={(c) => onChangeColor(status.id, c)} />
            </div>
            {!status.isDefault && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="gap-2 text-xs text-destructive focus:text-destructive"
                  onClick={() => onDeleteStatus(status.id)}
                >
                  Delete
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Cartes (droppable) - scroll interne par colonne */}
      <div
        ref={setNodeRef}
        className={cn(
          // Un pixel d'air autour des cartes : la zone défile, elle couperait leur contour.
          "-mx-1 mt-2 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto rounded-md px-1 py-px transition-colors",
          isOver && "bg-soft"
        )}
      >
        {issues.map((issue) => (
          <IssueCard
            key={issue.id}
            issue={issue}
            statuses={statuses}
            onStatusChange={onStatusChange}
            onOpen={onOpenIssue}
            arrived={issue.id === arrivedId}
            onArrived={onArrived}
          />
        ))}

        {/* Ajouter une issue dans la colonne (statut pré-rempli), juste après sa dernière carte : une colonne vide
            montre le geste sous son titre, au lieu d'un cadre « vide » et d'un bouton tout en bas (revue UX du
            01/11/2026). Le compteur de l'en-tête dit déjà qu'elle est vide. */}
        <CreateIssueDialog projectId={projectId} workspaceSlug={workspaceSlug} defaultStatusId={status.id}>
          <button
            type="button"
            className="flex h-control-sm w-full shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-soft hover:text-foreground"
          >
            <Plus className="size-3.5" aria-hidden />
            {t("projects.detail.addIssue")}
          </button>
        </CreateIssueDialog>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Add Column popover
// ---------------------------------------------------------------------------

function AddColumnPopover({
  workspaceSlug,
  projectId,
}: {
  readonly workspaceSlug: string
  readonly projectId: number
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [category, setCategory] = useState<IssueStatusCategory>("UNSTARTED")
  const [color, setColor] = useState("#2f6bf6")
  const [loading, setLoading] = useState(false)
  const { createStatus } = useIssueStore()

  async function handleCreate() {
    const trimmed = name.trim()
    if (!trimmed) return
    setLoading(true)
    const created = await createStatus(workspaceSlug, projectId, { name: trimmed, category, color })
    setLoading(false)
    if (!created) {
      // On ne ferme/réinitialise le formulaire que si la colonne a bien été créée ; sinon on toaste
      // l'échec et on laisse l'utilisateur réessayer (la nouvelle colonne apparaissant = succès visible).
      toast.error("Couldn't create column")
      return
    }
    setName("")
    setCategory("UNSTARTED")
    setColor("#2f6bf6")
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-11 w-70 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-well text-muted-foreground transition-colors hover:bg-block hover:text-foreground"
        >
          <Plus className="size-4" aria-hidden="true" />
          <span className="text-xs font-medium">New column</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-4" align="start">
        <p className="text-sm font-semibold mb-3">Create a column</p>
        <div className="flex flex-col gap-3">
          <Input
            placeholder="Column name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleCreate()}
            className="h-8 text-sm"
            autoFocus
          />
          <div>
            <p className="text-xs text-muted-foreground mb-1.5">Category</p>
            <div className="flex flex-wrap gap-1.5">
              {CATEGORY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={category === opt.value}
                  onClick={() => setCategory(opt.value)}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full bg-soft px-2.5 py-1 text-xs transition-colors hover:bg-soft-hover",
                    category === opt.value ? "text-foreground ring-1 ring-inset ring-primary" : "text-muted-foreground"
                  )}
                >
                  <span className="size-2 rounded-full" style={{ backgroundColor: opt.color }} />
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground mb-1.5">Color</p>
            <ColorPicker value={color} onChange={setColor} />
          </div>
          <Button size="sm" className="w-full" onClick={handleCreate} disabled={!name.trim() || loading}>
            {loading ? "Creating…" : "Create"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

// ---------------------------------------------------------------------------
// Board page
// ---------------------------------------------------------------------------

export default function ProjectBoardPage() {
  const { t } = useTranslation()
  const params = useParams()
  const { openIssue } = usePaneNavigation()
  const workspace = extractParam(params.workspace)
  const projectId = Number(extractParam(params.id))

  const { issues, statuses, error, fetchIssues, fetchStatuses, createStatus, clearIssues, updateIssue, deleteStatus, updateStatus } = useIssueStore()

  // Temps réel : le board se met à jour en direct sur les events d'issues (PROD-1.6)
  useProjectRealtime(projectId || null)

  // Une issue qui arrive sur le board déjà chargé (créée ici, par un coéquipier, ou par Cortex depuis la barre) allume
  // sa carte une fois : on voit où l'action a eu lieu, sous la conversation dépliée (revue UX du 01/11/2026). Le
  // premier chargement n'allume rien.
  const [arrivedId, setArrivedId] = useState<number | null>(null)
  useEffect(() => useIssueStore.subscribe((state, prev) => {
    if (prev.loadedProjectId !== projectId || state.issues.length <= prev.issues.length) return
    const before = new Set(prev.issues.map((i) => i.id))
    const added = state.issues.find((i) => !before.has(i.id))
    if (added) setArrivedId(added.id)
  }), [projectId])

  const [initializing, setInitializing] = useState(true)
  const [overColumnId, setOverColumnId] = useState<number | null>(null)
  const [activeIssue, setActiveIssue] = useState<Issue | null>(null)
  const [filters, setFilters] = useState<IssueFilterState>(EMPTY_ISSUE_FILTERS)

  const sensors = useSensors(
    // Distance d'activation : un simple clic ouvre l'issue, un glissé > 6px déclenche le drag
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  )

  useEffect(() => {
    if (!workspace || !projectId) return
    clearIssues()
    setInitializing(true)
    void (async () => {
      try {
        const loaded = await fetchStatuses(workspace, projectId)
        await fetchIssues(workspace, projectId)
        // Fallback : seed côté front si le backend n'a rien retourné
        if (loaded.length === 0) {
          const defaults: Array<{ name: string; category: IssueStatusCategory; color: string }> = [
            { name: "Backlog",     category: "BACKLOG",   color: "#736e67" },
            { name: "Todo",        category: "UNSTARTED", color: "#2f6bf6" },
            { name: "In Progress", category: "STARTED",   color: "#ffaa0d" },
            { name: "Done",        category: "COMPLETED", color: "#418b5c" },
          ]
          for (const s of defaults) {
            await createStatus(workspace, projectId, s)
          }
        }
      } finally {
        setInitializing(false)
      }
    })()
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

  async function handleStatusChange(issueId: number, statusId: number) {
    if (!workspace) return
    // Succès muet : la carte change de colonne (UI). On ne signale que l'échec (updateIssue → null).
    const ok = await updateIssue(workspace, projectId, issueId, { statusId })
    if (!ok) toast.error("Couldn't move issue")
  }

  async function handleDeleteStatus(statusId: number) {
    if (!workspace) return
    // Échec fréquent : 409 quand la colonne contient encore des issues.
    const ok = await deleteStatus(workspace, projectId, statusId)
    if (!ok) toast.error("Couldn't delete column - move its issues first")
  }

  async function handleRenameStatus(statusId: number, name: string) {
    if (!workspace) return
    const ok = await updateStatus(workspace, projectId, statusId, { name })
    if (!ok) toast.error("Couldn't rename column")
  }

  async function handleChangeColor(statusId: number, color: string) {
    if (!workspace) return
    const ok = await updateStatus(workspace, projectId, statusId, { color })
    if (!ok) toast.error("Couldn't update column color")
  }

  function handleDragStart(event: DragStartEvent) {
    setOverColumnId(null)
    const data = event.active.data.current as { issueId?: number } | undefined
    setActiveIssue(issues.find((i) => i.id === data?.issueId) ?? null)
  }

  function handleDragOver(event: DragEndEvent) {
    const overData = event.over?.data.current as { statusId?: number } | undefined
    setOverColumnId(overData?.statusId ?? null)
  }

  async function handleDragEnd(event: DragEndEvent) {
    setOverColumnId(null)
    setActiveIssue(null)
    const activeData = event.active.data.current as { issueId?: number; statusId?: number } | undefined
    const overData = event.over?.data.current as { statusId?: number } | undefined
    if (!workspace || !activeData?.issueId || !overData?.statusId) return
    if (activeData.statusId === overData.statusId) return
    // Succès muet : la carte se déplace dans sa nouvelle colonne (UI). On ne signale que l'échec.
    const ok = await updateIssue(workspace, projectId, activeData.issueId, { statusId: overData.statusId })
    if (!ok) toast.error("Couldn't move issue")
  }

  // Export COMPLET du projet (serveur) - issues + descriptions + commentaires + activité (P1b bêta).
  // Barre de progression (progression réelle du téléchargement) au lieu d'un simple appel muet.
  async function exportProject(format: "csv" | "json") {
    if (!workspace) return
    const progress = notifyProgress(`Exporting ${format.toUpperCase()}`, {
      description: "Preparing your project export…",
    })
    try {
      await downloadProjectExport(workspace, projectId, format, (pct) => progress.setProgress(pct))
      progress.success("Export ready")
    } catch {
      progress.error("Export failed. Please try again.")
    }
  }

  // Fichier de projet TaskForce : le projet entier, à importer dans la webapp ou l'app desktop, ou à garder.
  async function exportProjectFile() {
    if (!workspace) return
    const progress = notifyProgress("Exporting the project file", {
      description: "Packing issues, history and attachments…",
    })
    try {
      await downloadProjectBundle(workspace, projectId, (pct) => progress.setProgress(pct))
      progress.success("Project file ready")
    } catch {
      progress.error("Export failed. Please try again.")
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-0">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 mb-4 shrink-0">
        <InlineIssueFilters issues={issues} value={filters} onChange={setFilters} />
        <div className="ml-auto flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs">
                <Download className="size-3.5" />
                Export
                <ChevronDown className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Move or back up</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => void exportProjectFile()}>
                TaskForce project file (.zip)
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">For other tools</DropdownMenuLabel>
              <DropdownMenuItem disabled={issues.length === 0} onSelect={() => void exportProject("csv")}>
                CSV (issues and details)
              </DropdownMenuItem>
              <DropdownMenuItem disabled={issues.length === 0} onSelect={() => void exportProject("json")}>
                JSON (issues, comments and activity)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <BulkAssignDialog slug={workspace} projectId={projectId} issues={issues} />
        </div>
      </div>

      {/* Error banner */}
      {error && !initializing && (
        <div role="alert" className="mb-4 flex items-center justify-between rounded-md bg-tint-red px-4 py-2.5 text-xs text-ink-red">
          <span>Couldn&apos;t load this board. Please try again.</span>
          <button
            type="button"
            className="ml-4 underline hover:no-underline"
            onClick={() => {
              clearIssues()
              setInitializing(true)
              void fetchStatuses(workspace, projectId).then(() => fetchIssues(workspace, projectId)).finally(() => setInitializing(false))
            }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Un projet sans issue le dit une fois, avec les deux façons d'en créer une, au lieu de quatre colonnes vides. */}
      {!initializing && !error && issues.length === 0 && (
        <p className="mb-3 shrink-0 text-xs text-muted-foreground">{t("projects.detail.emptyBoard")}</p>
      )}

      {initializing ? (
        <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
          {Array.from({ length: 4 }).map((_, c) => (
            <div key={c} className="flex w-70 shrink-0 flex-col gap-2 rounded-lg bg-well p-2.5">
              <Skeleton className="mb-1 h-5 w-28" />
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-20 w-full" />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragEnd={handleDragEnd}
          onDragCancel={() => { setOverColumnId(null); setActiveIssue(null) }}
        >
          <div className="flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto pb-2">
            {sortedStatuses.map((status) => (
              <BoardColumn
                key={status.id}
                status={status}
                issues={issuesByStatus.get(status.id) ?? []}
                statuses={sortedStatuses}
                workspaceSlug={workspace}
                projectId={projectId}
                onStatusChange={handleStatusChange}
                onDeleteStatus={handleDeleteStatus}
                onRenameStatus={handleRenameStatus}
                onChangeColor={handleChangeColor}
                onOpenIssue={(issue) => openIssue({ projectId, issueId: issue.id })}
                isOver={overColumnId === status.id}
                arrivedId={arrivedId}
                onArrived={() => setArrivedId(null)}
                t={t}
              />
            ))}
            <AddColumnPopover workspaceSlug={workspace} projectId={projectId} />
          </div>

          {/* Clone qui suit le curseur - DnD fluide (QA2-14) */}
          <DragOverlay dropAnimation={null}>
            {activeIssue ? <IssueCardPreview issue={activeIssue} /> : null}
          </DragOverlay>
        </DndContext>
      )}
    </div>
  )
}
