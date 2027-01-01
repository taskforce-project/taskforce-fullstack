import { create } from "zustand";
import {
  getDeliveryProviders,
  getIssueRun,
  listOpenApprovals,
  listWorkspaceRuns,
  delegateIssue,
  getRunnerStatus,
  getRunActivity,
  applyRun as applyRunApi,
  decideApproval as decideApprovalApi,
  discardRun as discardRunApi,
  markRunDone as markRunDoneApi,
  retryRun as retryRunApi,
  stopRun as stopRunApi,
  downloadEvidence as downloadEvidenceApi,
  getEvidence,
  getEvidenceKeys,
  getEvidenceLink,
  provisionRunner as provisionRunnerApi,
  getMissionChanges,
  getMissionFileDiff,
  revertMissionFile,
  askForChanges as askForChangesApi,
  sendCorrection as sendCorrectionApi,
  listProjectRuns,
  getProjectRun,
  type ChangeComment,
  type DeliveryChoice,
  type DeliveryProvider,
  type DeliveryRun,
  type DeliveryRunActivity,
  type MissionChanges,
  type MissionEvidence,
  type EvidenceLink,
  type MissionFileDiff,
  type OpenApproval,
  type ProjectRun,
  type ProjectRunsPage,
  type ProjectRunStep,
  type RunnerProvision,
  type RunnerStatus,
} from "../api/delivery-service";
import { getErrorMessage, getErrorStatus } from "../api/client";
import { parseServerDate } from "../utils/server-date";

// ---------------------------------------------------------------------------
// Store de délégation à un agent (TF-AGENT-DELIVERY). Un domaine = un store.
// Erreurs avalées (renvoie null/[]), l'appelant branche sur le retour.
// ---------------------------------------------------------------------------

interface DeliveryState {
  /** Agents de la délégation pour le workspace (chargés à la demande). */
  providers: DeliveryProvider[];
  /** Agents par projet : prêts ou non selon le projet (dépôt lié pour Copilot). */
  projectProviders: Record<number, DeliveryProvider[]>;
  providersLoading: boolean;
  /** Dernier run par issueId (`null` = chargé mais aucune délégation). */
  runs: Record<number, DeliveryRun | null>;
  /** Runs de délégation du workspace (vue « workflow »), les plus récents d'abord. */
  workspaceRuns: DeliveryRun[];
  /**
   * Les missions de chaque projet lu (R166), avec leur étape en cours, leurs liens et leurs demandes ouvertes : les pages
   * lues, les plus récentes d'abord. Le topic des missions du projet les tient à jour (`useProjectLive`).
   */
  projectRuns: Record<number, ProjectRunsState>;
  /**
   * Ce qui attend la personne (R128, séance n°19) : ses demandes encore ouvertes, une ligne par mission. La liste de
   * l'arrivée, le nombre de la barre de gauche et le volet « Waiting for you » lisent ceci, jamais les notifications.
   */
  openApprovals: OpenApproval[];
  /**
   * Pourquoi la dernière décision n'a pas été enregistrée, dans les mots du serveur (« This request has expired… ») ; vide
   * quand il n'en donne pas (le réseau), nul après une décision enregistrée. La carte le dit au lieu de se taire (m4 de #609).
   */
  decisionError: string | null;
  /** Runner local de l'utilisateur (ADR-013). `null` = pas encore chargé. Jamais de secret ici. */
  runner: RunnerStatus | null;
  /** Activité par runId : chronologie cumulée (dans l'ordre) et demandes de validation du run (lot 5). */
  activity: Record<number, DeliveryRunActivity>;
  /** Par runId : pourquoi le dernier geste sur la carte de résultat n'a pas abouti (GitHub refuse, conflits...). */
  resultErrors: Record<number, string>;
  /**
   * Le dossier de preuve par runId, tel que la vue du travail l'a lu ; `null` : pas (encore) de dossier, ou un dossier
   * que la personne ne peut pas lire (la page de vérification le dit d'un seul message, R159 P2).
   */
  evidence: Record<number, MissionEvidence | null>;
  /**
   * Par runId : le dossier est d'avant la 1.18 et la personne, qui peut le lire, n'est pas responsable de l'espace : le
   * serveur ne lui en donne pas le JSON, qui nomme les personnes par leur courriel (R159, second tour, N4). La page le dit,
   * au lieu du message neutre d'un dossier qu'on ne peut pas lire.
   */
  evidenceLegacy: Record<number, boolean>;
  /**
   * Par espace : les identifiants des clés qui scellent les dossiers de l'instance (celle d'aujourd'hui, puis celles qui ont
   * déjà scellé) ; `null` : la route ne s'est pas lue, et la page ne compare un sceau à aucune clé.
   */
  evidenceKeys: Record<string, string[] | null>;
  /**
   * Par identifiant de lien du témoin (`/verify/<id>`) : où il mène ; `null` : à rien que la personne puisse lire (le
   * serveur ne dit pas lequel). Absent : pas encore lu, ou la lecture a échoué (R159, second tour de #551, M-b).
   */
  evidenceLinks: Record<string, EvidenceLink | null>;
  /** Par runId : les fichiers changés et ce que la personne peut en faire (R139). */
  missionChanges: Record<number, MissionChanges>;
  /** Par runId : la dernière lecture des fichiers a échoué ; ceux d'avant restent, mais ne se disent plus à jour. */
  missionChangesFailed: Record<number, boolean>;
  /** Par runId puis par fichier : le diff lu ; `null` : il n'a pas pu se lire. */
  fileDiffs: Record<number, Record<string, MissionFileDiff | null>>;
  /** Par runId : les commentaires de relecture en cours, pas encore envoyés (ils survivent à un changement de volet). */
  changeComments: Record<number, DraftChangeComment[]>;
  /**
   * Par runId puis par fichier (`""` : la relecture) : pourquoi le dernier geste a été refusé. Une raison vide : il a échoué
   * sans raison à montrer, l'écran le dit avec ses mots.
   */
  changeErrors: Record<number, Record<string, string>>;
  /**
   * Par runId : un geste a pu changer la mission, et ce que l'écran en montre attend d'être relu. `reverting` : un de ses
   * fichiers revient comme avant chez le runner (le serveur n'a enregistré que l'ordre) ; `reading` : la relecture est en
   * cours ; `unread` : elle a échoué, l'écran le dit et propose de recharger. Absent : ce qui est lu est à jour.
   */
  missionRereads: Record<number, "reverting" | "reading" | "unread">;

