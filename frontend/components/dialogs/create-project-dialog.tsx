"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { FolderKanban, Loader2, DownloadCloud, Plug, Github, FileArchive } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { BrandLogo } from "@/components/ui/brand-logo"
import { DesktopGitHubConnect } from "@/components/desktop/desktop-github-connect"
import { ProjectIconPicker } from "@/components/ui/project-icon-picker"
import { ColorPalettePicker, PROJECT_COLORS } from "@/components/ui/color-palette-picker"
import { ProjectVisibilityPicker } from "@/components/ui/project-visibility-picker"
import { BundleOrigin } from "@/components/transfer/bundle-origin"
import type { BundleFrom } from "@/lib/api/project-service"
import { useWorkspaceStore } from "@/lib/store/workspace-store"
import { useProjectStore } from "@/lib/store/project-store"
import { useCreateProjectStore } from "@/lib/store/create-project-store"
import { useFocusReturn } from "@/lib/hooks/use-focus-return"
import {
  getIntegrationCatalog,
  importMcpProject,
  startMcpOAuth,
  connectGitHub,
  getGitHubStatus,
  getGitHubRepos,
  type ConnectorView,
  type GitHubRepo,
} from "@/lib/api/integration-service"
import { IS_DESKTOP } from "@/lib/desktop"
import { useDesktopToolsStore } from "@/lib/store/desktop-tools-store"
import { cn } from "@/lib/utils"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface CreateProjectDialogProps {
  /** Contrôlé : ouvert/fermé piloté par l'appelant (le modal est global, cf. `useCreateProjectStore`). */
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

type Mode = "blank" | "import" | "file"

/** Catégorie des outils depuis lesquels on peut importer un projet (des issues). */
const PM_CATEGORY = "TICKETS_PROJECTS"

// ---------------------------------------------------------------------------
// CreateProjectDialog - deux modes : projet vierge, ou import d'un projet depuis un outil connecté
// en MCP (TF-MCP-04). En mode import : grille de logos des préréglages de gestion de projet que montre le
// catalogue (ceux essayés, Linear seul aujourd'hui, et ceux déjà connectés : TF-J1-3), avec connexion 1-clic
// inline pour les outils pas encore branchés.
// ---------------------------------------------------------------------------

/** Brouillon mis de côté le temps d'un aller-retour chez GitHub (la page est quittée : l'état React est perdu). */
const DRAFT_KEY = "tf-create-project-draft"
interface ProjectDraft { name: string; identifier: string; description: string }

function saveProjectDraft(draft: ProjectDraft) {
  try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)) } catch { /* stockage indisponible : on perd le brouillon, pas la connexion */ }
}

function takeProjectDraft(): ProjectDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY)
    sessionStorage.removeItem(DRAFT_KEY)
    if (!raw) return null
    const d = JSON.parse(raw) as Partial<ProjectDraft>
    return { name: String(d.name ?? ""), identifier: String(d.identifier ?? ""), description: String(d.description ?? "") }
  } catch {
    return null
  }
}

/** « Mobile App v2 » -> « mobile-app-v2 » : nom de dépôt proposé à partir du nom du projet. */
export function toRepoName(projectName: string): string {
  return projectName.toLowerCase().replaceAll(/[^a-z0-9._-]+/g, "-").replaceAll(/^-+|-+$/g, "").slice(0, 100)
}

