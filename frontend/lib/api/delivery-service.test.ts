import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getDeliveryProviders,
  delegateIssue,
  getIssueRun,
  listWorkspaceRuns,
  listOpenApprovals,
  getRunnerStatus,
  provisionRunner,
  getRunActivity,
  decideApproval,
  downloadEvidence,
  getEvidence,
  getEvidenceKeys,
  getEvidenceLink,
  applyRun,
  discardRun,
  markRunDone,
  retryRun,
  getMissionChanges,
  getMissionFileDiff,
  revertMissionFile,
  askForChanges,
  sendCorrection,
  stopRun,
  listProjectRuns,
  getProjectRun,
} from './delivery-service';
import { apiClient } from './client';
import { DELIVERY_ROUTES } from '../config/api-routes';
import { saveBlob } from './project-service';

vi.mock('./project-service', () => ({ saveBlob: vi.fn() }));

vi.mock('./project-service', () => ({ saveBlob: vi.fn() }));

vi.mock('./client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
  getErrorMessage: vi.fn((e: unknown) => (e instanceof Error ? e.message : 'error')),
}));

const SLUG = 'acme';
const envelope = <T>(payload: T) => ({ data: { success: true, message: 'ok', data: payload } });

describe('delivery-service', () => {
  it('stopRun : poste sur la route de la mission, sans toast global (R138)', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({});
    await stopRun('acme', 100);
    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.STOP('acme', 100), {}, { silentError: true });
  });

  beforeEach(() => vi.clearAllMocks());

  it('GET la liste des providers et retourne le payload', async () => {
    const providers = [
      { key: 'claude-code', displayName: 'Claude Code', logoKey: 'claude', available: false, models: ['claude-opus'] },
    ];
    vi.mocked(apiClient.get).mockResolvedValue(envelope(providers));

    const result = await getDeliveryProviders(SLUG);

    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.PROVIDERS(SLUG));
    expect(result).toEqual(providers);
  });

  it('propage l’erreur du client', async () => {
    vi.mocked(apiClient.get).mockRejectedValue(new Error('boom'));
    await expect(getDeliveryProviders(SLUG)).rejects.toThrow('boom');
  });

  // Les changements d'une mission (R139) : lus en boucle, sans toast ; les refus se lisent sur place.
  it('getMissionChanges lit la liste sans toast', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(envelope({ mode: 'repo', files: [] }));
    await expect(getMissionChanges(SLUG, 100)).resolves.toEqual({ mode: 'repo', files: [] });
    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.CHANGES(SLUG, 100), { silentError: true });
  });

  it('getMissionFileDiff lit le diff d’un fichier, le chemin en paramètre', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(envelope({ path: 'a b.txt', body: '@@' }));
    await getMissionFileDiff(SLUG, 100, 'a b.txt');
    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.CHANGED_FILE(SLUG, 100), { params: { path: 'a b.txt' }, silentError: true });
  });

  it('revertMissionFile envoie le fichier', async () => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(null));
    await revertMissionFile(SLUG, 100, 'a.txt');
    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.REVERT_FILE(SLUG, 100), { path: 'a.txt' }, { silentError: true });
  });

  it('askForChanges envoie les commentaires et rend la nouvelle mission', async () => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope({ id: 101 }));
    const comments = [{ path: 'a.txt', line: 2, side: 'new' as const, text: 'x' }];
    await expect(askForChanges(SLUG, 100, comments)).resolves.toEqual({ id: 101 });
    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.FOLLOW_UP(SLUG, 100), { comments }, { silentError: true });
  });

  it('sendCorrection envoie le texte', async () => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(null));
    await sendCorrection(SLUG, 100, 'use tabs');
    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.CORRECTION(SLUG, 100), { text: 'use tabs' }, { silentError: true });
  });

  it('delegateIssue POST le provider et retourne le run', async () => {
    const run = {
      id: 1, issueId: 5, providerKey: 'claude-code', model: 'claude-sonnet-5', status: 'QUEUED',
      summary: null, resultUrl: null, error: null, startedById: 7, createdAt: null, updatedAt: null,
    };
    vi.mocked(apiClient.post).mockResolvedValue(envelope(run));

    const res = await delegateIssue(SLUG, 5, 'claude-code');

    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.DELEGATE(SLUG, 5), { providerKey: 'claude-code', model: undefined });
    expect(res).toEqual(run);
  });

  it('getIssueRun GET le dernier run (null si aucun)', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(envelope(null));

    const res = await getIssueRun(SLUG, 5);

    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.RUN(SLUG, 5));
    expect(res).toBeNull();
  });

  it('listWorkspaceRuns GET les runs du workspace (silentError, [] si vide)', async () => {
    const runs = [
      { id: 1, issueId: 5, providerKey: 'claude-code', model: null, status: 'RUNNING', summary: null, resultUrl: null, error: null, startedById: 7, createdAt: null, updatedAt: null },
    ];
    vi.mocked(apiClient.get).mockResolvedValue(envelope(runs));
    const res = await listWorkspaceRuns(SLUG);
    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.RUNS(SLUG), { silentError: true });
    expect(res).toEqual(runs);
  });

  it('listProjectRuns GET une page des missions du projet (page, taille), sans toast', async () => {
    const page = { content: [{ run: { id: 9 }, step: { key: 'understand', seq: null, kind: null, tool: null, at: null }, links: {}, approvals: [] }], pageNumber: 1, last: true };
    vi.mocked(apiClient.get).mockResolvedValue(envelope(page));

    const result = await listProjectRuns(SLUG, 12, 1, 30);

    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.PROJECT_RUNS(SLUG, 12), { params: { page: 1, size: 30 }, silentError: true });
    expect(DELIVERY_ROUTES.PROJECT_RUNS(SLUG, 12)).toBe('/api/workspaces/acme/delivery/projects/12/runs');
    expect(result).toEqual(page);
  });

  it('listProjectRuns lit la première page de 20 par défaut', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(envelope({ content: [] }));

    await listProjectRuns(SLUG, 12);

    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.PROJECT_RUNS(SLUG, 12), { params: { page: 0, size: 20 }, silentError: true });
  });

  it('getProjectRun GET une mission du projet, sans toast', async () => {
    const row = { run: { id: 9 }, step: { key: 'do', seq: 4, kind: 'tool', tool: 'Edit', at: null }, links: {}, approvals: [] };
    vi.mocked(apiClient.get).mockResolvedValue(envelope(row));

    const result = await getProjectRun(SLUG, 12, 9);

    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.PROJECT_RUN(SLUG, 12, 9), { silentError: true });
    expect(DELIVERY_ROUTES.PROJECT_RUN(SLUG, 12, 9)).toBe('/api/workspaces/acme/delivery/projects/12/runs/9');
    expect(result).toEqual(row);
  });

  it('listWorkspaceRuns retourne [] si data null', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(envelope(null));
    const res = await listWorkspaceRuns(SLUG);
    expect(res).toEqual([]);
  });

  it('listOpenApprovals GET ce qui attend la personne (silentError, [] si vide)', async () => {
    const rows = [{ runId: 9, issueId: 12, issueKey: 'WEB-12', issueTitle: 'Fix', projectId: 3, requests: 2 }];
    vi.mocked(apiClient.get).mockResolvedValueOnce(envelope(rows));
    await expect(listOpenApprovals(SLUG)).resolves.toEqual(rows);
    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.OPEN_APPROVALS(SLUG), { silentError: true });

    vi.mocked(apiClient.get).mockResolvedValueOnce(envelope(null));
    await expect(listOpenApprovals(SLUG)).resolves.toEqual([]);
  });

  it('getRunnerStatus GET l’état du runner, en appel de fond (silentError)', async () => {
    const status = { exists: false, clientId: 'tf-runner-u29', ownerEmail: 'pierre@example.com' };
    vi.mocked(apiClient.get).mockResolvedValue(envelope(status));

    const res = await getRunnerStatus();

    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.RUNNER, { silentError: true });
    expect(res).toEqual(status);
  });

  it('provisionRunner POST et retourne les identifiants (le secret n’est rendu qu’ici)', async () => {
    const creds = { clientId: 'tf-runner-u29', clientSecret: 's3cr3t', ownerEmail: 'pierre@example.com' };
    vi.mocked(apiClient.post).mockResolvedValue(envelope(creds));

    const res = await provisionRunner();

    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.RUNNER);
    expect(res).toEqual(creds);
  });

  it('GET l’activité d’un run après un événement, sans toast (lecture en boucle)', async () => {
    const activity = { events: [{ seq: 3, kind: 'tool', tool: 'Bash', text: 'npm test', at: null }], approvals: [] };
    vi.mocked(apiClient.get).mockResolvedValue(envelope(activity));

    const result = await getRunActivity(SLUG, 100, 2);

    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.ACTIVITY(SLUG, 100, 2), { silentError: true });
    expect(DELIVERY_ROUTES.ACTIVITY(SLUG, 100, 2)).toBe('/api/workspaces/acme/delivery/runs/100/activity?after=2');
    expect(result).toEqual(activity);
  });

  it.each([[true, 'ALLOW'], [false, 'DENY']])('POST la décision (autorisé=%s -> %s)', async (allow, decision) => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(null));

    await decideApproval(SLUG, 100, 9, allow);

    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.DECIDE(SLUG, 100, 9), { decision });
  });

  it.each([
    [true, { decision: 'ALLOW', scope: 'MISSION' }],
    [false, { decision: 'DENY' }], // un refus vaut toujours une fois
  ])('POST pour le reste de la mission (autorisé=%s) -> %o', async (allow, body) => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(null));

    await decideApproval(SLUG, 100, 9, allow, true);

    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.DECIDE(SLUG, 100, 9), body);
  });

  // B2 : une poussée qui couvre la pull request part avec ce que la personne accorde ; un refus n'en porte jamais.
  it.each([
    [true, 'PUSH_AND_OPEN', { decision: 'ALLOW', choice: 'PUSH_AND_OPEN' }],
    [true, 'PUSH_ONLY', { decision: 'ALLOW', choice: 'PUSH_ONLY' }],
    [false, 'PUSH_AND_OPEN', { decision: 'DENY' }],
    [true, null, { decision: 'ALLOW' }],
  ] as const)('POST le choix d\'une livraison (autorisé=%s, %s) -> %o', async (allow, choice, body) => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(null));

    await decideApproval(SLUG, 100, 9, allow, false, null, choice);

    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.DECIDE(SLUG, 100, 9), body);
  });

  it.each([['json'], ['md']] as const)('télécharge le dossier de preuve en %s, comme fichier', async (format) => {
    const blob = new Blob(['{}']);
    vi.mocked(apiClient.get).mockResolvedValue({ data: blob });

    await downloadEvidence(SLUG, 100, format);

    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.EVIDENCE(SLUG, 100), { params: { format }, responseType: 'blob', silentError: true });
    expect(saveBlob).toHaveBeenCalledWith(blob, `evidence-run-100.${format}`);
  });

  it('GET le dossier de preuve en JSON, pour la vue du travail', async () => {
    const evidence = { format: 'taskforce-evidence/1', events: [], root: 'h1' };
    vi.mocked(apiClient.get).mockResolvedValue({ data: evidence });

    await expect(getEvidence(SLUG, 100)).resolves.toEqual(evidence);

    expect(apiClient.get).toHaveBeenCalledWith(DELIVERY_ROUTES.EVIDENCE(SLUG, 100), { params: { format: 'json' }, silentError: true });
  });

  it('GET les clés qui scellent les dossiers de l\'instance, pour vérifier un sceau dans l\'app (R161 B1)', async () => {
    const keys = { current: { id: 'sha256:aa' }, used: [] };
    vi.mocked(apiClient.get).mockResolvedValue(envelope(keys));

    await expect(getEvidenceKeys(SLUG)).resolves.toEqual(keys);

    expect(apiClient.get).toHaveBeenCalledWith('/api/workspaces/acme/delivery/evidence/key', { silentError: true });
  });

  it('GET où mène le lien du témoin, qui ne nomme ni l\'espace ni la mission (R159, second tour de #551, M-b)', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(envelope({ workspace: 'acme', runId: 42 }));

    await expect(getEvidenceLink('0123456789abcdef0123456789abcdef')).resolves.toEqual({ workspace: 'acme', runId: 42 });

    expect(apiClient.get).toHaveBeenCalledWith('/api/evidence/links/0123456789abcdef0123456789abcdef', { silentError: true });
  });

  it('GET les agents pour un projet donné', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(envelope([]));

    await getDeliveryProviders(SLUG, 12);

    expect(apiClient.get).toHaveBeenCalledWith('/api/workspaces/acme/delivery/providers?projectId=12');
    expect(DELIVERY_ROUTES.PROVIDERS(SLUG)).toBe('/api/workspaces/acme/delivery/providers');
  });
});

