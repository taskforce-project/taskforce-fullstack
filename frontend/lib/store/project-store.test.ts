import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectStore, selectActiveProjects, selectArchivedProjects } from './project-store';
import type { Project } from '../api/project-service';
import * as svc from '../api/project-service';

vi.mock('../api/project-service', () => ({
  listProjects: vi.fn(),
  createProject: vi.fn(),
  updateProject: vi.fn(),
  archiveProject: vi.fn(),
  deleteProject: vi.fn(),
  favoriteProject: vi.fn(),
  unfavoriteProject: vi.fn(),
  setProjectRepo: vi.fn(),
  setProjectTestCommand: vi.fn(),
  unsetProjectRepo: vi.fn(),
  importProjectBundle: vi.fn(),
  getProjectObjective: vi.fn(),
  setProjectObjective: vi.fn(),
  clearProjectObjective: vi.fn(),
}));

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 1,
    name: 'Proj',
    identifier: 'PRJ',
    description: null,
    status: 'ACTIVE',
    isPublic: false,
    isFavorite: false,
    workspaceId: 1,
    workspaceSlug: 'acme',
    createdById: 1,
    createdByName: 'A',
    memberCount: 1,
    totalIssues: 0,
    openIssues: 0,
    members: [],
    labels: [],
    iconUrl: null,
    color: '#fff',
    growthMode: false,
    repoProvider: null,
    repoFullName: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('project-store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useProjectStore.setState({ projects: [], activeProject: null, isLoading: false, error: null });
    });
  });

  it('fetchProjects populates the list', async () => {
    const projects = [makeProject()];
    vi.mocked(svc.listProjects).mockResolvedValue(projects);

    let result: Project[] = [];
    await act(async () => {
      result = await useProjectStore.getState().fetchProjects('acme');
    });

    expect(svc.listProjects).toHaveBeenCalledWith('acme');
    expect(useProjectStore.getState().projects).toEqual(projects);
    expect(useProjectStore.getState().isLoading).toBe(false);
    expect(result).toEqual(projects);
  });

  it('fetchProjects sets error and returns [] on failure', async () => {
    vi.mocked(svc.listProjects).mockRejectedValue(new Error('boom'));

    let result: Project[] = [makeProject()];
    await act(async () => {
      result = await useProjectStore.getState().fetchProjects('acme');
    });

    expect(result).toEqual([]);
    expect(useProjectStore.getState().error).toBe('boom');
    expect(useProjectStore.getState().isLoading).toBe(false);
  });

  it('createProject prepends the project', async () => {
    act(() => useProjectStore.setState({ projects: [makeProject({ id: 1 })] }));
    const created = makeProject({ id: 2 });
    vi.mocked(svc.createProject).mockResolvedValue(created);

    await act(async () => {
      await useProjectStore.getState().createProject('acme', { name: 'X', identifier: 'X' });
    });

    expect(svc.createProject).toHaveBeenCalledWith('acme', { name: 'X', identifier: 'X' });
    expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual([2, 1]);
  });

  it('createProject sets error and returns null on failure', async () => {
    vi.mocked(svc.createProject).mockRejectedValue(new Error('bad'));

    let result: Project | null = makeProject();
    await act(async () => {
      result = await useProjectStore.getState().createProject('acme', { name: 'X', identifier: 'X' });
    });

    expect(result).toBeNull();
    expect(useProjectStore.getState().error).toBe('bad');
  });

  it('importProject prepends the imported project and passes the progress on', async () => {
    act(() => useProjectStore.setState({ projects: [makeProject({ id: 1 })], error: 'old' }));
    const imported = makeProject({ id: 3, name: 'Apollo' });
    vi.mocked(svc.importProjectBundle).mockResolvedValue(imported);
    const file = new Blob(['PK']);
    const progress = vi.fn();

    let result: Project | null = null;
    await act(async () => {
      result = await useProjectStore.getState().importProject('acme', file, 'mine', progress);
    });

    expect(svc.importProjectBundle).toHaveBeenCalledWith('acme', file, 'mine', progress);
    expect(result).toEqual(imported);
    expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual([3, 1]);
    expect(useProjectStore.getState().error).toBeNull();
  });

  it("importProject returns null and keeps the server's message on failure", async () => {
    vi.mocked(svc.importProjectBundle).mockRejectedValue(new Error("This file isn't a TaskForce project file."));

    let result: Project | null = makeProject();
    await act(async () => {
      result = await useProjectStore.getState().importProject('acme', new Blob(['x']), 'someone-else');
    });

    expect(result).toBeNull();
    expect(useProjectStore.getState().error).toBe("This file isn't a TaskForce project file.");
  });

  it('updateProject replaces the project by id and updates activeProject', async () => {
    const original = makeProject({ id: 5, name: 'old' });
    act(() => useProjectStore.setState({ projects: [original], activeProject: original }));
    const updated = makeProject({ id: 5, name: 'new' });
    vi.mocked(svc.updateProject).mockResolvedValue(updated);

    await act(async () => {
      await useProjectStore.getState().updateProject('acme', 5, { name: 'new' });
    });

    expect(svc.updateProject).toHaveBeenCalledWith('acme', 5, { name: 'new' });
    expect(useProjectStore.getState().projects).toEqual([updated]);
    expect(useProjectStore.getState().activeProject).toEqual(updated);
  });

  it('updateProject sets error on failure', async () => {
    vi.mocked(svc.updateProject).mockRejectedValue(new Error('upfail'));

    await act(async () => {
      await useProjectStore.getState().updateProject('acme', 5, { name: 'new' });
    });

    expect(useProjectStore.getState().error).toBe('upfail');
  });

  it('archiveProject replaces the project by id', async () => {
    const original = makeProject({ id: 5, status: 'ACTIVE' });
    act(() => useProjectStore.setState({ projects: [original], activeProject: original }));
    const updated = makeProject({ id: 5, status: 'ARCHIVED' });
    vi.mocked(svc.archiveProject).mockResolvedValue(updated);

    await act(async () => {
      await useProjectStore.getState().archiveProject('acme', 5);
    });

    expect(svc.archiveProject).toHaveBeenCalledWith('acme', 5);
    expect(useProjectStore.getState().projects).toEqual([updated]);
    expect(useProjectStore.getState().activeProject).toEqual(updated);
  });

  it('archiveProject sets error on failure', async () => {
    vi.mocked(svc.archiveProject).mockRejectedValue(new Error('arcfail'));

    await act(async () => {
      await useProjectStore.getState().archiveProject('acme', 5);
    });

    expect(useProjectStore.getState().error).toBe('arcfail');
  });

  it('toggleFavorite (on) optimistically flips then applies the server value', async () => {
    const original = makeProject({ id: 5, isFavorite: false });
    act(() => useProjectStore.setState({ projects: [original] }));
    const updated = makeProject({ id: 5, isFavorite: true, name: 'server' });
    vi.mocked(svc.favoriteProject).mockResolvedValue(updated);

    await act(async () => {
      await useProjectStore.getState().toggleFavorite('acme', 5, true);
    });

    expect(svc.favoriteProject).toHaveBeenCalledWith('acme', 5);
    expect(svc.unfavoriteProject).not.toHaveBeenCalled();
    expect(useProjectStore.getState().projects).toEqual([updated]);
  });

  it('toggleFavorite (off) calls the unfavorite endpoint', async () => {
    const original = makeProject({ id: 5, isFavorite: true });
    act(() => useProjectStore.setState({ projects: [original] }));
    const updated = makeProject({ id: 5, isFavorite: false });
    vi.mocked(svc.unfavoriteProject).mockResolvedValue(updated);

    await act(async () => {
      await useProjectStore.getState().toggleFavorite('acme', 5, false);
    });

    expect(svc.unfavoriteProject).toHaveBeenCalledWith('acme', 5);
    expect(useProjectStore.getState().projects).toEqual([updated]);
  });

  it('toggleFavorite reverts the optimistic flip on failure', async () => {
    const original = makeProject({ id: 5, isFavorite: false });
    act(() => useProjectStore.setState({ projects: [original] }));
    vi.mocked(svc.favoriteProject).mockRejectedValue(new Error('favfail'));

    let result: Project | null = makeProject();
    await act(async () => {
      result = await useProjectStore.getState().toggleFavorite('acme', 5, true);
    });

    expect(result).toBeNull();
    expect(useProjectStore.getState().projects[0].isFavorite).toBe(false);
    expect(useProjectStore.getState().error).toBe('favfail');
  });

  it('deleteProject filters out the project and clears activeProject', async () => {
    const project = makeProject({ id: 7 });
    act(() => useProjectStore.setState({ projects: [project], activeProject: project }));
    vi.mocked(svc.deleteProject).mockResolvedValue(undefined);

    await act(async () => {
      await useProjectStore.getState().deleteProject('acme', 7);
    });

    expect(svc.deleteProject).toHaveBeenCalledWith('acme', 7);
    expect(useProjectStore.getState().projects).toEqual([]);
    expect(useProjectStore.getState().activeProject).toBeNull();
  });

  it('deleteProject sets error on failure', async () => {
    act(() => useProjectStore.setState({ projects: [makeProject({ id: 7 })] }));
    vi.mocked(svc.deleteProject).mockRejectedValue(new Error('delfail'));

    await act(async () => {
      await useProjectStore.getState().deleteProject('acme', 7);
    });

    expect(useProjectStore.getState().error).toBe('delfail');
    expect(useProjectStore.getState().projects).toHaveLength(1);
  });

  it('linkRepo updates the project repo fields and returns the result', async () => {
    const original = makeProject({ id: 5 });
    act(() => useProjectStore.setState({ projects: [original], activeProject: original }));
    vi.mocked(svc.setProjectRepo).mockResolvedValue({ projectId: 5, repoProvider: 'github', repoFullName: 'me/new' });

    let result: Awaited<ReturnType<typeof useProjectStore.getState>['linkRepo']> = null;
    await act(async () => {
      result = await useProjectStore.getState().linkRepo('acme', 5, { mode: 'CREATE', repoName: 'new' });
    });

    expect(svc.setProjectRepo).toHaveBeenCalledWith('acme', 5, { mode: 'CREATE', repoName: 'new' });
    expect(result).toEqual({ projectId: 5, repoProvider: 'github', repoFullName: 'me/new' });
    expect(useProjectStore.getState().projects[0].repoFullName).toBe('me/new');
    expect(useProjectStore.getState().activeProject?.repoProvider).toBe('github');
  });

  it('linkRepo sets error and returns null on failure', async () => {
    act(() => useProjectStore.setState({ projects: [makeProject({ id: 5 })] }));
    vi.mocked(svc.setProjectRepo).mockRejectedValue(new Error('repofail'));

    let result: Awaited<ReturnType<typeof useProjectStore.getState>['linkRepo']> = { projectId: 0, repoProvider: null, repoFullName: null };
    await act(async () => {
      result = await useProjectStore.getState().linkRepo('acme', 5, { mode: 'LINK', repoFullName: 'a/b' });
    });

    expect(result).toBeNull();
    expect(useProjectStore.getState().error).toBe('repofail');
  });

  it('linkRepo keeps the backend message (repository not found)', async () => {
    act(() => useProjectStore.setState({ projects: [makeProject({ id: 5 })] }));
    vi.mocked(svc.setProjectRepo).mockRejectedValue(Object.assign(new Error('Request failed with status code 400'), {
      isAxiosError: true,
      response: { status: 400, data: { message: 'GitHub repository not found or not accessible: a/b' } },
    }));

    await act(async () => {
      await useProjectStore.getState().linkRepo('acme', 5, { mode: 'LINK', repoFullName: 'a/b' });
    });

    expect(useProjectStore.getState().error).toBe('GitHub repository not found or not accessible: a/b');
  });

  it('unlinkRepo clears the project repo fields and returns true', async () => {
    const original = makeProject({ id: 5, repoProvider: 'github', repoFullName: 'me/old' });
    act(() => useProjectStore.setState({ projects: [original], activeProject: original }));
    vi.mocked(svc.unsetProjectRepo).mockResolvedValue({ projectId: 5, repoProvider: null, repoFullName: null });

    let ok = false;
    await act(async () => {
      ok = await useProjectStore.getState().unlinkRepo('acme', 5);
    });

    expect(svc.unsetProjectRepo).toHaveBeenCalledWith('acme', 5);
    expect(ok).toBe(true);
    expect(useProjectStore.getState().projects[0].repoFullName).toBeNull();
    expect(useProjectStore.getState().activeProject?.repoProvider).toBeNull();
  });

  it('setTestCommand keeps the saved command on the project and returns true', async () => {
    const original = makeProject({ id: 5, repoFullName: 'me/web' });
    act(() => useProjectStore.setState({ projects: [original], activeProject: original }));
    vi.mocked(svc.setProjectTestCommand).mockResolvedValue('npm test');

    let ok = false;
    await act(async () => { ok = await useProjectStore.getState().setTestCommand('acme', 5, 'npm test'); });

    expect(ok).toBe(true);
    expect(useProjectStore.getState().projects[0].testCommand).toBe('npm test');
    expect(useProjectStore.getState().activeProject?.testCommand).toBe('npm test');
  });

  it('setTestCommand sets error and returns false on failure', async () => {
    act(() => useProjectStore.setState({ projects: [makeProject({ id: 5 })] }));
    vi.mocked(svc.setProjectTestCommand).mockRejectedValue(new Error('forbidden'));

    let ok = true;
    await act(async () => { ok = await useProjectStore.getState().setTestCommand('acme', 5, 'npm test'); });

    expect(ok).toBe(false);
    expect(useProjectStore.getState().error).toBe('forbidden');
  });

  it('unlinkRepo sets error and returns false on failure', async () => {
    act(() => useProjectStore.setState({ projects: [makeProject({ id: 5 })] }));
    vi.mocked(svc.unsetProjectRepo).mockRejectedValue(new Error('unlinkfail'));

    let ok = true;
    await act(async () => {
      ok = await useProjectStore.getState().unlinkRepo('acme', 5);
    });

    expect(ok).toBe(false);
    expect(useProjectStore.getState().error).toBe('unlinkfail');
  });

  it('setActiveProject sets and clears', () => {
    const project = makeProject();
    act(() => useProjectStore.getState().setActiveProject(project));
    expect(useProjectStore.getState().activeProject).toEqual(project);
    act(() => useProjectStore.getState().setActiveProject(null));
    expect(useProjectStore.getState().activeProject).toBeNull();
  });

  it('clearProjects resets the store', () => {
    act(() =>
      useProjectStore.setState({ projects: [makeProject()], activeProject: makeProject(), error: 'x' }),
    );
    act(() => useProjectStore.getState().clearProjects());

    const s = useProjectStore.getState();
    expect(s.projects).toEqual([]);
    expect(s.activeProject).toBeNull();
    expect(s.error).toBeNull();
  });

  it('selectActiveProjects returns ACTIVE and PAUSED projects', () => {
    const state = {
      projects: [
        makeProject({ id: 1, status: 'ACTIVE' }),
        makeProject({ id: 2, status: 'PAUSED' }),
        makeProject({ id: 3, status: 'ARCHIVED' }),
      ],
    } as ReturnType<typeof useProjectStore.getState>;

    expect(selectActiveProjects(state).map((p) => p.id)).toEqual([1, 2]);
  });

  it('selectArchivedProjects returns ARCHIVED projects', () => {
    const state = {
      projects: [
        makeProject({ id: 1, status: 'ACTIVE' }),
        makeProject({ id: 3, status: 'ARCHIVED' }),
      ],
    } as ReturnType<typeof useProjectStore.getState>;

    expect(selectArchivedProjects(state).map((p) => p.id)).toEqual([3]);
  });
});

