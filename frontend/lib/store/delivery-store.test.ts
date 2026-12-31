import { act } from '@testing-library/react';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REVERT_POLL_MS, useDeliveryStore } from './delivery-store';
import type { DeliveryProvider, DeliveryRun, MissionChanges, MissionEvidence, ProjectRun, ProjectRunsPage } from '../api/delivery-service';
import * as svc from '../api/delivery-service';

vi.mock('../api/delivery-service', () => ({
  getDeliveryProviders: vi.fn(),
  getIssueRun: vi.fn(),
  listWorkspaceRuns: vi.fn(),
  listOpenApprovals: vi.fn(),
  delegateIssue: vi.fn(),
  getRunnerStatus: vi.fn(),
  provisionRunner: vi.fn(),
  getRunActivity: vi.fn(),
  decideApproval: vi.fn(),
  downloadEvidence: vi.fn(),
  getEvidence: vi.fn(),
  getEvidenceKeys: vi.fn(),
  getEvidenceLink: vi.fn(),
  applyRun: vi.fn(),
  discardRun: vi.fn(),
  markRunDone: vi.fn(),
  retryRun: vi.fn(),
  getMissionChanges: vi.fn(),
  getMissionFileDiff: vi.fn(),
  revertMissionFile: vi.fn(),
  askForChanges: vi.fn(),
  sendCorrection: vi.fn(),
  stopRun: vi.fn(),
  listProjectRuns: vi.fn(),
  getProjectRun: vi.fn(),
}));

function makeRun(overrides: Partial<DeliveryRun> = {}): DeliveryRun {
  return {
    id: 1, issueId: 5, issueKey: 'WEB-5', issueTitle: 'Fix the footer', projectId: 12, projectName: 'Website',
    providerKey: 'claude-code', model: 'claude-sonnet-5', status: 'QUEUED',
    summary: null, resultUrl: null, error: null, startedById: 7, createdAt: null, updatedAt: null,
    ...overrides,
  };
}

const PROVIDERS: DeliveryProvider[] = [
  { key: 'claude-code', displayName: 'Claude Code', logoKey: 'anthropic', available: true, models: ['claude-sonnet-5'], ready: true, reason: null },
];

