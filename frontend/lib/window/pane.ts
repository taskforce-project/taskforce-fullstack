/**
 * Le volet de la fenêtre (R119, R120, séance n°18) : la page de la route, ouverte à côté de la conversation. L'accueil
 * de l'espace (`/{slug}`) n'a pas de volet : seule la conversation s'y montre, centrée. Le volet se lit dans la route ;
 * l'issue s'y ouvre par-dessus l'écran qui la liste (`?issue=`, `lib/window/address.ts`), la vue du travail d'une
 * mission a la sienne (`/{slug}/missions/{runId}`).
 */
export interface PaneRoute {
  /** Le premier segment après l'espace : dashboard, inbox, my-work, projects, analytics… */
  readonly section: string
  /** Le projet de la route (`/projects/12/…`), sinon null. */
  readonly projectId: number | null
}

const ID = /^\d+$/

/** La section de la page de vérification d'une mission (R212), et du lien de son témoin (`/verify/<id>`). */
export const VERIFICATION = "verification"

export function paneOf(pathname: string | null | undefined): PaneRoute | null {
  const segments = (pathname ?? "").split("/").filter(Boolean)
  // Le lien du témoin, hors de tout espace : il ouvre la page de vérification, et en porte le nom (second tour de #551, M-b).
  if (segments[0] === "verify" && segments.length === 2) return { section: VERIFICATION, projectId: null }
  if (segments.length < 2) return null
  // La page de vérification d'une mission a son propre nom de volet, pas celui de la vue du travail (R161 M7).
  if (segments[1] === "missions" && segments[3] === VERIFICATION && segments.length === 4) return { section: VERIFICATION, projectId: null }
  const section = segments[1]
  const projectId = section === "projects" && ID.test(segments[2] ?? "") ? Number(segments[2]) : null
  return { section, projectId }
}

/** L'accueil de l'espace : fermer le volet y mène. */
export const homePath = (slug: string): string => `/${slug}`

/**
 * Où mène `/` une fois l'espace connu : son accueil, ou ses Réglages quand l'ancienne adresse `/settings?section=...` y
 * a renvoyé (`legacyRoutes` de next.config garde la section). La page des Réglages ignore une section qu'elle n'a pas.
 */
export function arrivalPath(slug: string, search: string): string {
  const section = new URLSearchParams(search).get("section")
  return section ? `${homePath(slug)}/settings?section=${encodeURIComponent(section)}` : homePath(slug)
}

/** Le tableau d'un projet. */
export const boardPath = (slug: string, projectId: number): string => `/${slug}/projects/${projectId}`

/**
 * Le workflow d'un projet (séance n°25, W1) : la vue du projet au rang du tableau, pilotée sur ses nœuds. Le nœud choisi
 * est dans l'adresse (`?node=issue-{id}`).
 */
export const workflowPath = (slug: string, projectId: number, node?: string | null): string =>
  `${boardPath(slug, projectId)}/workflow${node ? `?node=${encodeURIComponent(node)}` : ""}`

/** Une issue, dans le volet, par-dessus le tableau de son projet : sa carte de résultat comprise quand une mission a fini. */
export const issuePath = (slug: string, projectId: number, issueId: number): string =>
  `${boardPath(slug, projectId)}?issue=${issueId}`

/** « Waiting for you » (R121, R128) : ce qui attend la personne, qu'on ouvre depuis la barre de gauche et l'arrivée. */
export const waitingPath = (slug: string): string => `/${slug}/inbox`

/** La section du volet « Progress » (R125) : ce que l'agent sait, et comment il progresse. */
export const PROGRESS = "progress"

/**
 * Le volet « Progress » (R125, séance n°18) : ce que chaque modèle sait faire, mesuré ici, la banque d'évaluations dans
 * le temps, ce qui a amélioré Cortex et ce qu'il lit dans l'espace. On l'ouvre depuis le nom du modèle sous le
 * compositeur, depuis Settings > AI, depuis « More » et depuis la recherche.
 */
export const progressPath = (slug: string): string => `/${slug}/${PROGRESS}`

/** Le titre du volet : le nom du projet de la route, sinon le nom de l'écran. */
export function paneTitle(
  pane: PaneRoute,
  projects: readonly { readonly id: number; readonly name: string }[],
  screens: Readonly<Record<string, string>>,
): string {
  if (pane.projectId !== null) return projects.find((p) => p.id === pane.projectId)?.name ?? screens.project ?? ""
  return screens[pane.section] ?? pane.section.charAt(0).toUpperCase() + pane.section.slice(1).replaceAll("-", " ")
}
