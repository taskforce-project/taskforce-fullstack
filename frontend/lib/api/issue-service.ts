/**
 * Service pour les opérations sur les issues.
 * Toutes les routes sont scopées par workspace slug + project id.
 */

import { apiClient, AI_TIMEOUT_MS } from "./client";
import { ISSUE_ROUTES, ROADMAP_ROUTES } from "../config/api-routes";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type IssuePriority = "NONE" | "URGENT" | "HIGH" | "MEDIUM" | "LOW";
export type IssueStatusCategory = "BACKLOG" | "UNSTARTED" | "STARTED" | "COMPLETED" | "CANCELLED";
export type IssueRelationType = "BLOCKS" | "BLOCKED_BY" | "DUPLICATE" | "RELATES_TO";
export type IssueActivityType =
  | "CREATED" | "STATUS_CHANGED" | "PRIORITY_CHANGED" | "ASSIGNEE_CHANGED"
  | "TYPE_CHANGED" | "TITLE_CHANGED" | "DESCRIPTION_CHANGED" | "LABEL_ADDED"
  | "LABEL_REMOVED" | "DUE_DATE_CHANGED" | "START_DATE_CHANGED" | "PARENT_CHANGED"
  | "COMMENT_ADDED" | "COMMENT_DELETED" | "COMPLETED" | "REOPENED"
  // Ce qu'une mission fait sur l'issue, puis le geste de la personne sur son résultat (V112).
  | "CHECKLIST_CHECKED" | "CHECKLIST_UNCHECKED" | "PULL_REQUEST_OPENED"
  | "MISSION_APPLIED" | "MISSION_DISCARDED" | "MISSION_RETRIED"
  // L'issue terminée par la personne, la mission n'ayant rien changé (V114, rejeu de la 1.8.0).
  | "MISSION_MARKED_DONE"
  // La personne a commenté des lignes du diff : la mission repart sur la même branche (V122, R139).
  | "MISSION_CHANGES_ASKED"
  // Un lien posé ou retiré entre deux issues, gardé sur chacune : « BLOCKED_BY WEB-11 » (V131).
  | "RELATION_ADDED" | "RELATION_REMOVED";