describe('delivery-store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => useDeliveryStore.setState({ providers: [], projectProviders: {}, providersLoading: false, runs: {}, workspaceRuns: [], openApprovals: [], runner: null, activity: {} }));
    vi.mocked(svc.listOpenApprovals).mockResolvedValue([]);
  });

  // ---- les changements d'une mission (R139, R140) ----

  const changes = { mode: 'repo', live: false, added: 1, removed: 0, more: 0, files: [], canRevert: true, canComment: true, canCorrect: false, blockedReason: null, correction: null } as const;
  const refused = () => new AxiosError('Refused', 'ERR', undefined, undefined, {
    status: 400, data: { message: 'Refused by the server' }, statusText: '', headers: {}, config: {} as InternalAxiosRequestConfig,
  } as AxiosResponse);

  describe('changes', () => {
    beforeEach(() => act(() => useDeliveryStore.setState({ missionChanges: {}, fileDiffs: {}, changeComments: {}, changeErrors: {}, missionRereads: {}, evidence: {} })));

    it('fetchMissionChanges keeps the list; a failure keeps the one before and returns null', async () => {
      vi.mocked(svc.getMissionChanges).mockResolvedValue({ ...changes });
      await expect(useDeliveryStore.getState().fetchMissionChanges('acme', 1)).resolves.toMatchObject({ mode: 'repo' });
      vi.mocked(svc.getMissionChanges).mockRejectedValue(new Error('down'));
      await expect(useDeliveryStore.getState().fetchMissionChanges('acme', 1)).resolves.toBeNull();
      expect(useDeliveryStore.getState().missionChanges[1]?.mode).toBe('repo');
      expect(useDeliveryStore.getState().missionChangesFailed[1]).toBe(true);
      vi.mocked(svc.getMissionChanges).mockResolvedValue({ ...changes });
      await useDeliveryStore.getState().fetchMissionChanges('acme', 1);
      expect(useDeliveryStore.getState().missionChangesFailed[1]).toBe(false);
    });

    it('fetchFileDiff keeps the diff by file; a failure says so with null', async () => {
      const diff = { path: 'a.txt', format: 'diff', body: '@@', binary: false, truncated: false, withheld: false, revision: 'r1' } as const;
      vi.mocked(svc.getMissionFileDiff).mockResolvedValue({ ...diff });
      await useDeliveryStore.getState().fetchFileDiff('acme', 1, 'a.txt');
      expect(useDeliveryStore.getState().fileDiffs[1]?.['a.txt']?.body).toBe('@@');
      vi.mocked(svc.getMissionFileDiff).mockRejectedValue(new Error('down'));
      await expect(useDeliveryStore.getState().fetchFileDiff('acme', 1, 'b.txt')).resolves.toBeNull();
      expect(useDeliveryStore.getState().fileDiffs[1]?.['b.txt']).toBeNull();
      expect(useDeliveryStore.getState().fileDiffs[1]?.['a.txt']?.body).toBe('@@');
    });

    it('revertFile rereads the list; a refusal is kept on the file and returns false, and a later success clears it', async () => {
      vi.mocked(svc.revertMissionFile).mockRejectedValueOnce(refused());
      await expect(useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt')).resolves.toBe(false);
      expect(useDeliveryStore.getState().changeErrors[1]?.['a.txt']).toBeTruthy();
      vi.mocked(svc.revertMissionFile).mockResolvedValue(undefined);
      vi.mocked(svc.getMissionChanges).mockResolvedValue({ ...changes });
      await expect(useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt')).resolves.toBe(true);
      expect(useDeliveryStore.getState().changeErrors[1]?.['a.txt']).toBeUndefined();
      expect(svc.getMissionChanges).toHaveBeenCalled();
    });

    it('un fichier remis : la carte attend dès le geste, puis la mission, son dossier et ses fichiers se relisent', async () => {
      const ran = { command: 'npm test', ran: true, passed: true, passedCount: 7, total: 7 };
      act(() => useDeliveryStore.setState({
        runs: { 5: makeRun({ status: 'DONE', tests: ran }) }, workspaceRuns: [makeRun({ status: 'DONE', tests: ran })],
        evidence: { 1: { events: [] } as unknown as MissionEvidence },
      }));
      let seen: string | undefined;
      vi.mocked(svc.revertMissionFile).mockImplementation(async () => { seen = useDeliveryStore.getState().missionRereads[1]; });
      vi.mocked(svc.getIssueRun).mockResolvedValue(makeRun({ status: 'DONE', tests: { ...ran, stale: true } }));
      vi.mocked(svc.getMissionChanges).mockResolvedValue({ ...changes });
      vi.mocked(svc.getEvidence).mockResolvedValue({ events: [{ seq: 1 }] } as unknown as MissionEvidence);

      await expect(useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt')).resolves.toBe(true);

      expect(seen).toBe('reverting');
      expect(svc.getIssueRun).toHaveBeenCalledWith('acme', 5);
      expect(svc.getEvidence).toHaveBeenCalledWith('acme', 1);
      const state = useDeliveryStore.getState();
      expect(state.runs[5]?.tests?.stale).toBe(true);
      expect(state.workspaceRuns[0]?.tests?.stale).toBe(true);
      expect(state.evidence[1]?.events).toHaveLength(1);
      expect(state.missionRereads[1]).toBeUndefined();
    });

    it('la mission qui ne se relit pas après un retour : la carte le sait, jamais l\'ancien état donné pour à jour', async () => {
      vi.mocked(svc.revertMissionFile).mockResolvedValue(undefined);
      vi.mocked(svc.getIssueRun).mockRejectedValue(new Error('down'));
      vi.mocked(svc.getMissionChanges).mockResolvedValue({ ...changes });

      await expect(useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt')).resolves.toBe(true);
      expect(useDeliveryStore.getState().missionRereads[1]).toBe('unread');

      vi.mocked(svc.getIssueRun).mockResolvedValue(makeRun({ status: 'DONE' }));
      await expect(useDeliveryStore.getState().rereadMission('acme', 5, 1)).resolves.toBe(true);
      expect(useDeliveryStore.getState().missionRereads[1]).toBeUndefined();
    });

    it('un dossier lu avant qui ne se relit plus : la relecture a échoué', async () => {
      act(() => useDeliveryStore.setState({ evidence: { 1: { events: [] } as unknown as MissionEvidence } }));
      vi.mocked(svc.getIssueRun).mockResolvedValue(makeRun({ status: 'DONE' }));
      vi.mocked(svc.getMissionChanges).mockResolvedValue({ ...changes });
      vi.mocked(svc.getEvidence).mockRejectedValue(new Error('down'));

      await expect(useDeliveryStore.getState().rereadMission('acme', 5, 1)).resolves.toBe(false);
      expect(useDeliveryStore.getState().missionRereads[1]).toBe('unread');
    });

    it('un retour qui échoue relit aussi la mission : la réponse a pu se perdre après le changement', async () => {
      vi.mocked(svc.revertMissionFile).mockRejectedValueOnce(new AxiosError('Network Error'));
      vi.mocked(svc.getIssueRun).mockResolvedValue(makeRun({ status: 'DONE' }));
      vi.mocked(svc.getMissionChanges).mockResolvedValue({ ...changes });

      await expect(useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt')).resolves.toBe(false);
      expect(svc.getIssueRun).toHaveBeenCalledWith('acme', 5);
      expect(useDeliveryStore.getState().missionRereads[1]).toBeUndefined();
    });

    it('a failure without a reason from the server is kept empty: the screen says what to do in its own words (R133)', async () => {
      vi.mocked(svc.revertMissionFile).mockRejectedValueOnce(new AxiosError('Network Error'));
      await useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt');
      expect(useDeliveryStore.getState().changeErrors[1]?.['a.txt']).toBe('');
      const internal = new AxiosError('Failed', 'ERR', undefined, undefined, {
        status: 500, data: { message: 'An unexpected error occurred' }, statusText: '', headers: {}, config: {} as InternalAxiosRequestConfig,
      } as AxiosResponse);
      vi.mocked(svc.sendCorrection).mockRejectedValueOnce(internal);
      await useDeliveryStore.getState().sendCorrection('acme', 1, 'x');
      expect(useDeliveryStore.getState().changeErrors[1]?.['']).toBe('');
    });

    it('comments are added and removed one by one, by mission', () => {
      const { addChangeComment } = useDeliveryStore.getState();
      act(() => addChangeComment(1, { path: 'a.txt', line: 2, side: 'new', text: 'one' }));
      act(() => addChangeComment(1, { path: 'a.txt', line: 3, side: 'old', text: 'two' }));
      act(() => addChangeComment(2, { path: 'b.txt', line: 1, side: 'new', text: 'other mission' }));
      const [first] = useDeliveryStore.getState().changeComments[1] ?? [];
      act(() => useDeliveryStore.getState().removeChangeComment(1, first?.id ?? ''));
      expect(useDeliveryStore.getState().changeComments[1]?.map((c) => c.text)).toEqual(['two']);
      expect(useDeliveryStore.getState().changeComments[2]).toHaveLength(1);
    });

    it('askForChanges sends the comments without their ids, forgets them, and keeps the new mission', async () => {
      const next = makeRun({ id: 2, issueId: 5, status: 'QUEUED' });
      vi.mocked(svc.askForChanges).mockResolvedValue(next);
      act(() => useDeliveryStore.setState({ workspaceRuns: [makeRun({ id: 1 })] }));
      act(() => useDeliveryStore.getState().addChangeComment(1, { path: 'a.txt', line: 2, side: 'new', text: 'one' }));

      await expect(useDeliveryStore.getState().askForChanges('acme', 5, 1)).resolves.toEqual(next);

      expect(svc.askForChanges).toHaveBeenCalledWith('acme', 1, [{ path: 'a.txt', line: 2, side: 'new', text: 'one' }]);
      const state = useDeliveryStore.getState();
      expect(state.changeComments[1]).toBeUndefined();
      expect(state.runs[5]).toEqual(next);
      expect(state.workspaceRuns.map((r) => [r.id, r.outcome])).toEqual([[2, undefined], [1, 'FOLLOWED_UP']]);
    });

    it('askForChanges with no comment does nothing', async () => {
      await expect(useDeliveryStore.getState().askForChanges('acme', 5, 1)).resolves.toBeNull();
      expect(svc.askForChanges).not.toHaveBeenCalled();
    });

    it('askForChanges refused: the comments stay, the reason is kept', async () => {
      vi.mocked(svc.askForChanges).mockRejectedValue(refused());
      act(() => useDeliveryStore.getState().addChangeComment(1, { path: 'a.txt', line: 2, side: 'new', text: 'one' }));
      await expect(useDeliveryStore.getState().askForChanges('acme', 5, 1)).resolves.toBeNull();
      const state = useDeliveryStore.getState();
      expect(state.changeComments[1]).toHaveLength(1);
      expect(state.changeErrors[1]?.['']).toBeTruthy();
    });

    it('sendCorrection rereads the list; a refusal is kept', async () => {
      vi.mocked(svc.sendCorrection).mockResolvedValueOnce(undefined);
      vi.mocked(svc.getMissionChanges).mockResolvedValue({ ...changes });
      await expect(useDeliveryStore.getState().sendCorrection('acme', 1, 'use tabs')).resolves.toBe(true);
      expect(svc.sendCorrection).toHaveBeenCalledWith('acme', 1, 'use tabs');
      vi.mocked(svc.sendCorrection).mockRejectedValueOnce(refused());
      await expect(useDeliveryStore.getState().sendCorrection('acme', 1, 'x')).resolves.toBe(false);
      expect(useDeliveryStore.getState().changeErrors[1]?.['']).toBeTruthy();
    });
  });

  // ---- un fichier remis : le serveur n'enregistre que l'ordre, le runner le fait ensuite ----

  describe('un fichier remis comme avant, en deux temps', () => {
    const ran = { command: 'npm test', ran: true, passed: true, passedCount: 7, total: 7 };
    const file = (path: string, reverting: boolean, error: string | null = null) => ({
      path, status: 'modified' as const, added: 1, removed: 0, binary: false, truncated: false, withheld: false, revision: 'r1',
      reverting, error, updatedAt: null,
    });
    const listed = (...files: ReturnType<typeof file>[]): MissionChanges => ({ ...changes, files });
    /** Le faux serveur : chaque lecture des fichiers rend la suivante de la liste, puis la dernière. */
    const server = (...reads: (MissionChanges | Error)[]) => {
      let n = 0;
      vi.mocked(svc.getMissionChanges).mockImplementation(async () => {
        const next = reads[Math.min(n++, reads.length - 1)];
        if (next instanceof Error) throw next;
        return next as MissionChanges;
      });
      return () => n;
    };
    const rereads = () => useDeliveryStore.getState().missionRereads[1];

    beforeEach(() => {
      vi.useFakeTimers();
      act(() => useDeliveryStore.setState({
        missionChanges: {}, changeErrors: {}, missionRereads: {}, evidence: { 1: { events: [] } as unknown as MissionEvidence },
        runs: { 5: makeRun({ status: 'DONE', tests: ran }) }, workspaceRuns: [makeRun({ status: 'DONE', tests: ran })],
      }));
      vi.mocked(svc.revertMissionFile).mockResolvedValue(undefined);
      vi.mocked(svc.getIssueRun).mockResolvedValue(makeRun({ status: 'DONE', tests: { ...ran, stale: true } }));
      vi.mocked(svc.getEvidence).mockResolvedValue({ events: [{ seq: 1 }] } as unknown as MissionEvidence);
    });
    afterEach(() => { vi.useRealTimers(); });

    it('le POST rend la main avant le runner : la carte attend tant que le fichier revient, puis la mission se relit une fois', async () => {
      server(listed(file('a.txt', true)), listed(file('a.txt', true)), listed());
      const pending = useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt');

      await vi.advanceTimersByTimeAsync(0);
      expect(rereads()).toBe('reverting');
      expect(svc.getIssueRun).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS);
      expect(rereads()).toBe('reverting');
      expect(svc.getIssueRun).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS);

      await expect(pending).resolves.toBe(true);
      expect(svc.getIssueRun).toHaveBeenCalledTimes(1);
      expect(svc.getEvidence).toHaveBeenCalledTimes(1);
      const state = useDeliveryStore.getState();
      expect(state.runs[5]?.tests?.stale).toBe(true);
      expect(state.workspaceRuns[0]?.tests?.stale).toBe(true);
      expect(state.evidence[1]?.events).toHaveLength(1);
      expect(rereads()).toBeUndefined();
    });

    it('deux fichiers remis coup sur coup : une seule boucle, la carte ne se libère qu\'après le second', async () => {
      server(listed(file('a.txt', true)), listed(file('a.txt', false), file('b.txt', true)), listed(file('b.txt', true)), listed());
      const first = useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt');
      await vi.advanceTimersByTimeAsync(0);
      const second = useDeliveryStore.getState().revertFile('acme', 5, 1, 'b.txt');
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS);
      expect(rereads()).toBe('reverting');
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS * 3);

      await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
      expect(svc.getIssueRun).toHaveBeenCalledTimes(1);
      expect(rereads()).toBeUndefined();
    });

    it('un second ordre donné pendant la relecture finale relance le suivi, jamais une carte libérée trop tôt', async () => {
      let release: () => void = () => {};
      vi.mocked(svc.revertMissionFile).mockResolvedValueOnce(undefined)
        .mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
      server(listed(), listed(), listed(file('b.txt', true)), listed());
      const first = useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt');
      const second = useDeliveryStore.getState().revertFile('acme', 5, 1, 'b.txt');
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS);
      // Le serveur n'a pas encore répondu au second ordre : la carte l'attend.
      expect(rereads()).toBe('reverting');
      release();
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS * 3);

      await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
      expect(rereads()).toBeUndefined();
    });

    it('un ordre refusé par le runner, ou expiré faute de runner : la carte se libère, sur un état vrai', async () => {
      vi.mocked(svc.getIssueRun).mockResolvedValue(makeRun({ status: 'DONE', tests: ran }));
      server(listed(file('a.txt', true)), listed(file('a.txt', true)), listed(file('a.txt', false, 'The runner is off.')));
      const pending = useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt');
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS * 3);

      await expect(pending).resolves.toBe(true);
      expect(useDeliveryStore.getState().missionChanges[1]?.files[0]?.error).toBe('The runner is off.');
      expect(useDeliveryStore.getState().runs[5]?.tests?.stale).toBeUndefined();
      expect(rereads()).toBeUndefined();
    });

    it('des fichiers qui ne se lisent plus : la mission se relit quand même, et la carte dit qu\'elle n\'a pas pu', async () => {
      vi.mocked(svc.getIssueRun).mockRejectedValue(new Error('down'));
      server(listed(file('a.txt', true)), new Error('down'));
      const pending = useDeliveryStore.getState().revertFile('acme', 5, 1, 'a.txt');
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS * 5);

      await expect(pending).resolves.toBe(true);
      expect(rereads()).toBe('unread');

      // « Read it again » : le fichier revient encore, la carte le suit jusqu'au bout.
      vi.mocked(svc.getIssueRun).mockResolvedValue(makeRun({ status: 'DONE', tests: { ...ran, stale: true } }));
      server(listed(file('a.txt', true)), listed(file('a.txt', true)), listed());
      const again = useDeliveryStore.getState().rereadMission('acme', 5, 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(rereads()).toBe('reverting');
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS * 3);
      await expect(again).resolves.toBe(true);
      expect(rereads()).toBeUndefined();
    });

    it('une carte montée pendant un ordre le sait par le magasin ; sans ordre, elle ne relit rien', async () => {
      server(listed());
      await useDeliveryStore.getState().watchMission('acme', 5, 1);
      expect(svc.getIssueRun).not.toHaveBeenCalled();
      expect(rereads()).toBeUndefined();

      server(listed(file('a.txt', true)), listed(file('a.txt', true)), listed());
      const watching = useDeliveryStore.getState().watchMission('acme', 5, 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(rereads()).toBe('reverting');
      // Une seconde carte sur la même mission ne lance pas une seconde boucle.
      await useDeliveryStore.getState().watchMission('acme', 5, 1);
      await vi.advanceTimersByTimeAsync(REVERT_POLL_MS * 2);
      await watching;
      expect(svc.getIssueRun).toHaveBeenCalledTimes(1);
      expect(rereads()).toBeUndefined();
    });
  });

  // ---- ce qui attend la personne (R128) ----

  const open = (runId: number, requests: number) => ({ runId, issueId: runId * 10, issueKey: `WEB-${runId}`, issueTitle: 'Fix', projectId: 12, requests });

  it('fetchOpenApprovals reads what waits for the person; a failure keeps the list and returns null', async () => {
    vi.mocked(svc.listOpenApprovals).mockResolvedValueOnce([open(1, 2)]);
    await act(async () => { await useDeliveryStore.getState().fetchOpenApprovals('acme'); });
    expect(svc.listOpenApprovals).toHaveBeenCalledWith('acme');
    expect(useDeliveryStore.getState().openApprovals).toEqual([open(1, 2)]);

    vi.mocked(svc.listOpenApprovals).mockRejectedValueOnce(new Error('down'));
    let res: unknown = 'unset';
    await act(async () => { res = await useDeliveryStore.getState().fetchOpenApprovals('acme'); });
    expect(res).toBeNull();
    expect(useDeliveryStore.getState().openApprovals).toEqual([open(1, 2)]);
  });

  it('answering a request lowers the number at once, before the server is read again', async () => {
    act(() => useDeliveryStore.setState({ openApprovals: [open(100, 2), open(101, 1)] }));
    vi.mocked(svc.decideApproval).mockResolvedValue(undefined);
    vi.mocked(svc.getRunActivity).mockResolvedValue({ events: [], approvals: [] });
    let during: number[] = [];
    vi.mocked(svc.listOpenApprovals).mockImplementationOnce(async () => {
      during = useDeliveryStore.getState().openApprovals.map((row) => row.requests);
      return [open(100, 1), open(101, 1)];
    });

    await act(async () => { await useDeliveryStore.getState().decideApproval('acme', 100, 9, true); });

    expect(during).toEqual([1, 1]);
    expect(useDeliveryStore.getState().openApprovals).toEqual([open(100, 1), open(101, 1)]);
  });

  it('the last request of a mission takes its line away', async () => {
    act(() => useDeliveryStore.setState({ openApprovals: [open(100, 1)] }));
    vi.mocked(svc.decideApproval).mockResolvedValue(undefined);
    vi.mocked(svc.getRunActivity).mockResolvedValue({ events: [], approvals: [] });
    let during: unknown[] = [];
    vi.mocked(svc.listOpenApprovals).mockImplementationOnce(async () => {
      during = useDeliveryStore.getState().openApprovals;
      return [];
    });

    await act(async () => { await useDeliveryStore.getState().decideApproval('acme', 100, 9, false); });

    expect(during).toEqual([]);
  });

  it('a refused answer reads the truth again: the request had already closed', async () => {
    act(() => useDeliveryStore.setState({ openApprovals: [open(100, 1)] }));
    vi.mocked(svc.decideApproval).mockRejectedValue(new Error('expired'));
    vi.mocked(svc.listOpenApprovals).mockResolvedValueOnce([]);

    let ok = true;
    await act(async () => { ok = await useDeliveryStore.getState().decideApproval('acme', 100, 9, true); });

    expect(ok).toBe(false);
    expect(useDeliveryStore.getState().openApprovals).toEqual([]);
  });

  it('fetchProviders loads the providers', async () => {
    vi.mocked(svc.getDeliveryProviders).mockResolvedValue(PROVIDERS);
    let res: DeliveryProvider[] = [];
    await act(async () => { res = await useDeliveryStore.getState().fetchProviders('acme'); });
    expect(res).toEqual(PROVIDERS);
    expect(useDeliveryStore.getState().providers).toEqual(PROVIDERS);
    expect(useDeliveryStore.getState().providersLoading).toBe(false);
  });

  it('fetchProviders returns [] on failure', async () => {
    vi.mocked(svc.getDeliveryProviders).mockRejectedValue(new Error('x'));
    let res: DeliveryProvider[] = PROVIDERS;
    await act(async () => { res = await useDeliveryStore.getState().fetchProviders('acme'); });
    expect(res).toEqual([]);
    expect(useDeliveryStore.getState().providersLoading).toBe(false);
  });

  it('fetchRun stores the run by issueId', async () => {
    const run = makeRun({ status: 'DONE', summary: 'ok', resultUrl: 'http://x' });
    vi.mocked(svc.getIssueRun).mockResolvedValue(run);
    await act(async () => { await useDeliveryStore.getState().fetchRun('acme', 5); });
    expect(useDeliveryStore.getState().runs[5]).toEqual(run);
  });

  it('fetchRun returns null on failure', async () => {
    vi.mocked(svc.getIssueRun).mockRejectedValue(new Error('x'));
    let res: DeliveryRun | null = makeRun();
    await act(async () => { res = await useDeliveryStore.getState().fetchRun('acme', 5); });
    expect(res).toBeNull();
  });

  it('fetchWorkspaceRuns loads the workspace runs', async () => {
    const runs = [makeRun({ id: 1, issueId: 5 }), makeRun({ id: 2, issueId: 8, status: 'RUNNING' })];
    vi.mocked(svc.listWorkspaceRuns).mockResolvedValue(runs);
    let res: DeliveryRun[] = [];
    await act(async () => { res = await useDeliveryStore.getState().fetchWorkspaceRuns('acme'); });
    expect(res).toEqual(runs);
    expect(useDeliveryStore.getState().workspaceRuns).toEqual(runs);
    expect(svc.listWorkspaceRuns).toHaveBeenCalledWith('acme');
  });

  it('fetchWorkspaceRuns returns [] on failure', async () => {
    vi.mocked(svc.listWorkspaceRuns).mockRejectedValue(new Error('x'));
    let res: DeliveryRun[] = [makeRun()];
    await act(async () => { res = await useDeliveryStore.getState().fetchWorkspaceRuns('acme'); });
    expect(res).toEqual([]);
  });

  it('delegate stores the new run', async () => {
    const run = makeRun({ id: 2, status: 'QUEUED' });
    vi.mocked(svc.delegateIssue).mockResolvedValue(run);
    let res: DeliveryRun | null = null;
    await act(async () => { res = await useDeliveryStore.getState().delegate('acme', 5, 'claude-code'); });
    expect(res).toEqual(run);
    expect(useDeliveryStore.getState().runs[5]).toEqual(run);
    expect(svc.delegateIssue).toHaveBeenCalledWith('acme', 5, 'claude-code', undefined);
  });

  it('delegate returns null on failure', async () => {
    vi.mocked(svc.delegateIssue).mockRejectedValue(new Error('x'));
    let res: DeliveryRun | null = makeRun();
    await act(async () => { res = await useDeliveryStore.getState().delegate('acme', 5, 'claude-code'); });
    expect(res).toBeNull();
  });

  it('fetchRunner stores the runner status', async () => {
    const status = { exists: true, clientId: 'tf-runner-u29', ownerEmail: 'pierre@example.com' };
    vi.mocked(svc.getRunnerStatus).mockResolvedValue(status);
    let res: unknown;
    await act(async () => { res = await useDeliveryStore.getState().fetchRunner(); });
    expect(res).toEqual(status);
    expect(useDeliveryStore.getState().runner).toEqual(status);
  });

  it('fetchRunner returns null on failure', async () => {
    vi.mocked(svc.getRunnerStatus).mockRejectedValue(new Error('x'));
    let res: unknown = 'unset';
    await act(async () => { res = await useDeliveryStore.getState().fetchRunner(); });
    expect(res).toBeNull();
    expect(useDeliveryStore.getState().runner).toBeNull();
  });

  it('provisionRunner returns the credentials but never keeps the secret in the store', async () => {
    const creds = { clientId: 'tf-runner-u29', clientSecret: 's3cr3t', ownerEmail: 'pierre@example.com' };
    vi.mocked(svc.provisionRunner).mockResolvedValue(creds);
    let res: unknown;
    await act(async () => { res = await useDeliveryStore.getState().provisionRunner(); });
    expect(res).toEqual(creds);
    expect(useDeliveryStore.getState().runner).toEqual({ exists: true, clientId: 'tf-runner-u29', ownerEmail: 'pierre@example.com' });
    expect(JSON.stringify(useDeliveryStore.getState())).not.toContain('s3cr3t');
  });

  it('provisionRunner returns null on failure', async () => {
    vi.mocked(svc.provisionRunner).mockRejectedValue(new Error('x'));
    let res: unknown = 'unset';
    await act(async () => { res = await useDeliveryStore.getState().provisionRunner(); });
    expect(res).toBeNull();
  });

  // ---- activité d'un run (lot 5) ----

  const approval = (status: 'PENDING' | 'ALLOWED', canDecide = true) => ({
    id: 9, tool: 'Bash', summary: 'npm install lodash', status, createdAt: null, expiresAt: null, decidedAt: null,
    decidedBy: null, canDecide,
  });
  const event = (seq: number) => ({ seq, kind: 'tool' as const, tool: 'Bash', text: `step ${seq}`, at: null });

  it('fetchActivity reads after the last known event and appends without duplicates', async () => {
    vi.mocked(svc.getRunActivity)
      .mockResolvedValueOnce({ events: [event(1), event(2)], approvals: [approval('PENDING')] })
      .mockResolvedValueOnce({ events: [event(2), event(3)], approvals: [approval('ALLOWED', false)] });

    await act(async () => { await useDeliveryStore.getState().fetchActivity('acme', 100); });
    await act(async () => { await useDeliveryStore.getState().fetchActivity('acme', 100); });

    expect(svc.getRunActivity).toHaveBeenNthCalledWith(1, 'acme', 100, 0);
    expect(svc.getRunActivity).toHaveBeenNthCalledWith(2, 'acme', 100, 2);
    const activity = useDeliveryStore.getState().activity[100];
    expect(activity?.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(activity?.approvals[0]?.status).toBe('ALLOWED');
  });

  it('fetchActivity returns null on failure and keeps what it had', async () => {
    act(() => useDeliveryStore.setState({ activity: { 100: { events: [event(1)], approvals: [] } } }));
    vi.mocked(svc.getRunActivity).mockRejectedValue(new Error('x'));
    let res: unknown = 'unset';
    await act(async () => { res = await useDeliveryStore.getState().fetchActivity('acme', 100); });
    expect(res).toBeNull();
    expect(useDeliveryStore.getState().activity[100]?.events).toHaveLength(1);
  });

  it('decideApproval sends the decision then refreshes the activity', async () => {
    vi.mocked(svc.decideApproval).mockResolvedValue(undefined);
    vi.mocked(svc.getRunActivity).mockResolvedValue({ events: [], approvals: [approval('ALLOWED', false)] });
    let ok = false;
    await act(async () => { ok = await useDeliveryStore.getState().decideApproval('acme', 100, 9, true); });
    expect(ok).toBe(true);
    expect(svc.decideApproval).toHaveBeenCalledWith('acme', 100, 9, true, false, null, null);
    expect(useDeliveryStore.getState().activity[100]?.approvals[0]?.status).toBe('ALLOWED');
  });

  // Le workflow décide depuis un nœud (séance n°25) : la raison facultative part avec la décision, au dossier.
  it('decideApproval sends the reason of the decision when the person gives one', async () => {
    vi.mocked(svc.decideApproval).mockResolvedValue(undefined);
    vi.mocked(svc.getRunActivity).mockResolvedValue({ events: [], approvals: [] });
    await act(async () => { await useDeliveryStore.getState().decideApproval('acme', 100, 9, false, false, 'Not on Friday'); });
    expect(svc.decideApproval).toHaveBeenCalledWith('acme', 100, 9, false, false, 'Not on Friday', null);
  });

  // B2 : ce que la personne accorde d'une livraison part avec la décision.
  it('decideApproval sends the choice of a delivery', async () => {
    vi.mocked(svc.decideApproval).mockResolvedValue(undefined);
    vi.mocked(svc.getRunActivity).mockResolvedValue({ events: [], approvals: [] });
    await act(async () => { await useDeliveryStore.getState().decideApproval('acme', 100, 9, true, false, null, 'PUSH_ONLY'); });
    expect(svc.decideApproval).toHaveBeenCalledWith('acme', 100, 9, true, false, null, 'PUSH_ONLY');
  });

  it.each([[true, undefined], [false, new Error('404')]] as const)('downloadEvidence -> %s', async (expected, failure) => {
    if (failure) vi.mocked(svc.downloadEvidence).mockRejectedValue(failure);
    else vi.mocked(svc.downloadEvidence).mockResolvedValue(undefined);
    let ok: boolean | null = null;
    await act(async () => { ok = await useDeliveryStore.getState().downloadEvidence('acme', 100, 'md'); });
    expect(ok).toBe(expected);
    expect(svc.downloadEvidence).toHaveBeenCalledWith('acme', 100, 'md');
  });

  // La vue du travail lit le dossier de preuve pendant qu'il se construit (R95, point 3).
  it('fetchEvidence keeps the record of a run, null while it has none, the last read on another error', async () => {
    const evidence = { format: 'taskforce-evidence/1', events: [], root: 'h1' };
    const missing = new AxiosError('Not found', 'ERR_BAD_REQUEST', {} as InternalAxiosRequestConfig, undefined,
      { status: 404, data: {}, headers: {}, statusText: '', config: {} } as AxiosResponse);
    vi.mocked(svc.getEvidence).mockResolvedValueOnce(evidence).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(missing);
    let read: unknown = undefined;

    await act(async () => { read = await useDeliveryStore.getState().fetchEvidence('acme', 100); });
    expect(read).toEqual(evidence);
    expect(useDeliveryStore.getState().evidence[100]).toEqual(evidence);
    await act(async () => { read = await useDeliveryStore.getState().fetchEvidence('acme', 100); });
    expect(read).toBeNull();
    expect(useDeliveryStore.getState().evidence[100]).toEqual(evidence);
    await act(async () => { read = await useDeliveryStore.getState().fetchEvidence('acme', 100); });
    expect(useDeliveryStore.getState().evidence[100]).toBeNull();
    expect(svc.getEvidence).toHaveBeenCalledWith('acme', 100);
  });

  // La page de vérification (R159 P2) : qui ne peut pas lire le dossier lit le même message que s'il n'existait pas.
  it('fetchEvidence reads a 403 like a 404: no record to show, and nothing that says which', async () => {
    const denied = new AxiosError('Forbidden', 'ERR_BAD_REQUEST', {} as InternalAxiosRequestConfig, undefined,
      { status: 403, data: {}, headers: {}, statusText: '', config: {} } as AxiosResponse);
    vi.mocked(svc.getEvidence).mockRejectedValueOnce(denied);
    act(() => useDeliveryStore.setState({ evidence: {} }));

    await act(async () => { await useDeliveryStore.getState().fetchEvidence('acme', 101); });

    expect(useDeliveryStore.getState().evidence[101]).toBeNull();
    expect(useDeliveryStore.getState().evidenceLegacy[101]).toBe(false);
  });

  // Un dossier d'avant la 1.18 (R159, second tour de #551, N4) : la personne peut le lire, pas en JSON ; la page le dit.
  it('fetchEvidence marks the refusal of the JSON of a record from before 1.18, which the person can read', async () => {
    const legacy = new AxiosError('Forbidden', 'ERR_BAD_REQUEST', {} as InternalAxiosRequestConfig, undefined,
      { status: 403, data: { message: 'This record was written before TaskForce 1.18 and names people by their email: only an owner or admin of the workspace can export it as JSON.' },
        headers: {}, statusText: '', config: {} } as AxiosResponse);
    vi.mocked(svc.getEvidence).mockRejectedValueOnce(legacy);
    act(() => useDeliveryStore.setState({ evidence: {}, evidenceLegacy: {} }));

    await act(async () => { await useDeliveryStore.getState().fetchEvidence('acme', 102); });

    expect(useDeliveryStore.getState().evidence[102]).toBeNull();
    expect(useDeliveryStore.getState().evidenceLegacy[102]).toBe(true);
  });

  // Le lien du témoin, `/verify/<id>` (R159, second tour de #551, M-b) : où il mène, ou à rien que la personne puisse lire.
  it('fetchEvidenceLink keeps where a link leads, null for a link to nothing readable, nothing on another error', async () => {
    const missing = new AxiosError('Not found', 'ERR_BAD_REQUEST', {} as InternalAxiosRequestConfig, undefined,
      { status: 404, data: {}, headers: {}, statusText: '', config: {} } as AxiosResponse);
    vi.mocked(svc.getEvidenceLink)
      .mockResolvedValueOnce({ workspace: 'acme', runId: 42 })
      .mockRejectedValueOnce(missing)
      .mockRejectedValueOnce(new Error('offline'));
    act(() => useDeliveryStore.setState({ evidenceLinks: {} }));

    await expect(useDeliveryStore.getState().fetchEvidenceLink('a'.repeat(32))).resolves.toEqual({ workspace: 'acme', runId: 42 });
    expect(useDeliveryStore.getState().evidenceLinks['a'.repeat(32)]).toEqual({ workspace: 'acme', runId: 42 });
    await expect(useDeliveryStore.getState().fetchEvidenceLink('b'.repeat(32))).resolves.toBeNull();
    expect(useDeliveryStore.getState().evidenceLinks['b'.repeat(32)]).toBeNull();
    await expect(useDeliveryStore.getState().fetchEvidenceLink('c'.repeat(32))).resolves.toBeNull();
    expect(useDeliveryStore.getState().evidenceLinks).not.toHaveProperty('c'.repeat(32));
    expect(svc.getEvidenceLink).toHaveBeenCalledWith('a'.repeat(32));
  });

  // La page vérifie le sceau face aux clés de l'instance (R161 B1) : la clé du moment et celles qui ont servi.
  it('fetchEvidenceKeys keeps the ids of the keys of the instance, null when it cannot read them', async () => {
    vi.mocked(svc.getEvidenceKeys)
      .mockResolvedValueOnce({ current: { id: 'sha256:aa', custody: 'same-machine', kept: false, publicKey: 'k' }, used: [{ id: 'sha256:bb' }] } as Awaited<ReturnType<typeof svc.getEvidenceKeys>>)
      .mockRejectedValueOnce(new Error('offline'));
    act(() => useDeliveryStore.setState({ evidenceKeys: {} }));

    await expect(useDeliveryStore.getState().fetchEvidenceKeys('acme')).resolves.toEqual(['sha256:aa', 'sha256:bb']);
    expect(useDeliveryStore.getState().evidenceKeys.acme).toEqual(['sha256:aa', 'sha256:bb']);
    await expect(useDeliveryStore.getState().fetchEvidenceKeys('acme')).resolves.toBeNull();
    expect(useDeliveryStore.getState().evidenceKeys.acme).toBeNull();
    expect(svc.getEvidenceKeys).toHaveBeenCalledWith('acme');
  });

  it('decideApproval returns false when the server refuses', async () => {
    vi.mocked(svc.decideApproval).mockRejectedValue(new Error('expired'));
    let ok = true;
    await act(async () => { ok = await useDeliveryStore.getState().decideApproval('acme', 100, 9, false); });
    expect(ok).toBe(false);
    // Sans réponse du serveur (le réseau), aucune phrase : l'écran dit la sienne.
    expect(useDeliveryStore.getState().decisionError).toBe('');
  });

  it('decideApproval keeps the sentence of a refusal, and forgets it once a decision is recorded (m4 of #609)', async () => {
    const said = 'This request has expired: the agent already went on without it.';
    vi.mocked(svc.decideApproval).mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { message: said } } });
    await act(async () => { await useDeliveryStore.getState().decideApproval('acme', 100, 9, true); });
    expect(useDeliveryStore.getState().decisionError).toBe(said);

    vi.mocked(svc.decideApproval).mockResolvedValueOnce(undefined);
    await act(async () => { await useDeliveryStore.getState().decideApproval('acme', 100, 9, true); });
    expect(useDeliveryStore.getState().decisionError).toBeNull();
  });

  // ---- agents par projet (lot 5) ----

  it('fetchProjectProviders keeps the list of each project apart', async () => {
    const notReady = [{ ...PROVIDERS[0]!, ready: false, reason: 'Set up your local runner first' }];
    vi.mocked(svc.getDeliveryProviders).mockResolvedValueOnce(PROVIDERS).mockResolvedValueOnce(notReady);
    await act(async () => { await useDeliveryStore.getState().fetchProjectProviders('acme', 12); });
    await act(async () => { await useDeliveryStore.getState().fetchProjectProviders('acme', 13); });
    expect(svc.getDeliveryProviders).toHaveBeenNthCalledWith(1, 'acme', 12);
    expect(useDeliveryStore.getState().projectProviders[12]?.[0]?.ready).toBe(true);
    expect(useDeliveryStore.getState().projectProviders[13]?.[0]?.reason).toBe('Set up your local runner first');
    expect(useDeliveryStore.getState().providers).toEqual([]);
  });

  it('fetchProjectProviders returns [] on failure', async () => {
    vi.mocked(svc.getDeliveryProviders).mockRejectedValue(new Error('x'));
    let res = PROVIDERS;
    await act(async () => { res = await useDeliveryStore.getState().fetchProjectProviders('acme', 12); });
    expect(res).toEqual([]);
  });
});