  fetchProviders: (slug: string) => Promise<DeliveryProvider[]>;
  fetchProjectProviders: (slug: string, projectId: number) => Promise<DeliveryProvider[]>;
  fetchRun: (slug: string, issueId: number) => Promise<DeliveryRun | null>;
  fetchWorkspaceRuns: (slug: string) => Promise<DeliveryRun[]>;
  /**
   * Lit une page des missions du projet : la première remplace ce qui était lu, les suivantes s'ajoutent. Rend les lignes
   * du projet ; `null` en cas d'échec, où celles d'avant restent.
   */
  fetchProjectRuns: (slug: string, projectId: number, page?: number) => Promise<ProjectRun[] | null>;
  /**
   * Lit toutes les missions du projet (le workflow, séance n°25), page après page, jamais en un seul appel : la première
   * page, puis les autres, trois à la fois, jusqu'à `PROJECT_RUN_PAGES_MAX` pages. Elles se posent une fois toutes lues,
   * à la place de celles d'avant (rien ne saute à l'écran). Rend les lignes ; `null` en cas d'échec, où celles d'avant
   * restent.
   */
  fetchAllProjectRuns: (slug: string, projectId: number) => Promise<ProjectRun[] | null>;
  /**
   * Relit une mission du projet (le topic l'a annoncée) : sa ligne est remplacée, ou une mission nouvelle prend sa place
   * dans l'ordre du serveur. `null` en cas d'échec ; une mission que la personne ne voit plus quitte la liste.
   */
  fetchProjectRun: (slug: string, projectId: number, runId: number) => Promise<ProjectRun | null>;
  /**
   * Pose l'étape en cours d'une mission lue, telle que le topic l'annonce ; `false` si la mission n'est pas lue, ou si
   * l'étape vient d'un événement plus ancien que celle qu'elle a.
   */
  applyProjectRunStep: (projectId: number, runId: number, step: ProjectRunStep) => boolean;
  /** Relit ce qui attend la personne ; `null` en cas d'échec, où la liste d'avant reste. */
  fetchOpenApprovals: (slug: string) => Promise<OpenApproval[] | null>;
  delegate: (slug: string, issueId: number, providerKey: string, model?: string) => Promise<DeliveryRun | null>;
  fetchRunner: () => Promise<RunnerStatus | null>;
  /** Renvoie les identifiants (secret compris) à l'appelant SANS les garder : le secret ne vit pas dans l'état global. */
  provisionRunner: () => Promise<RunnerProvision | null>;
  /** Lit la suite de la chronologie d'un run (après le dernier événement connu) et ses demandes. */
  fetchActivity: (slug: string, runId: number) => Promise<DeliveryRunActivity | null>;
  /**
   * Autorise une fois, ou pour le reste de la mission (`forMission`, R46), ou refuse ; `true` si la décision est enregistrée.
   * `reason` (le workflow) entre au dossier avec elle.
   */
  decideApproval: (
    slug: string, runId: number, approvalId: number, allow: boolean, forMission?: boolean, reason?: string | null,
    choice?: DeliveryChoice | null,
  ) => Promise<boolean>;
  /** Télécharge le dossier de preuve d'un run ; `false` si le run n'en a pas (run de la v1) ou en cas d'erreur. */
  downloadEvidence: (slug: string, runId: number, format: "json" | "md") => Promise<boolean>;
  /**
   * Relit le dossier de preuve d'un run, pour le montrer pendant qu'il se construit ; `null` sans dossier (rien d'écrit
   * encore, run de la v1) ou en cas d'erreur, où le dossier lu d'avant reste.
   */
  fetchEvidence: (slug: string, runId: number) => Promise<MissionEvidence | null>;
  /** Lit les clés de l'instance pour cet espace ; `null` en cas d'échec, gardé tel quel. */
  fetchEvidenceKeys: (slug: string) => Promise<string[] | null>;
  /** Où mène le lien du témoin d'un dossier ; null quand il ne mène à rien de lisible, ou que la lecture échoue. */
  fetchEvidenceLink: (id: string) => Promise<EvidenceLink | null>;
  /**
   * Les gestes de la carte de résultat (R78) ; `false` (ou `null`) en cas d'échec, la raison dans `resultErrors`. `reason` :
   * pourquoi, si la personne le dit ; elle entre au dossier de la mission avec le geste (TF-J2-7).
   */
  applyRun: (slug: string, issueId: number, runId: number, reason?: string) => Promise<boolean>;
  discardRun: (slug: string, issueId: number, runId: number, reason?: string) => Promise<boolean>;
  /** Une mission qui n'a rien changé : l'issue se termine (rejeu de la 1.8.0). */
  markRunDone: (slug: string, issueId: number, runId: number, reason?: string) => Promise<boolean>;
  retryRun: (slug: string, issueId: number, runId: number, note: string) => Promise<DeliveryRun | null>;
  /** Relit les fichiers de la mission ; `null` en cas d'échec, où la liste d'avant reste. */
  fetchMissionChanges: (slug: string, runId: number) => Promise<MissionChanges | null>;
  /** Lit le diff d'un fichier ; `null` en cas d'échec. */
  fetchFileDiff: (slug: string, runId: number, path: string) => Promise<MissionFileDiff | null>;
  /**
   * Demande de remettre un fichier comme avant ; `false` en cas de refus, la raison dans `changeErrors`. Le serveur
   * n'enregistre que l'ordre, que le runner exécute ensuite : remis ou non, la mission se suit jusqu'à ce qu'aucun de ses
   * fichiers ne revienne plus, puis se relit ({@link DeliveryState.followMission}) : ses tests ont pu devenir périmés.
   */
  revertFile: (slug: string, issueId: number, runId: number, path: string) => Promise<boolean>;
  /**
   * Relit une mission après un geste qui a pu la changer : la mission, ses fichiers et son dossier, à la fois. Pendant la
   * relecture, `missionRereads` dit `reading` ; si l'un d'eux ne se relit pas, `unread`. `false` dans ce cas. Un fichier
   * encore en cours de retour fait suivre la mission ({@link DeliveryState.followMission}).
   */
  rereadMission: (slug: string, issueId: number, runId: number) => Promise<boolean>;
  /**
   * Suit une mission tant qu'un de ses fichiers revient comme avant (`reverting`), qu'il soit remis, refusé ou expiré, puis
   * la relit une fois : une seule boucle par mission, que l'écran qui a donné l'ordre soit encore là ou non.
   */
  followMission: (slug: string, issueId: number, runId: number) => Promise<boolean>;
  /**
   * Lit les fichiers d'une mission finie, et la suit si l'un d'eux revient comme avant : la carte de résultat, montée sur une
   * autre page ou après un rechargement, ne se dit pas à jour pendant un ordre.
   */
  watchMission: (slug: string, issueId: number, runId: number) => Promise<void>;
  addChangeComment: (runId: number, comment: ChangeComment) => void;
  removeChangeComment: (runId: number, id: string) => void;
  /** Envoie les commentaires ; rend la mission qui repart, `null` en cas d'échec, la raison dans `changeErrors`. */
  askForChanges: (slug: string, issueId: number, runId: number) => Promise<DeliveryRun | null>;
  /** Passe une correction à l'agent ; `false` en cas de refus, la raison dans `changeErrors`. */
  sendCorrection: (slug: string, runId: number, text: string) => Promise<boolean>;
  /** « Stop » pendant le travail (R138) : `false` en cas d'échec, l'écran le dit. */
  stopRun: (slug: string, issueId: number, runId: number) => Promise<boolean>;
}