export interface UserSummary {
  id: number;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface IssueStatus {
  id: number;
  name: string;
  color: string;
  category: IssueStatusCategory;
  position: number;
  isDefault: boolean;
}

export interface IssueType {
  id: number;
  name: string;
  color: string;
  icon: string;
  isDefault: boolean;
}

export interface IssueLabel {
  id: number;
  name: string;
  color: string;
}

export interface IssueSummary {
  id: number;
  sequenceNumber: number;
  identifier: string;
  title: string;
  status: IssueStatus;
}

export interface Issue {
  id: number;
  sequenceNumber: number;
  identifier: string;
  projectId: number;
  projectName: string;
  title: string;
  description: string | null;
  priority: IssuePriority;
  status: IssueStatus;
  type: IssueType | null;
  assignee: UserSummary | null;
  reporter: UserSummary;
  /** Acceptation de l'assignation courante : "PENDING" (à valider) | "ACCEPTED" | null. */
  assignmentStatus: "PENDING" | "ACCEPTED" | null;
  parent: IssueSummary | null;
  childCount: number;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  /** Sa place dans sa colonne du tableau ; le workflow garde cet ordre entre deux nœuds du même état. */
  position?: number | null;
  storyPoints: number | null;
  labels: IssueLabel[];
  commentCount: number;
  /** Archivée → masquée des vues par défaut (board/list) */
  archived: boolean;
  /** Épinglée en tête de board/liste */
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IssueComment {
  id: number;
  author: UserSummary;
  content: string;
  /** L'agent qui l'a écrit pour son auteur (« qwen3:8b », « Claude Code », « Cortex ») ; absent quand l'auteur l'a écrit. */
  via?: string | null;
  /** Le modèle qui faisait parler cet agent (« qwen3:8b » pour Cortex, R123) ; absent sinon. */
  model?: string | null;
  isEdited: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IssueActivity {
  id: number;
  actor: UserSummary | null;
  action: IssueActivityType;
  oldValue: string | null;
  newValue: string | null;
  /**
   * L'agent par qui l'action est passée : « Cortex » qui a préparé l'issue, ou l'agent d'une mission qui a agi au nom
   * de `actor` (« Claude Code ») ; null quand la personne a agi seule.
   */
  via?: string | null;
  /** Le modèle qui faisait parler cet agent (« qwen3:8b » pour Cortex, R123) ; absent sinon. */
  model?: string | null;
  createdAt: string;
}

/**
 * Une issue trouvée par la recherche de la fenêtre (R123, R124) : de quoi la reconnaître, l'ouvrir dans le volet ou la
 * joindre à une demande à Cortex.
 */
export interface IssueHit {
  id: number;
  projectId: number;
  /** La clé de l'issue (« OPS-35 »). */
  key: string;
  title: string;
  /** Le nom de sa colonne ; null sans colonne. */
  status: string | null;
  statusCategory: string | null;
}

export interface SmartAssignCandidate {
  /** "user" = assigner une personne ; "agent" = déléguer a un agent (A3). */
  kind: "user" | "agent";
  /** Provider d'agent quand kind="agent" (ex. "claude-code") ; null pour un humain. */
  agentKey: string | null;
  /** Slug de logo de l'agent quand kind="agent" (résolu par BrandLogo) ; null pour un humain. */
  agentLogoKey: string | null;
  /** null pour un agent (pas d'utilisateur). */
  userId: number | null;
  /** null pour un agent. */
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  score: number;
  semanticScore: number;
  historicalScore: number;
  workloadScore: number;
  availability: number;
  openIssues: number;
  labelMatchCount: number;
  factors: string[];
  /** Explication en langage naturel (Groq) ou synthèse (repli). */
  reason: string | null;
  /** Compétences du membre recoupant les labels de l'issue. */
  matchedSkills: string[];
}

export interface SmartAssignResult {
  recommended: SmartAssignCandidate | null;
  alternatives: SmartAssignCandidate[];
  strategy: string;
  fallbackUsed: boolean;
}

export interface CreateIssuePayload {
  title: string;
  description?: string;
  statusId?: number;
  typeId?: number;
  priority?: IssuePriority;
  assigneeId?: number;
  parentId?: number;
  startDate?: string;
  dueDate?: string;
  labelIds?: number[];
}

/**
 * Patch partiel : un champ absent ne change rien, et le serveur lit un champ à null de la même façon.
 * Retirer l'assigné ou l'échéance passe donc par `unassign` et `clearDueDate`.
 */
export interface UpdateIssuePayload {
  title?: string;
  description?: string;
  statusId?: number;
  typeId?: number;
  priority?: IssuePriority;
  assigneeId?: number;
  /** true = retirer l'assigné. */
  unassign?: boolean;
  parentId?: number;
  startDate?: string;
  dueDate?: string;
  /** true = retirer l'échéance. */
  clearDueDate?: boolean;
  position?: number;
  /** Story points : undefined = pas de changement ; 0 = retirer l'estimation ; >0 = valeur */
  storyPoints?: number;
  /** null = pas de changement ; [] = retirer tous les labels */
  labelIds?: number[];
}

export interface StatusPosition {
  id: number;
  position: number;
}

export interface ReorderStatusesPayload {
  statuses: StatusPosition[];
}

export interface IssueRelation {
  id: number;
  relationType: IssueRelationType;
  issue: IssueSummary;
  relatedIssue: IssueSummary;
  /**
   * L'issue lue est la cible du lien tel qu'il a été posé : `relationType` se lit alors depuis l'autre issue (« A BLOCKS B »
   * lu depuis B), et la fiche le dit dans l'autre sens (« Blocked by A »). Absent d'un serveur plus ancien.
   */
  fromTarget?: boolean;
  createdBy: UserSummary;
  createdAt: string;
}

export interface CreateIssueRelationPayload {
  targetIssueId: number;
  relationType: IssueRelationType;
}

/**
 * Une relation telle qu'elle a été posée, de la source vers la cible : `source` BLOCKS `target` se lit « la source bloque
 * la cible ». Lue avec les autres liens du projet (R166), ou reçue du topic du projet quand elle est posée ou retirée.
 */
export interface ProjectIssueRelation {
  id: number;
  relationType: IssueRelationType;
  source: IssueSummary;
  target: IssueSummary;
  createdBy: UserSummary;
  createdAt: string;
}

/** Une sous-issue et l'issue dont elle dépend : le lien que la liste des issues ne porte pas (premier niveau seul). */
export interface ProjectSubIssue {
  parent: IssueSummary;
  issue: IssueSummary;
}

/** Les liens entre les issues d'un projet, sans les issues archivées (comme le board). */
export interface ProjectIssueRelations {
  relations: ProjectIssueRelation[];
  subIssues: ProjectSubIssue[];
}

export interface CreateIssueStatusPayload {
  name: string;
  color?: string;
  category: IssueStatusCategory;
  position?: number;
}

export interface UpdateIssueStatusPayload {
  name?: string;
  color?: string;
  position?: number;
  isDefault?: boolean;
}

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

export async function listIssues(slug: string, projectId: number): Promise<Issue[]> {
  const res = await apiClient.get<{ data: Issue[] }>(ISSUE_ROUTES.LIST(slug, projectId));
  return res.data.data;
}

/** Une page des issues d'un projet, sous-issues comprises, sans les archivées : épinglées d'abord, puis les plus récentes. */
export interface IssuesPage {
  content: Issue[];
  pageNumber: number;
  pageSize: number;
  totalElements: number;
  totalPages: number;
  first: boolean;
  last: boolean;
  empty: boolean;
}

/** La taille d'une page d'issues, au plus, comme le serveur la borne. */
export const ISSUES_PAGE_MAX = 100;

/**
 * Une page des issues d'un projet (le workflow les lit toutes, page par page, jamais en un seul appel : séance n°25).
 * Lu en arrière-plan : jamais de toast, l'appelant dit l'échec.
 */
export async function listIssuesPage(slug: string, projectId: number, page: number, size = ISSUES_PAGE_MAX): Promise<IssuesPage> {
  const res = await apiClient.get<{ data: IssuesPage }>(ISSUE_ROUTES.PAGED(slug, projectId), {
    params: { page, size }, silentError: true,
  });
  return res.data.data;
}

/** Vue My Work : issues assignées à l'utilisateur courant, tous projets du workspace */
export async function listMyIssues(slug: string): Promise<Issue[]> {
  const res = await apiClient.get<{ data: Issue[] }>(ISSUE_ROUTES.MY_ISSUES(slug));
  return res.data.data;
}

/**
 * Retourne les issues planifiées (startDate ou dueDate renseigné) du workspace - roadmap.
 */
/**
 * Cherche les issues de l'espace par leur clé (« OPS-35 », « ops 35 ») ou leur titre, dans les projets que la personne
 * voit, la clé exacte d'abord ; sans texte, les dernières changées.
 */
export async function searchIssues(slug: string, query: string, limit = 8): Promise<IssueHit[]> {
  const res = await apiClient.get<{ data: IssueHit[] }>(ISSUE_ROUTES.SEARCH(slug), { params: { q: query, limit } });
  return res.data.data ?? [];
}

/** Une issue trouvée par ce qu'on a écrit dessous (Ctrl+K, R141) : le passage du commentaire qui répond. */
export interface IssueCommentHit {
  issueId: number;
  projectId: number;
  key: string;
  title: string;
  excerpt: string;
}

/** Les issues dont un commentaire répond, une ligne par issue. Appel de fond (à la frappe) : jamais de toast. */
export async function searchIssueComments(slug: string, query: string, limit = 5): Promise<IssueCommentHit[]> {
  const res = await apiClient.get<{ data: IssueCommentHit[] }>(ISSUE_ROUTES.SEARCH_COMMENTS(slug), {
    params: { q: query, limit },
    silentError: true,
  });
  return res.data.data ?? [];
}

export async function getScheduledIssues(slug: string): Promise<Issue[]> {
  const res = await apiClient.get<{ data: Issue[] }>(ROADMAP_ROUTES.SCHEDULED(slug));
  return res.data.data;
}

export async function getIssue(slug: string, projectId: number, issueId: number): Promise<Issue> {
  const res = await apiClient.get<{ data: Issue }>(ISSUE_ROUTES.BY_ID(slug, projectId, issueId));
  return res.data.data;
}

export async function createIssue(
  slug: string,
  projectId: number,
  payload: CreateIssuePayload
): Promise<Issue> {
  const res = await apiClient.post<{ data: Issue }>(ISSUE_ROUTES.CREATE(slug, projectId), payload);
  return res.data.data;
}

export async function updateIssue(
  slug: string,
  projectId: number,
  issueId: number,
  payload: UpdateIssuePayload
): Promise<Issue> {
  const res = await apiClient.patch<{ data: Issue }>(ISSUE_ROUTES.UPDATE(slug, projectId, issueId), payload);
  return res.data.data;
}

export async function deleteIssue(
  slug: string,
  projectId: number,
  issueId: number
): Promise<void> {
  await apiClient.delete(ISSUE_ROUTES.DELETE(slug, projectId, issueId));
}

/** Archive (true) ou désarchive (false) une issue. */
export async function setIssueArchived(
  slug: string,
  projectId: number,
  issueId: number,
  archived: boolean
): Promise<Issue> {
  const route = archived
    ? ISSUE_ROUTES.ARCHIVE(slug, projectId, issueId)
    : ISSUE_ROUTES.UNARCHIVE(slug, projectId, issueId);
  const res = await apiClient.patch<{ data: Issue }>(route, {});
  return res.data.data;
}

/** Épingle (true) ou dépingle (false) une issue. */
export async function setIssuePinned(
  slug: string,
  projectId: number,
  issueId: number,
  pinned: boolean
): Promise<Issue> {
  const res = await apiClient.patch<{ data: Issue }>(ISSUE_ROUTES.PIN(slug, projectId, issueId), { pinned });
  return res.data.data;
}

// ---------------------------------------------------------------------------
// Statuts
// ---------------------------------------------------------------------------

export async function listStatuses(slug: string, projectId: number): Promise<IssueStatus[]> {
  const res = await apiClient.get<{ data: IssueStatus[] }>(ISSUE_ROUTES.STATUSES(slug, projectId));
  return res.data.data;
}

export async function createStatus(
  slug: string,
  projectId: number,
  payload: CreateIssueStatusPayload
): Promise<IssueStatus> {
  const res = await apiClient.post<{ data: IssueStatus }>(ISSUE_ROUTES.STATUSES(slug, projectId), payload);
  return res.data.data;
}

export async function updateStatus(
  slug: string,
  projectId: number,
  statusId: number,
  payload: UpdateIssueStatusPayload
): Promise<IssueStatus> {
  const res = await apiClient.patch<{ data: IssueStatus }>(ISSUE_ROUTES.STATUS(slug, projectId, statusId), payload);
  return res.data.data;
}

export async function deleteStatus(
  slug: string,
  projectId: number,
  statusId: number
): Promise<void> {
  await apiClient.delete(ISSUE_ROUTES.STATUS(slug, projectId, statusId));
}

// ---------------------------------------------------------------------------
// Types d'issues
// ---------------------------------------------------------------------------

export async function listTypes(slug: string, projectId: number): Promise<IssueType[]> {
  const res = await apiClient.get<{ data: IssueType[] }>(ISSUE_ROUTES.TYPES(slug, projectId));
  return res.data.data;
}

// ---------------------------------------------------------------------------
// Commentaires
// ---------------------------------------------------------------------------

export async function listComments(
  slug: string,
  projectId: number,
  issueId: number
): Promise<IssueComment[]> {
  const res = await apiClient.get<{ data: IssueComment[] }>(ISSUE_ROUTES.COMMENTS(slug, projectId, issueId));
  return res.data.data;
}

export async function addComment(
  slug: string,
  projectId: number,
  issueId: number,
  content: string
): Promise<IssueComment> {
  const res = await apiClient.post<{ data: IssueComment }>(
    ISSUE_ROUTES.COMMENTS(slug, projectId, issueId),
    { content }
  );
  return res.data.data;
}

export async function updateComment(
  slug: string,
  projectId: number,
  issueId: number,
  commentId: number,
  content: string
): Promise<IssueComment> {
  const res = await apiClient.patch<{ data: IssueComment }>(
    ISSUE_ROUTES.COMMENT(slug, projectId, issueId, commentId),
    { content }
  );
  return res.data.data;
}

export async function deleteComment(
  slug: string,
  projectId: number,
  issueId: number,
  commentId: number
): Promise<void> {
  await apiClient.delete(ISSUE_ROUTES.COMMENT(slug, projectId, issueId, commentId));
}

// ---------------------------------------------------------------------------
// Activité
// ---------------------------------------------------------------------------

export async function listActivity(
  slug: string,
  projectId: number,
  issueId: number
): Promise<IssueActivity[]> {
  const res = await apiClient.get<{ data: IssueActivity[] }>(ISSUE_ROUTES.ACTIVITY(slug, projectId, issueId));
  return res.data.data;
}

// ---------------------------------------------------------------------------
// Smart Assign
// ---------------------------------------------------------------------------

export async function smartAssignIssue(
  slug: string,
  projectId: number,
  issueId: number
): Promise<SmartAssignResult> {
  // Timeout génératif (AI_TIMEOUT_MS) et NON les 30s par défaut : le scoring passe par le LLM local
  // (mesuré ~29s, au ras des 30s → timeout front intermittent = « Impossible de générer », surtout à
  // froid / grosse équipe / pendant la démo). Aligné sur les autres appels génératifs (spec IA).
  const res = await apiClient.post<{ data: SmartAssignResult }>(
    ISSUE_ROUTES.SMART_ASSIGN(slug, projectId, issueId),
    undefined,
    { timeout: AI_TIMEOUT_MS }
  );
  return res.data.data;
}

// --- Checklist (PROD-2.3) ---
export interface ChecklistItem {
  id: number;
  content: string;
  done: boolean;
  position: number;
  /** The mission whose agent checked the item, while it stays checked: what the agent says it did. Null when a person did. */
  checkedByRunId: number | null;
  /**
   * An agent checked the item, while it stays checked: a mission's, or an agent outside a mission through TaskForce's MCP
   * server (the plugin, a personal token). What it says it did, that no person verified.
   */
  checkedByAgent: boolean;
  /** A person unchecked the item: only a person checks it again. */
  uncheckedByPerson: boolean;
}

export async function listChecklist(slug: string, projectId: number, issueId: number): Promise<ChecklistItem[]> {
  const res = await apiClient.get<{ data: ChecklistItem[] }>(ISSUE_ROUTES.CHECKLIST(slug, projectId, issueId));
  return res.data.data;
}

export async function addChecklistItem(slug: string, projectId: number, issueId: number, content: string): Promise<ChecklistItem> {
  const res = await apiClient.post<{ data: ChecklistItem }>(ISSUE_ROUTES.CHECKLIST(slug, projectId, issueId), { content });
  return res.data.data;
}

export async function updateChecklistItem(
  slug: string, projectId: number, issueId: number, itemId: number,
  payload: { content?: string; done?: boolean; position?: number }
): Promise<ChecklistItem> {
  const res = await apiClient.patch<{ data: ChecklistItem }>(ISSUE_ROUTES.CHECKLIST_ITEM(slug, projectId, issueId, itemId), payload);
  return res.data.data;
}

export async function deleteChecklistItem(slug: string, projectId: number, issueId: number, itemId: number): Promise<void> {
  await apiClient.delete(ISSUE_ROUTES.CHECKLIST_ITEM(slug, projectId, issueId, itemId));
}

// --- Time tracking / worklogs (BE-ISS-012) ---
export interface Worklog {
  id: number;
  user: UserSummary;
  minutes: number;
  description: string | null;
  loggedAt: string;   // ISO date
  createdAt: string;
}

export interface LogWorkPayload {
  minutes: number;
  description?: string | null;
  loggedAt?: string | null;   // ISO yyyy-MM-dd ; défaut = aujourd'hui côté back
}

export async function listWorklogs(slug: string, projectId: number, issueId: number): Promise<Worklog[]> {
  const res = await apiClient.get<{ data: Worklog[] }>(ISSUE_ROUTES.WORKLOGS(slug, projectId, issueId));
  return res.data.data;
}

export async function addWorklog(slug: string, projectId: number, issueId: number, payload: LogWorkPayload): Promise<Worklog> {
  const res = await apiClient.post<{ data: Worklog }>(ISSUE_ROUTES.WORKLOGS(slug, projectId, issueId), payload);
  return res.data.data;
}

export async function deleteWorklog(slug: string, projectId: number, issueId: number, worklogId: number): Promise<void> {
  await apiClient.delete(ISSUE_ROUTES.WORKLOG(slug, projectId, issueId, worklogId));
}

/** Sous-tâches (issues enfants) d'une issue. */
export async function listChildIssues(
  slug: string,
  projectId: number,
  issueId: number
): Promise<Issue[]> {
  const res = await apiClient.get<{ data: Issue[] }>(ISSUE_ROUTES.CHILDREN(slug, projectId, issueId));
  return res.data.data;
}

/** Brouillon d'issue pour une suggestion Smart Assign à la création (dry-run). */
export interface SmartAssignDraft {
  title: string;
  description?: string;
  labels?: string[];
  priority?: IssuePriority;
}

export async function smartAssignPreview(
  slug: string,
  projectId: number,
  draft: SmartAssignDraft
): Promise<SmartAssignResult> {
  const res = await apiClient.post<{ data: SmartAssignResult }>(
    ISSUE_ROUTES.SMART_ASSIGN_PREVIEW(slug, projectId),
    draft,
    { timeout: AI_TIMEOUT_MS } // scoring LLM (cf. smartAssignIssue) - pas les 30s par défaut
  );
  return res.data.data;
}

/** Recommandation Smart Assign en lot (multi-assign). */
export interface BulkSmartAssignItem {
  issueId: number;
  recommended: SmartAssignCandidate | null;
}

export async function smartAssignBulk(
  slug: string,
  projectId: number,
  issueIds: number[]
): Promise<BulkSmartAssignItem[]> {
  const res = await apiClient.post<{ data: BulkSmartAssignItem[] }>(
    ISSUE_ROUTES.SMART_ASSIGN_BULK(slug, projectId),
    { issueIds },
    { timeout: AI_TIMEOUT_MS } // bulk = N × scoring LLM → dépasse largement 30s
  );
  return res.data.data;
}

// ---------------------------------------------------------------------------
// Reorder statuts
// ---------------------------------------------------------------------------

export async function reorderStatuses(
  slug: string,
  projectId: number,
  payload: ReorderStatusesPayload
): Promise<IssueStatus[]> {
  const res = await apiClient.post<{ data: IssueStatus[] }>(
    ISSUE_ROUTES.STATUSES_REORDER(slug, projectId),
    payload
  );
  return res.data.data;
}

// ---------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------

/** Les liens entre les issues du projet, en une lecture (R166). Lu en arrière-plan : jamais de toast. */
export async function listProjectRelations(slug: string, projectId: number): Promise<ProjectIssueRelations> {
  const res = await apiClient.get<{ data: ProjectIssueRelations }>(
    ISSUE_ROUTES.PROJECT_RELATIONS(slug, projectId),
    { silentError: true }
  );
  return res.data.data;
}

export async function listRelations(
  slug: string,
  projectId: number,
  issueId: number
): Promise<IssueRelation[]> {
  const res = await apiClient.get<{ data: IssueRelation[] }>(
    ISSUE_ROUTES.RELATIONS(slug, projectId, issueId)
  );
  return res.data.data;
}

export async function addRelation(
  slug: string,
  projectId: number,
  issueId: number,
  payload: CreateIssueRelationPayload
): Promise<IssueRelation> {
  const res = await apiClient.post<{ data: IssueRelation }>(
    ISSUE_ROUTES.RELATIONS(slug, projectId, issueId),
    payload
  );
  return res.data.data;
}

export async function deleteRelation(
  slug: string,
  projectId: number,
  issueId: number,
  relationId: number
): Promise<void> {
  await apiClient.delete(ISSUE_ROUTES.RELATION(slug, projectId, issueId, relationId));
}

// ---------------------------------------------------------------------------
// IA - spec + prompt d'exécution (human-in-the-loop)
// ---------------------------------------------------------------------------

/** Une note Brain OS proche de l'issue (« déjà vu ? »). */
export interface SimilarNode {
  nodeId: number;
  title: string;
  domain: string | null;
  score: number | null;
}

/** Brouillon généré par l'IA - non persisté tant que l'humain n'a pas approuvé. */
export interface IssueSpecDraft {
  spec: string;
  executionPrompt: string;
  breakdown: string[];
  similar: SimilarNode[];
  /** "generated" (LLM local) ou "fallback" (LLM indisponible → gabarit structurel). */
  mode: "generated" | "fallback";
  /** Enrichissement suggéré, appliqué à l'issue si l'humain approuve. */
  labels: string[];
  storyPoints: number | null;
  priority: IssuePriority | null;
  type: string | null;
}

/** Contenu approuvé (éventuellement édité par l'humain) à persister. */
export interface ApproveSpecPayload {
  spec: string;
  executionPrompt?: string;
  breakdown?: string[];
  /** Injecter le découpage comme checklist de l'issue (suivi d'avancement). */
  addChecklist?: boolean;
  /** Écrire la spec (description) + labels + effort + priorité + type sur l'issue (persistant). */
  applyToIssue?: boolean;
  labels?: string[];
  storyPoints?: number | null;
  priority?: IssuePriority | null;
  type?: string | null;
  /** Choisir l'assigné via le smart-assign (Qwen). */
  autoAssign?: boolean;
}

/** Node Brain OS créé à l'approbation (spec persistée, liée à l'issue). */
export interface SpecNode {
  id: number;
  type: string;
  domain: string;
  title: string;
}

/** Génère un brouillon spec + prompt d'exécution + découpage + « déjà vu ? » (rien persisté).
 *  `deep=true` → analyse approfondie (14B + thinking, plus lent) ; défaut = rapide (8B). */
export async function generateIssueSpec(
  slug: string,
  projectId: number,
  issueId: number,
  deep = false
): Promise<IssueSpecDraft> {
  const url = ISSUE_ROUTES.AI_SPEC(slug, projectId, issueId) + (deep ? "?deep=true" : "");
  const res = await apiClient.post<{ data: IssueSpecDraft }>(url, undefined, { timeout: AI_TIMEOUT_MS });
  return res.data.data;
}

/** Approuve le brouillon → persiste un node SPEC lié à l'issue dans le Brain OS. */
export async function approveIssueSpec(
  slug: string,
  projectId: number,
  issueId: number,
  payload: ApproveSpecPayload
): Promise<SpecNode> {
  const res = await apiClient.post<{ data: SpecNode }>(
    ISSUE_ROUTES.AI_SPEC_APPROVE(slug, projectId, issueId),
    payload
  );
  return res.data.data;
}