describe('delivery-service : les gestes de la carte de résultat (R78)', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['  The date test is flaky  ', { reason: 'The date test is flaky' }],
    ['   ', {}],
  ])('applyRun : la raison de passer outre des tests en échec %j part sans ses blancs (R87)', async (reason, body) => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(null));

    await applyRun(SLUG, 100, reason);

    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.APPLY(SLUG, 100), body);
  });

  it('applyRun et discardRun : POST sur la mission', async () => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(null));

    await applyRun(SLUG, 100);
    await discardRun(SLUG, 100);

    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.APPLY(SLUG, 100), {});
    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.DISCARD(SLUG, 100), {});
    expect(DELIVERY_ROUTES.APPLY(SLUG, 100)).toBe('/api/workspaces/acme/delivery/runs/100/apply');
  });

  it('markRunDone : POST sur la mission qui n\'a rien changé', async () => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(null));

    await markRunDone(SLUG, 100);

    expect(apiClient.post).toHaveBeenCalledWith('/api/workspaces/acme/delivery/runs/100/done', {});
  });

  it('discardRun et markRunDone : la raison du geste part sans ses blancs, rien sans elle (TF-J2-7)', async () => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(null));

    await discardRun(SLUG, 100, '  Wrong approach  ');
    await markRunDone(SLUG, 100, 'Already fixed');
    await discardRun(SLUG, 101, '   ');

    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.DISCARD(SLUG, 100), { reason: 'Wrong approach' });
    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.DONE(SLUG, 100), { reason: 'Already fixed' });
    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.DISCARD(SLUG, 101), {});
  });

  it.each([
    ['  Keep the Privacy link  ', { note: 'Keep the Privacy link' }],
    ['   ', {}],
  ])('retryRun : la remarque %j part sans ses blancs, la nouvelle mission revient', async (note, body) => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope({ id: 101, status: 'QUEUED' }));

    const next = await retryRun(SLUG, 100, note);

    expect(apiClient.post).toHaveBeenCalledWith(DELIVERY_ROUTES.RETRY(SLUG, 100), body);
    expect(next).toEqual({ id: 101, status: 'QUEUED' });
  });
});