/** Un commentaire de relecture pas encore envoyé. */
export interface DraftChangeComment extends ChangeComment {
  id: string;
}

/** Les missions lues d'un projet : les lignes des pages lues, la dernière page lue, s'il en reste, et combien il y en a. */
export interface ProjectRunsState {
  rows: ProjectRun[];
  page: number;
  last: boolean;
  total: number;
}

/** La taille d'une page des missions d'un projet quand le workflow les lit toutes : le plafond du serveur. */
export const PROJECT_RUN_PAGE_SIZE = 50;
/** Les pages lues au plus : 2 000 missions. Au-delà, les plus anciennes restent à lire (elles ne portent rien qui attend). */
export const PROJECT_RUN_PAGES_MAX = 40;
/** Les pages lues en même temps, au plus. */
const PROJECT_RUN_CONCURRENCY = 3;

/**
 * Le début du refus que le serveur oppose au JSON d'un dossier d'avant la 1.18, pour une personne qui peut lire le dossier
 * sans être responsable de l'espace (`MissionDossierAccess.LEGACY`, R159, second tour, N4) : sa chaîne nomme les
 * personnes par leur courriel, et seul l'export Markdown les masque.
 */
export const LEGACY_REFUSAL = "This record was written before TaskForce 1.18";

/** Les lignes d'une page ajoutées à celles déjà lues, une fois chacune (une mission a pu glisser d'une page à l'autre). */
/**
 * Une horloge qui ne fait qu'avancer : quand chaque mission a été relue seule (un événement l'a demandé), et quand chaque
 * lecture de toutes les pages a commencé. Une ligne relue après le début de la lecture des pages est au moins aussi
 * récente que l'événement qui l'a fait relire : quand les pages arrivent, elle reste, au lieu de la ligne de la page.
 */