describe('delivery-store : les gestes de la carte de résultat (R78)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDeliveryStore.setState({ runs: {}, resultErrors: {} });
  });

  it('applyRun : appliqué, la mission est relue', async () => {
    vi.mocked(svc.applyRun).mockResolvedValue(undefined);
    vi.mocked(svc.getIssueRun).mockResolvedValue({ id: 100, issueId: 28, status: 'DONE', outcome: 'APPLIED' } as DeliveryRun);

    let ok = false;
    await act(async () => { ok = await useDeliveryStore.getState().applyRun('acme', 28, 100); });

    expect(ok).toBe(true);
    expect(svc.applyRun).toHaveBeenCalledWith('acme', 100, undefined);
    expect(useDeliveryStore.getState().runs[28]?.outcome).toBe('APPLIED');
  });

  it('un geste de la carte relit aussi la liste de l\'espace et le dossier, fait ou refusé', async () => {
    useDeliveryStore.setState({ workspaceRuns: [{ id: 100, issueId: 28, status: 'DONE', outcome: null } as DeliveryRun], missionRereads: {} });
    vi.mocked(svc.applyRun).mockResolvedValue(undefined);
    vi.mocked(svc.getIssueRun).mockResolvedValue({ id: 100, issueId: 28, status: 'DONE', outcome: 'APPLIED' } as DeliveryRun);
    vi.mocked(svc.getEvidence).mockResolvedValue({ events: [] } as unknown as MissionEvidence);

    await act(async () => { await useDeliveryStore.getState().applyRun('acme', 28, 100); });
    expect(useDeliveryStore.getState().workspaceRuns[0]?.outcome).toBe('APPLIED');
    expect(svc.getEvidence).toHaveBeenCalledWith('acme', 100);

    vi.mocked(svc.discardRun).mockRejectedValue(new Error('timeout'));
    vi.mocked(svc.getIssueRun).mockResolvedValue({ id: 100, issueId: 28, status: 'DONE', outcome: 'DISCARDED' } as DeliveryRun);
    await act(async () => { await useDeliveryStore.getState().discardRun('acme', 28, 100); });
    expect(useDeliveryStore.getState().runs[28]?.outcome).toBe('DISCARDED');
  });

  it('retryRun : la mission renvoyée a son dernier geste dans la liste, la nouvelle y entre', async () => {
    useDeliveryStore.setState({ workspaceRuns: [{ id: 100, issueId: 28, status: 'DONE', outcome: null } as DeliveryRun] });
    vi.mocked(svc.retryRun).mockResolvedValue({ id: 101, issueId: 28, status: 'QUEUED', outcome: null } as DeliveryRun);

    await act(async () => { await useDeliveryStore.getState().retryRun('acme', 28, 100, 'again'); });

    expect(useDeliveryStore.getState().workspaceRuns.map((r) => [r.id, r.outcome])).toEqual([[101, null], [100, 'RETRIED']]);
  });

  it('applyRun : la raison de passer outre des tests en échec part au service (R87)', async () => {
    vi.mocked(svc.applyRun).mockResolvedValue(undefined);
    vi.mocked(svc.getIssueRun).mockResolvedValue({ id: 100, issueId: 28, status: 'DONE', outcome: 'APPLIED' } as DeliveryRun);

    await act(async () => { await useDeliveryStore.getState().applyRun('acme', 28, 100, 'The date test is flaky'); });

    expect(svc.applyRun).toHaveBeenCalledWith('acme', 100, 'The date test is flaky');
  });

  it('markRunDone : l\'issue terminée sans changement, la mission est relue (rejeu de la 1.8.0)', async () => {
    useDeliveryStore.setState({ resultErrors: { 100: 'old' } });
    vi.mocked(svc.markRunDone).mockResolvedValue(undefined);
    vi.mocked(svc.getIssueRun).mockResolvedValue({ id: 100, issueId: 28, status: 'DONE', outcome: 'MARKED_DONE' } as DeliveryRun);

    let ok = false;
    await act(async () => { ok = await useDeliveryStore.getState().markRunDone('acme', 28, 100); });

    expect(ok).toBe(true);
    expect(svc.markRunDone).toHaveBeenCalledWith('acme', 100, undefined);
    expect(useDeliveryStore.getState().runs[28]?.outcome).toBe('MARKED_DONE');
    expect(useDeliveryStore.getState().resultErrors[100]).toBeUndefined();
  });

  it.each([
    ['applyRun', (s: ReturnType<typeof useDeliveryStore.getState>) => s.applyRun('acme', 28, 100)],
    ['discardRun', (s: ReturnType<typeof useDeliveryStore.getState>) => s.discardRun('acme', 28, 100)],
    ['markRunDone', (s: ReturnType<typeof useDeliveryStore.getState>) => s.markRunDone('acme', 28, 100)],
  ])('%s refusé : false, et la raison du serveur reste pour la carte', async (name, call) => {
    const api = { applyRun: svc.applyRun, discardRun: svc.discardRun, markRunDone: svc.markRunDone }[name] ?? svc.applyRun;
    vi.mocked(api).mockRejectedValue(new Error('GitHub can\'t merge pull request #212'));

    let ok = true;
    await act(async () => { ok = await call(useDeliveryStore.getState()); });

    expect(ok).toBe(false);
    expect(useDeliveryStore.getState().resultErrors[100]).toMatch(/GitHub can't merge/);
  });

  it('discardRun : écarté, l\'erreur précédente disparaît', async () => {
    useDeliveryStore.setState({ resultErrors: { 100: 'old' } });
    vi.mocked(svc.discardRun).mockResolvedValue(undefined);
    vi.mocked(svc.getIssueRun).mockResolvedValue(null);

    await act(async () => { await useDeliveryStore.getState().discardRun('acme', 28, 100); });

    expect(useDeliveryStore.getState().resultErrors[100]).toBeUndefined();
  });

  it('discardRun et markRunDone : la raison du geste part au service, pour le dossier (TF-J2-7)', async () => {
    vi.mocked(svc.discardRun).mockResolvedValue(undefined);
    vi.mocked(svc.markRunDone).mockResolvedValue(undefined);
    vi.mocked(svc.getIssueRun).mockResolvedValue(null);

    await act(async () => { await useDeliveryStore.getState().discardRun('acme', 28, 100, 'Wrong approach'); });
    await act(async () => { await useDeliveryStore.getState().markRunDone('acme', 28, 100, 'Already fixed'); });

    expect(svc.discardRun).toHaveBeenCalledWith('acme', 100, 'Wrong approach');
    expect(svc.markRunDone).toHaveBeenCalledWith('acme', 100, 'Already fixed');
  });

  it('stopRun : la mission se relit, sa chronologie et ce qui attend aussi', async () => {
    vi.mocked(svc.stopRun).mockResolvedValue(undefined);
    vi.mocked(svc.getIssueRun).mockResolvedValue({ id: 100, issueId: 28, status: 'FAILED', outcome: 'STOPPED' } as DeliveryRun);
    vi.mocked(svc.getRunActivity).mockResolvedValue({ events: [], approvals: [] });
    vi.mocked(svc.listOpenApprovals).mockResolvedValue([]);

    let ok = false;
    await act(async () => { ok = await useDeliveryStore.getState().stopRun('acme', 28, 100); });

    expect(ok).toBe(true);
    expect(svc.stopRun).toHaveBeenCalledWith('acme', 100);
    expect(useDeliveryStore.getState().runs[28]?.outcome).toBe('STOPPED');
    expect(svc.listOpenApprovals).toHaveBeenCalledWith('acme');
  });

  it('stopRun refusé : false, et la mission se relit pour dire où elle en est', async () => {
    vi.mocked(svc.stopRun).mockRejectedValue(new Error('This mission has already ended.'));
    vi.mocked(svc.getIssueRun).mockResolvedValue({ id: 100, issueId: 28, status: 'DONE' } as DeliveryRun);

    let ok = true;
    await act(async () => { ok = await useDeliveryStore.getState().stopRun('acme', 28, 100); });

    expect(ok).toBe(false);
    expect(useDeliveryStore.getState().runs[28]?.status).toBe('DONE');
  });

  it('retryRun : la nouvelle mission remplace l\'ancienne sur l\'issue', async () => {
    vi.mocked(svc.retryRun).mockResolvedValue({ id: 101, issueId: 28, status: 'QUEUED' } as DeliveryRun);

    let next: DeliveryRun | null = null;
    await act(async () => { next = await useDeliveryStore.getState().retryRun('acme', 28, 100, 'Keep the Privacy link'); });

    expect(next).not.toBeNull();
    expect(svc.retryRun).toHaveBeenCalledWith('acme', 100, 'Keep the Privacy link');
    expect(useDeliveryStore.getState().runs[28]?.id).toBe(101);
  });

  it('retryRun refusé : null', async () => {
    vi.mocked(svc.retryRun).mockRejectedValue(new Error('This result was already applied.'));

    let next: DeliveryRun | null = {} as DeliveryRun;
    await act(async () => { next = await useDeliveryStore.getState().retryRun('acme', 28, 100, ''); });

    expect(next).toBeNull();
    expect(useDeliveryStore.getState().resultErrors[100]).toMatch(/already applied/);
  });
});

