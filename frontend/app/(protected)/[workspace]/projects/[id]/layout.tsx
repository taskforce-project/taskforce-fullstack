"use client"

import { useEffect } from "react"
import Link from "next/link"
import { useParams, usePathname } from "next/navigation"
import {
  LayoutGrid,
  List,
  AlignLeft,
  RefreshCw,
  CalendarRange,  Users,
  Settings,
  Plus,
  MoreHorizontal,
  Star,
  Workflow,
} from "lucide-react"

import { useTranslation } from "@/lib/i18n"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { UserAvatar } from "@/components/ui/user-avatar"
import { ScrollableTabs } from "@/components/ui/scrollable-tabs"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { CreateIssueDialog } from "@/components/dialogs/create-issue-dialog"
import { cn } from "@/lib/utils"
import { useProjectStore } from "@/lib/store/project-store"
import { IS_DESKTOP } from "@/lib/desktop"
import type { UpdateProjectPayload } from "@/lib/api/project-service"
import { WorkflowTitleControls } from "@/components/workflow/workflow-title-controls"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useWorkflowViewStore } from "@/lib/store/workflow-view-store"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractParam(p: string | string[] | undefined): string {
  if (typeof p === "string") return p
  if (Array.isArray(p)) return p[0] ?? ""
  return ""
}

// ---------------------------------------------------------------------------
// Nav tabs config
// ---------------------------------------------------------------------------

type ProjectTab = {
  key: string
  icon: React.ElementType
  pathSuffix: string
}