let readClock = 0;
const rowReadAt = new Map<number, number>();

function appendRows(rows: ProjectRun[], next: ProjectRun[]): ProjectRun[] {
  const fresh = new Map(next.map((row) => [row.run.id, row]));
  return [...rows.filter((row) => !fresh.has(row.run.id)), ...next];
}

/** L'ordre de la liste du serveur : la mission créée la plus récemment d'abord, puis le plus grand numéro. */
function newerFirst(a: ProjectRun, b: ProjectRun): number {
  const created = (row: ProjectRun): number => (row.run.createdAt ? parseServerDate(row.run.createdAt).getTime() : 0);
  return created(b) - created(a) || b.run.id - a.run.id;
}

/**
 * La mission relue, à sa place parmi les lignes du projet. Une mission nouvelle prend sa place dans l'ordre du serveur ;
 * une mission plus ancienne que les pages lues y reste, elle viendra avec sa page.
 */
function withRow(current: ProjectRunsState, row: ProjectRun): ProjectRunsState {
  if (current.rows.some((r) => r.run.id === row.run.id)) {
    return { ...current, rows: current.rows.map((r) => (r.run.id === row.run.id ? row : r)) };
  }
  const oldest = current.rows.at(-1);
  if (!current.last && oldest && newerFirst(oldest, row) < 0) return current;
  return { ...current, rows: [...current.rows, row].sort(newerFirst), total: current.total + 1 };
}

/** La mission relue, aussi dans la liste de l'espace et comme dernière mission de son issue, là où c'est bien elle. */
function freshRun(state: Pick<DeliveryState, "workspaceRuns" | "runs">, run: DeliveryRun): Pick<DeliveryState, "workspaceRuns" | "runs"> {
  return {
    workspaceRuns: state.workspaceRuns.map((r) => (r.id === run.id ? run : r)),
    runs: state.runs[run.issueId]?.id === run.id ? { ...state.runs, [run.issueId]: run } : state.runs,
  };
}

/** La clé d'une erreur qui ne porte pas sur un fichier : la relecture. */
const REVIEW_ERROR = "";

/**
 * La raison d'un refus, quand le serveur en donne une (4xx) ; sinon vide, et l'écran dit quoi faire avec ses propres mots :
 * un échec du réseau ou une erreur interne n'a pas à s'afficher tel quel (R133).
 */
function refusalOf(e: unknown): string {
  const status = getErrorStatus(e);
  return status !== undefined && status >= 400 && status < 500 ? getErrorMessage(e) : "";
}

/** Les raisons gardées d'une mission, avec ou sans celle de ce fichier. */
function withChangeError(errors: Record<number, Record<string, string>>, runId: number, path: string, reason: string | null): Record<number, Record<string, string>> {
  const rest = { ...(errors[runId] ?? {}) };
  if (reason === null) delete rest[path];
  else rest[path] = reason;
  return { ...errors, [runId]: rest };
}

/** Une réponse donnée : la mission a une demande ouverte de moins, et quitte la liste à la dernière. */
function answered(open: OpenApproval[], runId: number): OpenApproval[] {
  return open
    .map((row) => (row.runId === runId ? { ...row, requests: row.requests - 1 } : row))
    .filter((row) => row.requests > 0);
}

/** Les raisons gardées, sans celle de cette mission. */
/** Le pas de la relecture d'une mission dont un fichier revient comme avant, chez le runner. */
export const REVERT_POLL_MS = 2_000;
/** Les lectures ratées d'affilée de ses fichiers après lesquelles la mission se relit quand même, et le dit si elle échoue. */
const REVERT_MISSES = 3;
/** Les missions suivies pendant qu'un fichier revient comme avant : une seule boucle par mission. */
const following = new Map<number, Promise<boolean>>();
/** Les ordres de retour envoyés dont le serveur n'a pas encore répondu, par mission : la carte les attend aussi. */
const posting = new Map<number, number>();

function posted(runId: number, step: 1 | -1): void {
  const count = (posting.get(runId) ?? 0) + step;
  if (count > 0) posting.set(runId, count);
  else posting.delete(runId);
}