export function CreateProjectDialog({ open, onOpenChange }: CreateProjectDialogProps) {
  const router = useRouter()
  const focusReturn = useFocusReturn(open)
  const slug = useWorkspaceStore((s) => s.activeWorkspace?.slug)
  const createProject = useProjectStore((s) => s.createProject)
  const linkRepo = useProjectStore((s) => s.linkRepo)
  const preselectImportSource = useCreateProjectStore((s) => s.importSource)
  const repoSetup = useCreateProjectStore((s) => s.repoSetup)
  // App desktop : GitHub passe par le GitHub CLI de la personne, pas par l'intégration de l'espace.
  const desktopGitHub = useDesktopToolsStore((s) => s.status?.github ?? null)
  const desktopRepos = useDesktopToolsStore((s) => s.repos)
  const refreshTools = useDesktopToolsStore((s) => s.refresh)
  const fetchDesktopRepos = useDesktopToolsStore((s) => s.fetchRepos)
  const resolveDesktopRepo = useDesktopToolsStore((s) => s.resolveRepo)

  const [mode, setMode] = useState<Mode>("blank")
  const [isLoading, setIsLoading] = useState(false)

  // -- Mode « vierge » --
  const [name, setName] = useState("")
  const [identifier, setIdentifier] = useState("")
  const [description, setDescription] = useState("")
  const [iconUrl, setIconUrl] = useState<string | null>(null)
  const [color, setColor] = useState<string>(PROJECT_COLORS[0])
  const [isPublic, setIsPublic] = useState(false)

  // -- Dépôt de code (optionnel, façon Linear) : aucun / créer / lier un existant (TF-AGENT-DELIVERY) --
  const [repoMode, setRepoMode] = useState<"none" | "create" | "link">("none")
  const [repoName, setRepoName] = useState("")
  const [repoPrivate, setRepoPrivate] = useState(true)
  const [linkRepoFullName, setLinkRepoFullName] = useState("")
  const [githubConnected, setGithubConnected] = useState<boolean | null>(null)
  const [githubRepos, setGithubRepos] = useState<GitHubRepo[]>([])
  const [reposLoading, setReposLoading] = useState(false)
  const [connectingGithub, setConnectingGithub] = useState(false)

  // -- Mode « import » --
  const [tools, setTools] = useState<ConnectorView[]>([])
  const [toolsLoading, setToolsLoading] = useState(false)
  const [importSource, setImportSource] = useState("")
  const [importName, setImportName] = useState("")
  const [importing, setImporting] = useState(false)
  const [connectingKey, setConnectingKey] = useState<string | null>(null)

  // -- Mode « fichier » : un projet entier, exporté de la webapp ou de l'app desktop --
  const [projectFile, setProjectFile] = useState<File | null>(null)
  const [fileProgress, setFileProgress] = useState<number | null>(null)
  // D'où vient le fichier : rien n'est choisi d'avance, l'import attend la réponse (V142).
  const [fileFrom, setFileFrom] = useState<BundleFrom | null>(null)
  const importProjectFile = useProjectStore((s) => s.importProject)

  // Charge les outils MCP-ready de gestion de projet (logos + état connecté) quand on passe en import.
  useEffect(() => {
    if (!open || mode !== "import" || !slug) return
    setToolsLoading(true)
    getIntegrationCatalog(slug)
      .then((cat) => {
        // Le second accès d'une native (Plane : R160) se branche comme un préréglage : il compte aussi.
        const pm = cat.categories
          .flatMap((g) => g.tools)
          .flatMap((t) => (t.live ? [t, t.live] : [t]))
          .filter((t) => t.mcpSuggestedUrl && t.category === PM_CATEGORY)
        setTools(pm)
      })
      .catch(() => setTools([]))
      .finally(() => setToolsLoading(false))
  }, [open, mode, slug])

  // Retour OAuth fluide : le modal a été rouvert avec une source présélectionnée (outil qu'on vient de
  // connecter) → basculer en mode import et sélectionner cet outil.
  useEffect(() => {
    if (open && preselectImportSource) {
      setMode("import")
      setImportSource(preselectImportSource)
    }
  }, [open, preselectImportSource])

  // Retour de la connexion GitHub lancée d'ici : on reprend la création là où elle en était (le brouillon
  // a été mis de côté avant de quitter la page), dépôt à créer présélectionné.
  useEffect(() => {
    if (!open || !repoSetup) return
    setMode("blank")
    setRepoMode("create")
    const draft = takeProjectDraft()
    if (draft) {
      setName(draft.name)
      setIdentifier(draft.identifier)
      setDescription(draft.description)
      setRepoName(toRepoName(draft.name))
    }
  }, [open, repoSetup])

  // Statut GitHub (connecté ?) à l'ouverture du mode vierge : conditionne la section « dépôt de code ».
  useEffect(() => {
    if (!open || mode !== "blank" || !slug) return
    if (IS_DESKTOP) {
      if (useDesktopToolsStore.getState().status === null) void refreshTools()
      return
    }
    let alive = true
    getGitHubStatus(slug)
      .then((s) => { if (alive) setGithubConnected(s.connected) })
      .catch(() => { if (alive) setGithubConnected(false) })
    return () => { alive = false }
  }, [open, mode, slug, refreshTools])

  // Charge les dépôts accessibles quand on choisit « lier un dépôt existant ».
  useEffect(() => {
    if (repoMode !== "link") return
    if (IS_DESKTOP) {
      if (!desktopGitHub?.signedIn || desktopRepos !== null) return
      setReposLoading(true)
      void fetchDesktopRepos().finally(() => setReposLoading(false))
      return
    }
    if (!githubConnected || !slug || githubRepos.length > 0) return
    setReposLoading(true)
    getGitHubRepos(slug)
      .then(setGithubRepos)
      .catch(() => setGithubRepos([]))
      .finally(() => setReposLoading(false))
  }, [repoMode, githubConnected, slug, githubRepos.length, desktopGitHub, desktopRepos, fetchDesktopRepos])

  // Desktop : seuls les dépôts où la personne peut pousser sont proposés (Claude Code y ouvre ses pull requests).
  const repoChoices = IS_DESKTOP
    ? (desktopRepos ?? []).filter((r) => r.canPush).map((r) => ({ fullName: r.fullName, isPrivate: r.private }))
    : githubRepos

  function handleNameChange(value: string) {
    setName(value)
    const derived = value.toUpperCase().replaceAll(/[^A-Z0-9]/g, "").slice(0, 6)
    const prevDerived = name.toUpperCase().replaceAll(/[^A-Z0-9]/g, "").slice(0, 6)
    if (!identifier || identifier === prevDerived) {
      setIdentifier(derived)
    }
  }

  function resetForm() {
    setMode("blank")
    setName("")
    setIdentifier("")
    setDescription("")
    setIconUrl(null)
    setColor(PROJECT_COLORS[0])
    setIsPublic(false)
    setRepoMode("none")
    setRepoName("")
    setRepoPrivate(true)
    setLinkRepoFullName("")
    setGithubRepos([])
    setTools([])
    setImportSource("")
    setImportName("")
    setConnectingKey(null)
    setProjectFile(null)
    setFileFrom(null)
  }

  /** Point de passage unique : prévient l'appelant (store) et réinitialise le formulaire à la fermeture. */
  function changeOpen(next: boolean) {
    onOpenChange(next)
    if (!next) resetForm()
  }

  async function handleCreate() {
    if (!name.trim() || !identifier.trim() || !slug) return
    setIsLoading(true)
    try {
      const project = await createProject(slug, {
        name: name.trim(),
        identifier: identifier.trim().toUpperCase(),
        description: description.trim() || undefined,
        iconUrl: iconUrl ?? undefined,
        color,
        isPublic,
      })
      if (project) {
        // Dépôt de code optionnel : on lie APRÈS création. Un échec de lien n'annule pas le projet.
        if (repoMode === "create" && repoName.trim()) {
          const linked = IS_DESKTOP
            ? await createDesktopRepo(slug, project.id, repoName.trim())
            : await linkRepo(slug, project.id, { mode: "CREATE", repoName: repoName.trim(), privateRepo: repoPrivate })
          if (!linked) toast.warning("Project created, but the repository couldn't be created. You can link one later.", {
            description: IS_DESKTOP ? useDesktopToolsStore.getState().error ?? undefined : undefined,
          })
        } else if (repoMode === "link" && linkRepoFullName) {
          const linked = await linkRepo(slug, project.id, { mode: "LINK", repoFullName: linkRepoFullName })
          if (!linked) toast.warning("Project created, but the repository couldn't be linked. You can link one later.")
        }
        toast.success(`Project "${project.name}" created`)
        changeOpen(false)
        router.push(`/${slug}/projects/${project.id}`)
      } else {
        toast.error("Unable to create the project")
      }
    } catch {
      toast.error("Something went wrong while creating the project")
    } finally {
      setIsLoading(false)
    }
  }

  /** Desktop : le dépôt se crée avec le GitHub CLI de la personne, puis se lie par son nom. */
  async function createDesktopRepo(projectSlug: string, projectId: number, repo: string) {
    const fullName = await resolveDesktopRepo("create", repo, repoPrivate)
    return fullName ? linkRepo(projectSlug, projectId, { mode: "LINK", repoFullName: fullName }) : null
  }

  /**
   * Connexion GitHub 1-clic depuis la section « dépôt de code » : on met le brouillon de côté, on part
   * chez GitHub, et le callback rouvre ce dialogue (`?newProject=repo`) au lieu de finir dans Settings.
   */
  async function handleConnectGithub() {
    if (!slug) return
    setConnectingGithub(true)
    saveProjectDraft({ name, identifier, description })
    try {
      await connectGitHub(slug, `/${slug}?newProject=repo`) // la page quitte vers le consentement GitHub
    } catch {
      // 403 : réservé aux OWNER/ADMIN du workspace (ou plan sans intégrations). Le brouillon reste à l'écran.
      toast.error("Couldn't start the GitHub connection - it is reserved to workspace owners and admins")
      setConnectingGithub(false)
    }
  }

  /** Connexion 1-clic (OAuth) d'un outil pas encore branché, directement depuis le dialog. */
  async function handleConnect(tool: ConnectorView) {
    if (!slug || !tool.mcpSuggestedUrl) return
    setConnectingKey(tool.key)
    try {
      // Retour fluide : après le consentement, on revient sur ce wizard (mode import, outil sélectionné),
      // pas sur Settings.
      const url = await startMcpOAuth(slug, tool.key, tool.mcpSuggestedUrl, `/${slug}?import=${tool.key}`)
      window.location.assign(url) // redirection vers le consentement du service (la page quitte)
    } catch {
      toast.error("Couldn't start the connection. Please try again.")
      setConnectingKey(null)
    }
  }

  async function handleImport() {
    if (!importSource || !importName.trim() || !slug) return
    setImporting(true)
    try {
      const result = await importMcpProject(slug, importSource, importName.trim())
      toast.success(`Imported ${result.imported}/${result.found} issues into "${result.projectName}"`)
      changeOpen(false)
      router.push(`/${slug}/projects/${result.projectId}`)
    } catch {
      toast.error("Import failed - check the connected tool and try again")
    } finally {
      setImporting(false)
    }
  }

  async function handleFileImport() {
    if (!projectFile || !fileFrom || !slug) return
    setImporting(true)
    setFileProgress(0)
    const project = await importProjectFile(slug, projectFile, fileFrom, setFileProgress)
    setImporting(false)
    setFileProgress(null)
    if (!project) {
      toast.error(useProjectStore.getState().error ?? "Import failed. Please try again.")
      return
    }
    toast.success(`Imported "${project.name}"`)
    changeOpen(false)
    router.push(`/${slug}/projects/${project.id}`)
  }

  const busy = isLoading || importing

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {/* Le corps défile, l'action principale reste en bas à droite, toujours visible. */}
      {/* Ouvert par le store, sans déclencheur : fermé, il rend le focus à ce qui l'avait. */}
      <DialogContent className="flex max-h-[85vh] flex-col" onCloseAutoFocus={focusReturn.onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Create project</DialogTitle>
          <DialogDescription>
            {mode === "blank"
              ? "Projects help you track work across issues and cycles."
              : mode === "file"
                ? "Bring a whole project from a TaskForce project file, exported from the web app or the desktop app."
                : "Import an existing project's issues from a connected tool into a new TaskForce project."}
          </DialogDescription>
        </DialogHeader>

        {/* Sélecteur de mode : vierge / import */}
        <div className="inline-flex w-fit rounded-md border border-border p-0.5 text-sm">
          <button
            type="button"
            onClick={() => setMode("blank")}
            className={cn(
              "rounded px-3 py-1.5 transition-colors",
              mode === "blank" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            Blank
          </button>
          <button
            type="button"
            onClick={() => setMode("file")}
            className={cn(
              "rounded px-3 py-1.5 transition-colors",
              mode === "file" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            From a file
          </button>
          <button
            type="button"
            onClick={() => setMode("import")}
            className={cn(
              "rounded px-3 py-1.5 transition-colors",
              mode === "import" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            Import from a tool
          </button>
        </div>

        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {mode === "blank" ? (
          <div className="flex flex-col gap-5 py-2">
            {/* Icon (it has its own label), then Name: one column (R133). */}
            <ProjectIconPicker value={iconUrl} onChange={setIconUrl} />

            <div className="flex flex-col gap-1.5">
              <label htmlFor="project-name" className="text-sm font-medium text-foreground">Project name</label>
              <Input
                id="project-name"
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="My New Project"
                className="h-control"
                autoFocus
                onKeyDown={(e) => e.key === "Enter" && name.trim() && identifier.trim() && handleCreate()}
              />
            </div>

            {/* Identifier */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="project-identifier" className="text-sm font-medium text-foreground">
                Identifier{" "}
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">Used as issue prefix (e.g. WEB-42)</span>
              </label>
              <Input
                id="project-identifier"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value.toUpperCase().replaceAll(/[^A-Z0-9-]/g, "").slice(0, 10))}
                placeholder="WEB"
                className="h-control font-mono uppercase"
              />
            </div>

            {/* Description */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="project-description" className="text-sm font-medium text-foreground">
                Description <span className="text-muted-foreground font-normal">(optional)</span>
              </label>
              <textarea
                id="project-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is this project about?"
                className="w-full rounded-md border border-border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground resize-none outline-none focus:border-primary/50 focus:ring-1 focus:ring-primary/20 transition-all min-h-18"
              />
            </div>

            {/* Color */}
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium text-foreground">Color</label>
              <ColorPalettePicker value={color} onChange={setColor} />
            </div>

            {/* Visibility */}
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium text-foreground">Visibility</label>
              <ProjectVisibilityPicker value={isPublic} onChange={setIsPublic} />
            </div>

            {/* Dépôt de code (optionnel, façon Linear) : aucun / créer / lier - TF-AGENT-DELIVERY */}
            <div className="flex flex-col gap-1.5">
              <label className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                <Github className="size-4" /> Code repository{" "}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </label>

              {IS_DESKTOP && !desktopGitHub?.signedIn ? (
                <DesktopGitHubConnect purpose="Create or link a repository so that Claude Code can work on this project and open pull requests." />
              ) : !IS_DESKTOP && githubConnected === false ? (
                <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2.5">
                  <p className="text-xs text-muted-foreground">
                    Connect GitHub to create or link a repository for this project. You will come right back here.
                  </p>
                  <Button
                    type="button" size="sm" variant="outline" className="shrink-0 gap-1.5"
                    onClick={handleConnectGithub} disabled={connectingGithub}
                  >
                    {connectingGithub ? <Loader2 className="size-3.5 animate-spin" /> : <Github className="size-3.5" />}
                    Connect GitHub
                  </Button>
                </div>
              ) : (
                <>
                  <div className="inline-flex w-fit rounded-md border border-border p-0.5 text-xs">
                    {(["none", "create", "link"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setRepoMode(m)}
                        className={cn(
                          "rounded px-2.5 py-1 transition-colors",
                          repoMode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {m === "none" ? "None" : m === "create" ? "New repo" : "Link existing"}
                      </button>
                    ))}
                  </div>

                  {repoMode === "create" && (
                    <div className="flex flex-col gap-1.5">
                      <Input
                        value={repoName}
                        onChange={(e) => setRepoName(e.target.value.replaceAll(/\s+/g, "-"))}
                        placeholder="my-repo"
                        className="h-control font-mono"
                      />
                      <label className="flex w-fit items-center gap-1.5 text-xs text-muted-foreground">
                        <input type="checkbox" checked={repoPrivate} onChange={(e) => setRepoPrivate(e.target.checked)} />
                        Private
                      </label>
                    </div>
                  )}

                  {repoMode === "link" && (
                    reposLoading ? (
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Loader2 className="size-3.5 animate-spin" /> Loading repositories…
                      </div>
                    ) : (
                      <select
                        value={linkRepoFullName}
                        onChange={(e) => setLinkRepoFullName(e.target.value)}
                        className="h-control w-full rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-primary/50"
                      >
                        <option value="">Select a repository…</option>
                        {repoChoices.map((r) => (
                          <option key={r.fullName} value={r.fullName}>
                            {r.fullName}{r.isPrivate ? " (private)" : ""}
                          </option>
                        ))}
                      </select>
                    )
                  )}
                </>
              )}
            </div>
          </div>
        ) : mode === "file" ? (
          <div className="flex flex-col gap-3 py-2">
            <label
              htmlFor="project-file"
              className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-6 text-center transition-colors hover:bg-accent has-[:focus-visible]:border-ring has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50"
            >
              <FileArchive className="size-6 text-muted-foreground" />
              <span className="text-sm font-medium text-foreground">
                {projectFile ? projectFile.name : "Choose a TaskForce project file"}
              </span>
              <span className="text-xs text-muted-foreground">
                {projectFile ? `${(projectFile.size / (1024 * 1024)).toFixed(1)} MB` : "A .zip file, from a project's Export menu"}
              </span>
              {/* Dans l'étiquette : son focus au clavier se voit sur elle. */}
              <input
                id="project-file"
                type="file"
                accept=".zip,application/zip"
                className="sr-only"
                onChange={(e) => setProjectFile(e.target.files?.[0] ?? null)}
              />
            </label>
            <BundleOrigin value={fileFrom} onChange={setFileFrom} disabled={importing} />
            {fileProgress !== null && (
              <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary transition-[width]" style={{ width: `${fileProgress}%` }} />
              </div>
            )}
            <p className="text-[11px] text-muted-foreground">
              The project arrives with its issues, sub-issues, comments, history, cycles and attachments.{" "}
              {IS_DESKTOP
                ? "Issues and comments keep the names of the people who wrote them."
                : "People who aren't members of this workspace are replaced by you."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4 py-2">
            {toolsLoading ? (
              <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading tools…
              </div>
            ) : tools.length === 0 ? (
              <div className="rounded-md border border-border bg-muted/30 px-3 py-4 text-sm text-muted-foreground">
                No importable tool available yet.
              </div>
            ) : (
              <>
                {/* Une ligne par outil, une colonne (R133). */}
                <div className="flex flex-col">
                  {tools.map((t) => {
                    const selected = importSource === t.key
                    return (
                      <button
                        key={t.key}
                        type="button"
                        aria-pressed={selected}
                        disabled={connectingKey !== null && connectingKey !== t.key}
                        onClick={() => (t.connected ? setImportSource(selected ? "" : t.key) : handleConnect(t))}
                        className={cn(
                          "flex h-9 items-center gap-2 rounded-md px-2 text-left transition-colors duration-150 motion-reduce:transition-none",
                          selected ? "bg-primary/5 ring-1 ring-primary/40" : "hover:bg-muted",
                          connectingKey !== null && connectingKey !== t.key && "opacity-50",
                        )}
                      >
                        <BrandLogo slug={t.key} name={t.name} className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{t.name}</span>
                        {t.connected ? (
                          <span className="shrink-0 text-xs text-ink-green">Connected</span>
                        ) : (
                          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-primary">
                            {connectingKey === t.key ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Plug className="size-3" />
                            )}
                            Connect
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>

                {importSource && (
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="import-name" className="text-sm font-medium text-foreground">New project name</label>
                    <Input
                      id="import-name"
                      value={importName}
                      onChange={(e) => setImportName(e.target.value)}
                      placeholder="Imported project"
                      className="h-control"
                      autoFocus
                      onKeyDown={(e) => e.key === "Enter" && importSource && importName.trim() && handleImport()}
                    />
                  </div>
                )}

                <p className="text-[11px] text-muted-foreground">
                  Pick a connected tool to import its issues, or connect one in 1 click - no need to open Settings.
                </p>
              </>
            )}
          </div>
        )}
        </div>

        <DialogFooter className="shrink-0 gap-2">
          <Button variant="outline" size="sm" onClick={() => changeOpen(false)} disabled={busy}>
            Cancel
          </Button>
          {mode === "blank" ? (
            <Button size="sm" onClick={handleCreate} disabled={!name.trim() || !identifier.trim() || busy} className="gap-2">
              {isLoading ? <Loader2 className="size-4 animate-spin" /> : <FolderKanban className="size-4" />}
              Create project
            </Button>
          ) : mode === "file" ? (
            <Button size="sm" onClick={handleFileImport} disabled={!projectFile || !fileFrom || busy} className="gap-2">
              {importing ? <Loader2 className="size-4 animate-spin" /> : <DownloadCloud className="size-4" />}
              Import project
            </Button>
          ) : (
            <Button size="sm" onClick={handleImport} disabled={!importSource || !importName.trim() || busy || toolsLoading} className="gap-2">
              {importing ? <Loader2 className="size-4 animate-spin" /> : <DownloadCloud className="size-4" />}
              Import
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