// L objectif du projet (le workflow, séance n°25, W1) : lu, posé, retiré ; le serveur dit qui le peut.
describe('project-store : l’objectif d’un projet', () => {
  const objective = { goal: 'Ship the export', targetDate: '2026-12-19', criteria: ['CSV opens in Excel'], updatedBy: 'Pierre', updatedAt: '2026-11-13T10:00:00', canEdit: true };
  const refused = Object.assign(new Error('403'), { isAxiosError: true, response: { status: 403, data: { message: 'Only the project lead can change its objective.' } } });

  beforeEach(() => {
    vi.clearAllMocks();
    useProjectStore.setState({ objectives: {}, objectiveError: null });
  });

  it('lit l’objectif, et garde celui d’avant en cas d’échec', async () => {
    vi.mocked(svc.getProjectObjective).mockResolvedValue(objective);
    await act(async () => { await useProjectStore.getState().fetchObjective('acme', 3); });
    expect(useProjectStore.getState().objectives[3]).toEqual(objective);
    vi.mocked(svc.getProjectObjective).mockRejectedValue(new Error('down'));
    let read: unknown = {};
    await act(async () => { read = await useProjectStore.getState().fetchObjective('acme', 3); });
    expect(read).toBeNull();
    expect(useProjectStore.getState().objectives[3]).toEqual(objective);
    // L'échec se garde, pour que l'en-tête le dise ; une lecture réussie l'efface.
    expect(useProjectStore.getState().objectiveReadFailed[3]).toBe(true);
    vi.mocked(svc.getProjectObjective).mockResolvedValue(objective);
    await act(async () => { await useProjectStore.getState().fetchObjective('acme', 3); });
    expect(useProjectStore.getState().objectiveReadFailed[3]).toBe(false);
  });

  it('pose l’objectif ; un refus du serveur garde sa raison', async () => {
    vi.mocked(svc.setProjectObjective).mockResolvedValue(objective);
    const payload = { goal: 'Ship the export', targetDate: '2026-12-19', criteria: ['CSV opens in Excel'] };
    let saved: unknown = null;
    await act(async () => { saved = await useProjectStore.getState().saveObjective('acme', 3, payload); });
    expect(saved).toEqual(objective);
    expect(svc.setProjectObjective).toHaveBeenCalledWith('acme', 3, payload);

    vi.mocked(svc.setProjectObjective).mockRejectedValue(refused);
    await act(async () => { saved = await useProjectStore.getState().saveObjective('acme', 3, payload); });
    expect(saved).toBeNull();
    expect(useProjectStore.getState().objectiveError).toBe('Only the project lead can change its objective.');
    vi.mocked(svc.setProjectObjective).mockRejectedValue(new Error('network'));
    await act(async () => { await useProjectStore.getState().saveObjective('acme', 3, payload); });
    expect(useProjectStore.getState().objectiveError).toBeNull();
  });

  it('retire l’objectif', async () => {
    vi.mocked(svc.clearProjectObjective).mockResolvedValue({ ...objective, goal: null, targetDate: null, criteria: [] });
    let ok = false;
    await act(async () => { ok = await useProjectStore.getState().clearObjective('acme', 3); });
    expect(ok).toBe(true);
    expect(useProjectStore.getState().objectives[3]?.goal).toBeNull();
    vi.mocked(svc.clearProjectObjective).mockRejectedValue(new Error('down'));
    await act(async () => { ok = await useProjectStore.getState().clearObjective('acme', 3); });
    expect(ok).toBe(false);
  });
});