/** Un fichier de la mission revient comme avant, ou un ordre de retour attend encore la réponse du serveur. */
function busyWith(runId: number, changes: MissionChanges | null | undefined): boolean {
  return (posting.get(runId) ?? 0) > 0 || (changes?.files.some((file) => file.reverting) ?? false);
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

function withoutError(errors: Record<number, string>, runId: number): Record<number, string> {
  const rest = { ...errors };
  delete rest[runId];
  return rest;
}

/**
 * Relit la mission, ses fichiers et son dossier, à la fois. Ce qui ne se relit pas garde sa lecture d'avant : l'écran ne doit
 * pas la montrer comme à jour (`unread`). Un fichier encore en cours de retour la laisse en attente (`reverting`).
 */
async function readMission(slug: string, issueId: number, runId: number): Promise<{ read: boolean; busy: boolean }> {
  const { getState: get, setState: set } = useDeliveryStore;
  set((state) => ({ missionRereads: { ...state.missionRereads, [runId]: "reading" } }));
  const before = get();
  const hadChanges = before.missionChanges[runId] !== undefined;
  const hadRecord = Boolean(before.evidence[runId]);
  const [run, changes, record] = await Promise.all([
    get().fetchRun(slug, issueId), get().fetchMissionChanges(slug, runId), get().fetchEvidence(slug, runId),
  ]);
  const read = run !== null && (changes !== null || !hadChanges) && (record !== null || !hadRecord);
  const busy = busyWith(runId, changes ?? get().missionChanges[runId]);
  set((state) => {
    const rereads = { ...state.missionRereads };
    if (!read) rereads[runId] = "unread";
    else if (busy) rereads[runId] = "reverting";
    else delete rereads[runId];
    return { missionRereads: rereads, ...(run?.id === runId ? { workspaceRuns: freshRun(state, run).workspaceRuns } : {}) };
  });
  return { read, busy };
}

export const useDeliveryStore = create<DeliveryState>((set, get) => ({
  providers: [],
  projectProviders: {},
  providersLoading: false,
  runs: {},
  workspaceRuns: [],
  projectRuns: {},
  openApprovals: [],
  decisionError: null,
  runner: null,
  activity: {},
  resultErrors: {},
  evidence: {},
  evidenceLegacy: {},
  evidenceKeys: {},
  evidenceLinks: {},
  missionChanges: {},
  missionChangesFailed: {},
  fileDiffs: {},
  changeComments: {},
  changeErrors: {},
  missionRereads: {},

  fetchMissionChanges: async (slug, runId) => {
    try {
      const changes = await getMissionChanges(slug, runId);
      set((state) => ({
        missionChanges: { ...state.missionChanges, [runId]: changes }, missionChangesFailed: { ...state.missionChangesFailed, [runId]: false },
      }));
      return changes;
    } catch {
      set((state) => ({ missionChangesFailed: { ...state.missionChangesFailed, [runId]: true } }));
      return null;
    }
  },

  fetchFileDiff: async (slug, runId, path) => {
    const remember = (diff: MissionFileDiff | null) => set((state) => ({
      fileDiffs: { ...state.fileDiffs, [runId]: { ...(state.fileDiffs[runId] ?? {}), [path]: diff } },
    }));
    try {
      const diff = await getMissionFileDiff(slug, runId, path);
      remember(diff);
      return diff;
    } catch {
      remember(null);
      return null;
    }
  },

  revertFile: async (slug, issueId, runId, path) => {
    // Dès le geste, la carte ne s'offre plus sur des tests qui vont peut-être devenir périmés : elle attend le runner.
    posted(runId, 1);
    set((state) => ({ missionRereads: { ...state.missionRereads, [runId]: "reverting" } }));
    let done: boolean;
    try {
      await revertMissionFile(slug, runId, path);
      set((state) => ({ changeErrors: withChangeError(state.changeErrors, runId, path, null) }));
      done = true;
    } catch (e) {
      set((state) => ({ changeErrors: withChangeError(state.changeErrors, runId, path, refusalOf(e)) }));
      done = false;
    } finally {
      posted(runId, -1);
    }
    // Le serveur n'a enregistré que l'ordre : la mission se suit jusqu'à ce que le runner l'ait fait, refusé ou laissé expirer.
    // Un échec a pu laisser un ordre enregistré (la réponse perdue) : elle se suit dans les deux cas.
    await get().followMission(slug, issueId, runId);
    return done;
  },

  rereadMission: async (slug, issueId, runId) => {
    const again = await readMission(slug, issueId, runId);
    return again.read && again.busy ? get().followMission(slug, issueId, runId) : again.read;
  },

  followMission: (slug, issueId, runId) => {
    const current = following.get(runId);
    if (current) return current;
    let job: Promise<boolean> | null = null;
    job = (async () => {
      try {
        for (;;) {
          set((state) => ({ missionRereads: { ...state.missionRereads, [runId]: "reverting" } }));
          for (let misses = 0; misses < REVERT_MISSES;) {
            const changes = await get().fetchMissionChanges(slug, runId);
            if (changes !== null && !busyWith(runId, changes)) break;
            if (changes === null) misses++;
            await pause(REVERT_POLL_MS);
          }
          const again = await readMission(slug, issueId, runId);
          // Un second fichier remis pendant la relecture : la mission se suit encore. La fin et le départ de la boucle se
          // décident d'un trait, sans attente entre eux : un ordre donné ensuite lance une nouvelle boucle.
          if (!again.read || !again.busy) {
            following.delete(runId);
            return again.read;
          }
        }
      } finally {
        if (following.get(runId) === job) following.delete(runId);
      }
    })();
    following.set(runId, job);
    return job;
  },

  watchMission: async (slug, issueId, runId) => {
    if (following.has(runId)) return;
    const changes = await get().fetchMissionChanges(slug, runId);
    if (busyWith(runId, changes)) await get().followMission(slug, issueId, runId);
  },

  addChangeComment: (runId, comment) => set((state) => ({
    changeComments: {
      ...state.changeComments,
      [runId]: [...(state.changeComments[runId] ?? []), { ...comment, id: `${comment.path}:${comment.side}:${comment.line}:${Date.now()}:${Math.random()}` }],
    },
  })),

  removeChangeComment: (runId, id) => set((state) => ({
    changeComments: { ...state.changeComments, [runId]: (state.changeComments[runId] ?? []).filter((comment) => comment.id !== id) },
  })),

  askForChanges: async (slug, issueId, runId) => {
    const drafts = get().changeComments[runId] ?? [];
    if (drafts.length === 0) return null;
    try {
      const next = await askForChangesApi(slug, runId, drafts.map(({ path, line, side, text }) => ({ path, line, side, text })));
      set((state) => {
        const rest = { ...state.changeComments };
        delete rest[runId];
        return {
          changeComments: rest,
          runs: { ...state.runs, [issueId]: next },
          // La mission reprise a un dernier geste : elle n'attend plus de relecture.
          workspaceRuns: [next, ...state.workspaceRuns.map((run) => (run.id === runId ? { ...run, outcome: "FOLLOWED_UP" as const } : run))],
          changeErrors: withChangeError(state.changeErrors, runId, REVIEW_ERROR, null),
        };
      });
      return next;
    } catch (e) {
      set((state) => ({ changeErrors: withChangeError(state.changeErrors, runId, REVIEW_ERROR, refusalOf(e)) }));
      return null;
    }
  },

  sendCorrection: async (slug, runId, text) => {
    try {
      await sendCorrectionApi(slug, runId, text);
      set((state) => ({ changeErrors: withChangeError(state.changeErrors, runId, REVIEW_ERROR, null) }));
      await get().fetchMissionChanges(slug, runId);
      return true;
    } catch (e) {
      set((state) => ({ changeErrors: withChangeError(state.changeErrors, runId, REVIEW_ERROR, refusalOf(e)) }));
      return false;
    }
  },

  fetchProviders: async (slug) => {
    set({ providersLoading: true });
    try {
      const providers = await getDeliveryProviders(slug);
      set({ providers, providersLoading: false });
      return providers;
    } catch {
      set({ providersLoading: false });
      return [];
    }
  },

  fetchProjectProviders: async (slug, projectId) => {
    try {
      const providers = await getDeliveryProviders(slug, projectId);
      set((state) => ({ projectProviders: { ...state.projectProviders, [projectId]: providers } }));
      return providers;
    } catch {
      return [];
    }
  },

  fetchRun: async (slug, issueId) => {
    try {
      const run = await getIssueRun(slug, issueId);
      set((state) => ({ runs: { ...state.runs, [issueId]: run } }));
      return run;
    } catch {
      return null;
    }
  },

  fetchWorkspaceRuns: async (slug) => {
    try {
      const runs = await listWorkspaceRuns(slug);
      set({ workspaceRuns: runs });
      return runs;
    } catch {
      return [];
    }
  },

  fetchProjectRuns: async (slug, projectId, page = 0) => {
    try {
      const result = await listProjectRuns(slug, projectId, page);
      const rows = page === 0 ? result.content : appendRows(get().projectRuns[projectId]?.rows ?? [], result.content);
      set((state) => ({
        projectRuns: {
          ...state.projectRuns,
          [projectId]: { rows, page: result.pageNumber, last: result.last, total: result.totalElements },
        },
      }));
      return rows;
    } catch {
      return null;
    }
  },

  fetchAllProjectRuns: async (slug, projectId) => {
    const started = ++readClock;
    try {
      const first = await listProjectRuns(slug, projectId, 0, PROJECT_RUN_PAGE_SIZE);
      const pages = Math.min(first.totalPages, PROJECT_RUN_PAGES_MAX);
      const rest = Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 1);
      const read: ProjectRunsPage[] = [first];
      for (let at = 0; at < rest.length; at += PROJECT_RUN_CONCURRENCY) {
        const batch = rest.slice(at, at + PROJECT_RUN_CONCURRENCY);
        read.push(...await Promise.all(batch.map((page) => listProjectRuns(slug, projectId, page, PROJECT_RUN_PAGE_SIZE))));
      }
      // Une mission créée pendant la lecture fait glisser les pages : une fois chacune, dans l'ordre du serveur.
      const paged = read.reduce<ProjectRun[]>((all, page) => appendRows(all, page.content), []);
      const last = read.at(-1) ?? first;
      let rows: ProjectRun[] = paged;
      set((state) => {
        // Les lignes relues seules pendant la lecture des pages gardent leur version, plus récente ; une mission créée
        // pendant la lecture, que les pages n'ont pas encore, reste aussi.
        const fresher = (state.projectRuns[projectId]?.rows ?? []).filter((row) => (rowReadAt.get(row.run.id) ?? 0) > started);
        const byId = new Map(fresher.map((row) => [row.run.id, row] as const));
        rows = [...paged.map((row) => byId.get(row.run.id) ?? row), ...fresher.filter((row) => !paged.some((p) => p.run.id === row.run.id))]
          .sort(newerFirst);
        return {
          projectRuns: {
            ...state.projectRuns,
            [projectId]: { rows, page: last.pageNumber, last: pages >= first.totalPages, total: first.totalElements },
          },
        };
      });
      return rows;
    } catch {
      return null;
    }
  },

  fetchProjectRun: async (slug, projectId, runId) => {
    try {
      const row = await getProjectRun(slug, projectId, runId);
      rowReadAt.set(runId, ++readClock);
      set((state) => {
        // Les missions d'un projet pas encore lu ne commencent pas par une ligne seule : la liste se lit d'abord.
        const current = state.projectRuns[projectId];
        return {
          ...(current ? { projectRuns: { ...state.projectRuns, [projectId]: withRow(current, row) } } : {}),
          ...freshRun(state, row.run),
        };
      });
      return row;
    } catch (e) {
      // 404 : la mission n'est plus à lire pour cette personne (projet devenu privé, mission d'ailleurs) ; elle quitte la liste.
      if (getErrorStatus(e) === 404) {
        set((state) => {
          const current = state.projectRuns[projectId];
          if (!current?.rows.some((r) => r.run.id === runId)) return {};
          const rows = current.rows.filter((r) => r.run.id !== runId);
          return { projectRuns: { ...state.projectRuns, [projectId]: { ...current, rows, total: Math.max(0, current.total - 1) } } };
        });
      }
      return null;
    }
  },

  applyProjectRunStep: (projectId, runId, step) => {
    const current = get().projectRuns[projectId];
    const row = current?.rows.find((r) => r.run.id === runId);
    // Une étape d'un événement plus ancien ne remplace jamais la sienne. Au même événement, l'étape peut changer : une
    // demande ouverte ou tranchée, la mission finie.
    const known = row?.step?.seq;
    const older = known != null && (step.seq == null || step.seq < known);
    if (!current || !row || older) return false;
    set((state) => ({
      projectRuns: {
        ...state.projectRuns,
        [projectId]: { ...current, rows: current.rows.map((r) => (r.run.id === runId ? { ...r, step } : r)) },
      },
    }));
    return true;
  },

  fetchOpenApprovals: async (slug) => {
    try {
      const openApprovals = await listOpenApprovals(slug);
      set({ openApprovals });
      return openApprovals;
    } catch {
      return null;
    }
  },

  delegate: async (slug, issueId, providerKey, model) => {
    try {
      const run = await delegateIssue(slug, issueId, providerKey, model);
      set((state) => ({ runs: { ...state.runs, [issueId]: run } }));
      return run;
    } catch {
      return null;
    }
  },

  fetchRunner: async () => {
    try {
      const runner = await getRunnerStatus();
      set({ runner });
      return runner;
    } catch {
      return null;
    }
  },

  provisionRunner: async () => {
    try {
      const provision = await provisionRunnerApi();
      // Seul l'état public est gardé : le secret repart vers l'appelant, qui l'affiche une fois puis l'oublie.
      set({ runner: { exists: true, clientId: provision.clientId, ownerEmail: provision.ownerEmail } });
      return provision;
    } catch {
      return null;
    }
  },

  fetchActivity: async (slug, runId) => {
    const known = get().activity[runId];
    const after = known?.events.at(-1)?.seq ?? 0;
    try {
      const next = await getRunActivity(slug, runId, after);
      const seen = new Set(known?.events.map((e) => e.seq) ?? []);
      const merged: DeliveryRunActivity = {
        events: [...(known?.events ?? []), ...next.events.filter((e) => !seen.has(e.seq))],
        approvals: next.approvals,
      };
      set((state) => ({ activity: { ...state.activity, [runId]: merged } }));
      return merged;
    } catch {
      return null;
    }
  },

  decideApproval: async (slug, runId, approvalId, allow, forMission = false, reason = null, choice = null) => {
    try {
      await decideApprovalApi(slug, runId, approvalId, allow, forMission, reason, choice);
      // Répondre fait baisser le nombre aussitôt (R128) ; la relecture qui suit dit la vérité du serveur.
      set((state) => ({ openApprovals: answered(state.openApprovals, runId), decisionError: null }));
      await Promise.all([get().fetchActivity(slug, runId), get().fetchOpenApprovals(slug)]);
      return true;
    } catch (e) {
      // Refusée parce que la demande a expiré entre-temps : la liste n'était plus vraie, et la carte dit pourquoi.
      set({ decisionError: refusalOf(e) });
      await get().fetchOpenApprovals(slug);
      return false;
    }
  },

  downloadEvidence: async (slug, runId, format) => {
    try {
      await downloadEvidenceApi(slug, runId, format);
      return true;
    } catch {
      return false;
    }
  },

  fetchEvidence: async (slug, runId) => {
    try {
      const evidence = await getEvidence(slug, runId);
      set((state) => ({ evidence: { ...state.evidence, [runId]: evidence } }));
      return evidence;
    } catch (e) {
      // 404 : la mission n'a pas encore de dossier (ou n'en aura pas, run de la v1) ; 403 : la personne ne peut pas le lire.
      // Les deux se disent d'un seul message, qui ne dit pas lequel (R159 P2). Une autre erreur garde la lecture d'avant.
      const status = getErrorStatus(e);
      // Le JSON d'un dossier d'avant la 1.18, refusé à qui peut le lire sans être responsable de l'espace (N4) : la page le
      // dit, cette personne sachant déjà que le dossier existe.
      const legacy = status === 403 && getErrorMessage(e).startsWith(LEGACY_REFUSAL);
      if (status === 404 || status === 403) {
        set((state) => ({ evidence: { ...state.evidence, [runId]: null }, evidenceLegacy: { ...state.evidenceLegacy, [runId]: legacy } }));
      }
      return null;
    }
  },

  fetchEvidenceLink: async (id) => {
    try {
      const link = await getEvidenceLink(id);
      set((state) => ({ evidenceLinks: { ...state.evidenceLinks, [id]: link } }));
      return link;
    } catch (e) {
      // 404 : un lien qui ne mène à rien, ou à un dossier que la personne ne peut pas lire ; une autre erreur ne dit rien
      // du lien, et la page propose de réessayer.
      const status = getErrorStatus(e);
      if (status === 404 || status === 403 || status === 400) set((state) => ({ evidenceLinks: { ...state.evidenceLinks, [id]: null } }));
      return null;
    }
  },

  fetchEvidenceKeys: async (slug) => {
    try {
      const keys = await getEvidenceKeys(slug);
      const ids = [keys.current.id, ...keys.used.map((key) => key.id)].filter((id): id is string => typeof id === "string");
      set((state) => ({ evidenceKeys: { ...state.evidenceKeys, [slug]: ids } }));
      return ids;
    } catch {
      set((state) => ({ evidenceKeys: { ...state.evidenceKeys, [slug]: null } }));
      return null;
    }
  },

  applyRun: async (slug, issueId, runId, reason) => {
    let done = false;
    try {
      await applyRunApi(slug, runId, reason);
      set((state) => ({ resultErrors: withoutError(state.resultErrors, runId) }));
      done = true;
    } catch (e) {
      set((state) => ({ resultErrors: { ...state.resultErrors, [runId]: getErrorMessage(e) } }));
    }
    // Fait ou non (une réponse perdue après coup), la mission se relit : son état, sa place dans les listes, son dossier.
    await get().rereadMission(slug, issueId, runId);
    return done;
  },

  discardRun: async (slug, issueId, runId, reason) => {
    let done = false;
    try {
      await discardRunApi(slug, runId, reason);
      set((state) => ({ resultErrors: withoutError(state.resultErrors, runId) }));
      done = true;
    } catch (e) {
      set((state) => ({ resultErrors: { ...state.resultErrors, [runId]: getErrorMessage(e) } }));
    }
    // Fait ou non (une réponse perdue après coup), la mission se relit : son état, sa place dans les listes, son dossier.
    await get().rereadMission(slug, issueId, runId);
    return done;
  },

  markRunDone: async (slug, issueId, runId, reason) => {
    let done = false;
    try {
      await markRunDoneApi(slug, runId, reason);
      set((state) => ({ resultErrors: withoutError(state.resultErrors, runId) }));
      done = true;
    } catch (e) {
      set((state) => ({ resultErrors: { ...state.resultErrors, [runId]: getErrorMessage(e) } }));
    }
    // Fait ou non (une réponse perdue après coup), la mission se relit : son état, sa place dans les listes, son dossier.
    await get().rereadMission(slug, issueId, runId);
    return done;
  },

  retryRun: async (slug, issueId, runId, note) => {
    try {
      const next = await retryRunApi(slug, runId, note);
      set((state) => ({
        runs: { ...state.runs, [issueId]: next },
        // Comme pour une relecture demandée : la mission renvoyée a un dernier geste, la nouvelle entre dans la liste.
        workspaceRuns: [next, ...state.workspaceRuns.map((run) => (run.id === runId ? { ...run, outcome: "RETRIED" as const } : run))],
        resultErrors: withoutError(state.resultErrors, runId),
      }));
      return next;
    } catch (e) {
      set((state) => ({ resultErrors: { ...state.resultErrors, [runId]: getErrorMessage(e) } }));
      return null;
    }
  },

  stopRun: async (slug, issueId, runId) => {
    try {
      await stopRunApi(slug, runId);
      await Promise.all([get().fetchRun(slug, issueId), get().fetchActivity(slug, runId), get().fetchOpenApprovals(slug)]);
      return true;
    } catch {
      // Elle a pu finir entre-temps : la relecture dit où elle en est.
      await get().fetchRun(slug, issueId);
      return false;
    }
  },
}));