const PROJECT_TABS: ProjectTab[] = [
  { key: "detail.board", icon: LayoutGrid, pathSuffix: "" },
  // Le workflow du projet (séance n°25, W1) : la même carte que le tableau, pilotée sur ses nœuds.
  { key: "detail.workflow", icon: Workflow, pathSuffix: "/workflow" },
  { key: "detail.list", icon: List, pathSuffix: "/list" },
  { key: "detail.roadmap", icon: CalendarRange, pathSuffix: "/roadmap" },
  { key: "detail.backlog", icon: AlignLeft, pathSuffix: "/backlog" },
  { key: "detail.cycles", icon: RefreshCw, pathSuffix: "/cycles" },
  // App desktop : pas d'équipes, on y travaille seul avec ses agents.
  ...(IS_DESKTOP ? [] : [{ key: "detail.teams", icon: Users, pathSuffix: "/teams" }]),
  { key: "detail.settings", icon: Settings, pathSuffix: "/settings" },
]

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export default function ProjectLayout({ children }: { readonly children: React.ReactNode }) {
  const { t } = useTranslation()
  const params = useParams()
  const pathname = usePathname()

  const workspace = extractParam(params.workspace)
  const projectId = extractParam(params.id) || "0"

  const { projects, fetchProjects, archiveProject, updateProject, setActiveProject, toggleFavorite } = useProjectStore()
  const setLegendOpen = useWorkflowViewStore((s) => s.setLegendOpen)
  const legend = usePreferencesStore((s) => s.t.workflow.legend)

  useEffect(() => {
    if (workspace && projects.length === 0) {
      fetchProjects(workspace)
    }
  }, [workspace, projects.length, fetchProjects])

  const project = projects.find((p) => p.id === Number(projectId))

  useEffect(() => {
    if (project) setActiveProject(project)
  }, [project, setActiveProject])
  const basePath = `/${workspace}/projects/${projectId}`

  function isTabActive(suffix: string): boolean {
    if (suffix === "") {
      // Board is active only when we're exactly at /projects/[id]
      return pathname === basePath
    }
    return pathname.startsWith(basePath + suffix)
  }
  // Le workflow met dans cette ligne son direct, sa densité et son filtre (séance n°25, §3), à la place des visages.
  const onWorkflow = isTabActive("/workflow")

  return (
    <div className="mx-auto flex h-full w-full max-w-screen-2xl flex-col">
      {/* L'en-tête du projet, dans son volet : le nom du projet est le titre du volet (R124, un titre par volet) ; restent
          ses onglets et ses gestes, sur une seule ligne. Quand la place manque, les visages se replient d'abord, puis les
          onglets défilent. */}
      <div className="@container flex shrink-0 items-center gap-3">
        <div className="min-w-0 flex-1">
          {/* Tab nav - bande scrollable avec chevrons (l'onglet Settings restait hors écran, QA3) */}
          <ScrollableTabs activeKey={pathname}>
            {PROJECT_TABS.map(({ key, icon: Icon, pathSuffix }) => {
              const active = isTabActive(pathSuffix)
              return (
                <Link
                  key={key}
                  href={basePath + pathSuffix}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium outline-none transition-colors duration-150 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
                    active ? "bg-soft text-foreground" : "text-muted-foreground hover:bg-soft hover:text-foreground"
                  )}
                >
                  <Icon className="h-4 w-4" />
                  {t(`projects.${key}`)}
                  {key === "detail.board" && (project?.openIssues ?? 0) > 0 && (
                    <Badge
                      variant="secondary"
                      className="h-4 min-w-4 bg-soft px-1 text-xs tabular-nums"
                    >
                      {project?.openIssues}
                    </Badge>
                  )}
                </Link>
              )
            })}
          </ScrollableTabs>
        </div>

          <div className="flex shrink-0 items-center gap-1">
            {onWorkflow && <WorkflowTitleControls projectId={Number(projectId)} />}
            {/* Members avatars */}
            <div className={cn("mr-1 -space-x-2", onWorkflow ? "hidden" : "hidden @min-[860px]:flex")}>
              {(project?.members ?? []).slice(0, 3).map((m) => (
                <UserAvatar
                  key={m.userId}
                  email={m.email}
                  name={m.displayName ?? m.email}
                  avatarUrl={m.avatarUrl}
                  className="h-7 w-7 ring-2 ring-background"
                  fallbackClassName="text-[0.5625rem]"
                />
              ))}
              {(project?.members?.length ?? 0) > 3 && (
                <div className="h-7 w-7 rounded-full bg-muted ring-2 ring-background flex items-center justify-center">
                  <span className="text-[0.5625rem] text-muted-foreground">+{(project?.members?.length ?? 0) - 3}</span>
                </div>
              )}
            </div>

            <Button
              size="sm"
              variant="ghost"
              className="h-8 w-8 p-0 hidden sm:flex"
              disabled={!project}
              onClick={() => project && toggleFavorite(workspace, project.id, !project.isFavorite)}
              title={project?.isFavorite ? "Remove from favorites" : "Add to favorites"}
            >
              <Star className={cn("h-4 w-4", project?.isFavorite && "fill-shape-yellow text-shape-yellow")} />
            </Button>

            <CreateIssueDialog projectId={Number(projectId)} workspaceSlug={workspace}>
              <Button size="sm" className="mx-1 h-8 gap-1.5 text-xs">
                <Plus className="h-3.5 w-3.5" />
                {t("projects.detail.newIssue")}
              </Button>
            </CreateIssueDialog>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost" className="h-8 w-8 p-0" aria-label={t("projects.detail.moreActions")} title={t("projects.detail.moreActions")}>
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {onWorkflow && <DropdownMenuItem onClick={() => setLegendOpen(true)}>{legend}</DropdownMenuItem>}
                {project?.status === "ARCHIVED" ? (
                  <DropdownMenuItem
                    onClick={() => updateProject(workspace, Number(projectId), { status: "ACTIVE" } as UpdateProjectPayload)}
                  >
                    Reactivate project
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem
                    onClick={() => archiveProject(workspace, Number(projectId))}
                  >
                    Archive project
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
      </div>

      {/* Page content - one-screen : scroll interne ici (et par colonne sur le board) */}
      <div className="min-h-0 flex-1 overflow-y-auto pt-4">
        {children}
      </div>
    </div>
  )
}