/**
 * Ce que chaque action laisse tel quel (R159, L11) : les autres projets et le projet actif quand ce n'est pas le sien ; et un
 * échec sans message (une valeur qui n'est pas une erreur) se dit dans les mots de l'action.
 */
describe('project-store : une action ne touche qu’à son projet', () => {
  const target = () => makeProject({ id: 5, name: 'target' });
  const other = () => makeProject({ id: 6, name: 'other' });
  const store = () => useProjectStore.getState();

  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useProjectStore.setState({ projects: [target(), other()], activeProject: other(), isLoading: false, error: null });
    });
  });

  it.each([
    ['updateProject', () => vi.mocked(svc.updateProject).mockResolvedValue(makeProject({ id: 5, name: 'new' })), () => store().updateProject('acme', 5, { name: 'new' })],
    ['archiveProject', () => vi.mocked(svc.archiveProject).mockResolvedValue(makeProject({ id: 5, status: 'ARCHIVED' })), () => store().archiveProject('acme', 5)],
    ['toggleFavorite', () => vi.mocked(svc.favoriteProject).mockResolvedValue(makeProject({ id: 5, isFavorite: true })), () => store().toggleFavorite('acme', 5, true)],
    ['linkRepo', () => vi.mocked(svc.setProjectRepo).mockResolvedValue({ projectId: 5, repoProvider: 'github', repoFullName: 'me/new' }), () => store().linkRepo('acme', 5, { mode: 'CREATE', repoName: 'new' })],
    ['unlinkRepo', () => vi.mocked(svc.unsetProjectRepo).mockResolvedValue({ projectId: 5, repoProvider: null, repoFullName: null }), () => store().unlinkRepo('acme', 5)],
    ['setTestCommand', () => vi.mocked(svc.setProjectTestCommand).mockResolvedValue('npm test'), () => store().setTestCommand('acme', 5, 'npm test')],
    ['deleteProject', () => vi.mocked(svc.deleteProject).mockResolvedValue(undefined), () => store().deleteProject('acme', 5)],
  ] as const)('%s leaves the other project, and the active one, as they were', async (_name, arrange, run) => {
    arrange();
    await act(async () => { await run(); });
    expect(store().projects.find((p) => p.id === 6)).toEqual(other());
    expect(store().activeProject).toEqual(other());
    expect(store().error).toBeNull();
  });

  it.each([
    ['fetchProjects', () => vi.mocked(svc.listProjects).mockRejectedValue('offline'), () => store().fetchProjects('acme'), "Couldn't load the projects"],
    ['createProject', () => vi.mocked(svc.createProject).mockRejectedValue('offline'), () => store().createProject('acme', { name: 'X', identifier: 'X' }), "Couldn't create the project"],
    ['updateProject', () => vi.mocked(svc.updateProject).mockRejectedValue('offline'), () => store().updateProject('acme', 5, { name: 'new' }), "Couldn't update the project"],
    ['archiveProject', () => vi.mocked(svc.archiveProject).mockRejectedValue('offline'), () => store().archiveProject('acme', 5), "Couldn't archive the project"],
    ['toggleFavorite', () => vi.mocked(svc.favoriteProject).mockRejectedValue('offline'), () => store().toggleFavorite('acme', 5, true), "Couldn't update the favorites"],
    ['deleteProject', () => vi.mocked(svc.deleteProject).mockRejectedValue('offline'), () => store().deleteProject('acme', 5), "Couldn't delete the project"],
  ] as const)('%s says its own words when the failure has no message', async (_name, arrange, run, words) => {
    arrange();
    await act(async () => { await run(); });
    expect(store().error).toBe(words);
    // Un favori refusé revient à ce qu'il était, et l'autre projet n'a pas bougé.
    expect(store().projects.find((p) => p.id === 5)?.isFavorite ?? false).toBe(false);
    expect(store().projects.find((p) => p.id === 6) ?? other()).toEqual(other());
  });
});