describe('delivery-store : les missions d’un projet (R166)', () => {
  const PROJECT = 12;
  const notFound = () => new AxiosError('Not found', 'ERR', undefined, undefined, {
    status: 404, data: { message: 'Run not found' }, statusText: '', headers: {}, config: {} as InternalAxiosRequestConfig,
  } as AxiosResponse);

  function row(id: number, createdAt: string, over: Partial<ProjectRun> = {}): ProjectRun {
    return {
      run: makeRun({ id, issueId: id * 10, createdAt, status: 'RUNNING' }),
      step: { key: 'do', seq: 3, kind: 'tool', tool: 'Edit', at: createdAt },
      links: { branch: null, pullRequestUrl: null, followUpOf: null, followedUpBy: null },
      approvals: [],
      ...over,
    };
  }

  function page(content: ProjectRun[], over: Partial<ProjectRunsPage> = {}): ProjectRunsPage {
    return { content, pageNumber: 0, pageSize: 20, totalElements: content.length, totalPages: 1, first: true, last: true, empty: content.length === 0, ...over };
  }

  const ids = () => useDeliveryStore.getState().projectRuns[PROJECT]?.rows.map((r) => r.run.id);

  beforeEach(() => {
    vi.clearAllMocks();
    useDeliveryStore.setState({ projectRuns: {}, workspaceRuns: [], runs: {} });
  });

  it('fetchProjectRuns : la première page remplace ce qui était lu, les suivantes s’ajoutent une fois chacune', async () => {
    useDeliveryStore.setState({ projectRuns: { [PROJECT]: { rows: [row(1, '2026-11-01T09:00:00')], page: 0, last: true, total: 1 } } });
    vi.mocked(svc.listProjectRuns).mockResolvedValueOnce(page([row(9, '2026-11-13T10:00:00'), row(8, '2026-11-13T09:00:00')], { last: false, totalElements: 3 }));

    await act(async () => { await useDeliveryStore.getState().fetchProjectRuns('acme', PROJECT); });
    expect(svc.listProjectRuns).toHaveBeenCalledWith('acme', PROJECT, 0);
    expect(ids()).toEqual([9, 8]);
    expect(useDeliveryStore.getState().projectRuns[PROJECT]).toMatchObject({ page: 0, last: false, total: 3 });

    // Une mission a glissé d'une page à l'autre entre deux lectures : elle n'est comptée qu'une fois, à sa nouvelle place.
    vi.mocked(svc.listProjectRuns).mockResolvedValueOnce(page([row(8, '2026-11-13T09:00:00'), row(7, '2026-11-12T09:00:00')], { pageNumber: 1, last: true, totalElements: 3 }));
    let rows: ProjectRun[] | null = null;
    await act(async () => { rows = await useDeliveryStore.getState().fetchProjectRuns('acme', PROJECT, 1); });
    expect(ids()).toEqual([9, 8, 7]);
    expect(rows).toHaveLength(3);
    expect(useDeliveryStore.getState().projectRuns[PROJECT]).toMatchObject({ page: 1, last: true });
  });

  // Le workflow lit toutes les missions du projet (séance n°25) : 300 missions en 6 pages de 50, jamais en un appel.
  it('fetchAllProjectRuns lit toutes les pages, par 50, trois à la fois, et les pose une fois toutes lues', async () => {
    const all = Array.from({ length: 120 }, (_, i) => row(i + 1, `2026-11-${String(1 + (i % 12)).padStart(2, '0')}T10:00:00`));
    vi.mocked(svc.listProjectRuns).mockImplementation(async (_slug, _project, pageNumber = 0, size = 20) => page(
      all.slice(pageNumber * size, (pageNumber + 1) * size),
      { pageNumber, pageSize: size, totalElements: all.length, totalPages: Math.ceil(all.length / size), last: (pageNumber + 1) * size >= all.length },
    ));

    let rows: ProjectRun[] | null = null;
    await act(async () => { rows = await useDeliveryStore.getState().fetchAllProjectRuns('acme', PROJECT); });

    expect(svc.listProjectRuns).toHaveBeenCalledTimes(3);
    expect(vi.mocked(svc.listProjectRuns).mock.calls.map((call) => call[2])).toEqual([0, 1, 2]);
    expect(vi.mocked(svc.listProjectRuns).mock.calls.every((call) => call[3] === 50)).toBe(true);
    expect(rows).toHaveLength(120);
    expect(useDeliveryStore.getState().projectRuns[PROJECT]).toMatchObject({ page: 2, last: true, total: 120 });
  });

  it('fetchAllProjectRuns garde une ligne relue pendant sa lecture, plus récente, et une mission créée entre-temps', async () => {
    useDeliveryStore.setState({ projectRuns: { [PROJECT]: { rows: [row(9, '2026-11-13T10:00:00')], page: 0, last: true, total: 1 } } });
    let release: (value: ProjectRunsPage) => void = () => {};
    vi.mocked(svc.listProjectRuns).mockImplementation(() => new Promise<ProjectRunsPage>((resolve) => { release = resolve; }));
    let rows: ProjectRun[] | null = null;
    await act(async () => {
      const reading = useDeliveryStore.getState().fetchAllProjectRuns('acme', PROJECT);
      // Pendant la lecture des pages, un événement fait relire la mission 9 (elle a fini) et en fait connaître une nouvelle.
      vi.mocked(svc.getProjectRun).mockResolvedValueOnce(row(9, '2026-11-13T10:00:00', { run: makeRun({ id: 9, issueId: 90, createdAt: '2026-11-13T10:00:00', status: 'DONE' }) }));
      await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 9);
      vi.mocked(svc.getProjectRun).mockResolvedValueOnce(row(12, '2026-11-13T12:00:00'));
      await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 12);
      // La page arrive ensuite, avec la mission 9 encore au travail, et sans la nouvelle.
      release(page([row(9, '2026-11-13T10:00:00'), row(8, '2026-11-13T09:00:00')]));
      rows = await reading;
    });
    expect(ids()).toEqual([12, 9, 8]);
    expect(useDeliveryStore.getState().projectRuns[PROJECT]?.rows.find((r) => r.run.id === 9)?.run.status).toBe('DONE');
    expect(rows).toHaveLength(3);
  });

  it('fetchAllProjectRuns borne les pages lues, garde une mission une fois, et rend null en cas d’échec', async () => {
    const twice = row(5, '2026-11-05T10:00:00');
    vi.mocked(svc.listProjectRuns).mockImplementation(async (_slug, _project, pageNumber = 0) => page(
      pageNumber === 0 ? [row(6, '2026-11-06T10:00:00'), twice] : [twice, row(4, '2026-11-04T10:00:00')],
      { pageNumber, totalElements: 5000, totalPages: 100, last: false },
    ));
    await act(async () => { await useDeliveryStore.getState().fetchAllProjectRuns('acme', PROJECT); });
    expect(svc.listProjectRuns).toHaveBeenCalledTimes(40);
    expect(ids()?.filter((id) => id === 5)).toHaveLength(1);
    expect(useDeliveryStore.getState().projectRuns[PROJECT]?.last).toBe(false);

    vi.mocked(svc.listProjectRuns).mockRejectedValue(new Error('down'));
    let rows: ProjectRun[] | null = [];
    await act(async () => { rows = await useDeliveryStore.getState().fetchAllProjectRuns('acme', PROJECT); });
    expect(rows).toBeNull();
    expect(ids()).toEqual([6, 5, 4]);
  });

  it('fetchProjectRuns rend null en cas d’échec, et les lignes d’avant restent', async () => {
    useDeliveryStore.setState({ projectRuns: { [PROJECT]: { rows: [row(1, '2026-11-01T09:00:00')], page: 0, last: true, total: 1 } } });
    vi.mocked(svc.listProjectRuns).mockRejectedValue(new Error('down'));

    let rows: ProjectRun[] | null = [];
    await act(async () => { rows = await useDeliveryStore.getState().fetchProjectRuns('acme', PROJECT); });

    expect(rows).toBeNull();
    expect(ids()).toEqual([1]);
  });

  it('fetchProjectRun remplace la ligne relue, et la mission ailleurs dans la fenêtre là où c’est bien elle', async () => {
    const before = row(9, '2026-11-13T10:00:00');
    useDeliveryStore.setState({
      projectRuns: { [PROJECT]: { rows: [before, row(8, '2026-11-13T09:00:00')], page: 0, last: true, total: 2 } },
      workspaceRuns: [before.run, makeRun({ id: 3 })],
      runs: { 90: before.run, 80: makeRun({ id: 2, issueId: 80 }) },
    });
    const after = row(9, '2026-11-13T10:00:00', { run: { ...before.run, status: 'DONE' }, approvals: [] });
    vi.mocked(svc.getProjectRun).mockResolvedValue(after);

    let read: ProjectRun | null = null;
    await act(async () => { read = await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 9); });

    expect(svc.getProjectRun).toHaveBeenCalledWith('acme', PROJECT, 9);
    expect(read).toEqual(after);
    const state = useDeliveryStore.getState();
    expect(state.projectRuns[PROJECT]?.rows[0].run.status).toBe('DONE');
    expect(state.workspaceRuns[0].status).toBe('DONE');
    expect(state.runs[90]?.status).toBe('DONE');
    expect(state.runs[80]?.id).toBe(2);
  });

  it('fetchProjectRun : une mission nouvelle prend sa place dans l’ordre du serveur', async () => {
    useDeliveryStore.setState({ projectRuns: { [PROJECT]: { rows: [row(9, '2026-11-13T10:00:00'), row(7, '2026-11-12T09:00:00')], page: 0, last: true, total: 2 } } });
    vi.mocked(svc.getProjectRun).mockResolvedValueOnce(row(11, '2026-11-13T11:00:00'));
    vi.mocked(svc.getProjectRun).mockResolvedValueOnce(row(8, '2026-11-13T09:00:00'));

    await act(async () => { await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 11); });
    await act(async () => { await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 8); });

    expect(ids()).toEqual([11, 9, 8, 7]);
    expect(useDeliveryStore.getState().projectRuns[PROJECT]?.total).toBe(4);
  });

  it('fetchProjectRun : une mission plus ancienne que les pages lues attend la sienne', async () => {
    useDeliveryStore.setState({ projectRuns: { [PROJECT]: { rows: [row(9, '2026-11-13T10:00:00')], page: 0, last: false, total: 30 } } });
    vi.mocked(svc.getProjectRun).mockResolvedValue(row(2, '2026-10-01T09:00:00'));

    await act(async () => { await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 2); });

    expect(ids()).toEqual([9]);
    expect(useDeliveryStore.getState().projectRuns[PROJECT]?.total).toBe(30);
  });

  it('fetchProjectRun avant la lecture du projet ne commence pas sa liste par une ligne seule', async () => {
    vi.mocked(svc.getProjectRun).mockResolvedValue(row(9, '2026-11-13T10:00:00'));

    await act(async () => { await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 9); });

    expect(useDeliveryStore.getState().projectRuns[PROJECT]).toBeUndefined();
  });

  it('fetchProjectRun : 404, la mission quitte la liste ; une autre erreur la garde ; les deux rendent null', async () => {
    useDeliveryStore.setState({ projectRuns: { [PROJECT]: { rows: [row(9, '2026-11-13T10:00:00'), row(8, '2026-11-13T09:00:00')], page: 0, last: true, total: 2 } } });

    vi.mocked(svc.getProjectRun).mockRejectedValueOnce(new Error('down'));
    let read: ProjectRun | null = row(1, '2026-11-01T09:00:00');
    await act(async () => { read = await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 9); });
    expect(read).toBeNull();
    expect(ids()).toEqual([9, 8]);

    vi.mocked(svc.getProjectRun).mockRejectedValueOnce(notFound());
    await act(async () => { read = await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 9); });
    expect(read).toBeNull();
    expect(ids()).toEqual([8]);
    expect(useDeliveryStore.getState().projectRuns[PROJECT]?.total).toBe(1);

    // Une mission qui n'était pas lue : rien à retirer.
    vi.mocked(svc.getProjectRun).mockRejectedValueOnce(notFound());
    await act(async () => { await useDeliveryStore.getState().fetchProjectRun('acme', PROJECT, 42); });
    expect(ids()).toEqual([8]);
  });

  it('applyProjectRunStep pose une étape plus loin, jamais une étape d’avant, et rien pour une mission non lue', () => {
    const started = { key: 'understand' as const, seq: null, kind: null, tool: null, at: null };
    useDeliveryStore.setState({ projectRuns: { [PROJECT]: { rows: [row(9, '2026-11-13T10:00:00'), row(8, '2026-11-13T09:00:00', { step: started })], page: 0, last: true, total: 2 } } });
    const next = { key: 'check' as const, seq: 4, kind: 'test' as const, tool: null, at: '2026-11-13T10:05:00' };
    const steps = () => useDeliveryStore.getState().projectRuns[PROJECT]?.rows.map((r) => r.step);

    expect(useDeliveryStore.getState().applyProjectRunStep(PROJECT, 9, next)).toBe(true);
    expect(steps()?.[0]).toEqual(next);
    expect(useDeliveryStore.getState().applyProjectRunStep(PROJECT, 9, { ...next, key: 'do', seq: 2 })).toBe(false);
    expect(useDeliveryStore.getState().applyProjectRunStep(PROJECT, 9, { ...started, key: 'plan' })).toBe(false);
    expect(steps()?.[0]).toEqual(next);

    // Au même événement, l'étape change : une demande de pousser la branche ouverte, puis tranchée.
    const asked = { ...next, key: 'handover' as const };
    expect(useDeliveryStore.getState().applyProjectRunStep(PROJECT, 9, asked)).toBe(true);
    expect(steps()?.[0]).toEqual(asked);

    // Une mission sans chronologie prend toute étape.
    expect(useDeliveryStore.getState().applyProjectRunStep(PROJECT, 8, next)).toBe(true);
    expect(useDeliveryStore.getState().applyProjectRunStep(PROJECT, 42, next)).toBe(false);
    expect(useDeliveryStore.getState().applyProjectRunStep(99, 9, next)).toBe(false);
  });
});
