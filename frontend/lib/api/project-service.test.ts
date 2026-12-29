import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  listProjects,
  createProject,
  getProject,
  updateProject,
  archiveProject,
  favoriteProject,
  unfavoriteProject,
  deleteProject,
  setProjectRepo,
  setProjectTestCommand,
  unsetProjectRepo,
  listProjectMembers,
  addProjectMember,
  removeProjectMember,
  listProjectTeams,
  attachProjectTeam,
  detachProjectTeam,
  listProjectLabels,
  createProjectLabel,
  deleteProjectLabel,
  downloadProjectBundle,
  importProjectBundle,
  fileNameFromDisposition,
} from './project-service';
import { apiClient } from './client';
import { PROJECT_ROUTES } from '../config/api-routes';

vi.mock('./client', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  getErrorMessage: vi.fn((e: any) => e?.message || 'error'),
}));

const SLUG = 'my-workspace';
const PROJECT_ID = 42;

/** Enveloppe ApiResponse<T> renvoyée par le backend. */
const envelope = <T>(payload: T) => ({ data: { success: true, message: 'ok', data: payload } });

describe('project-service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('listProjects', () => {
    it('GET la liste des projets et retourne le payload', async () => {
      const payload = [{ id: 1, name: 'Alpha' }] as any;
      vi.mocked(apiClient.get).mockResolvedValue(envelope(payload));

      const result = await listProjects(SLUG);

      expect(apiClient.get).toHaveBeenCalledWith(PROJECT_ROUTES.LIST(SLUG));
      expect(result).toEqual(payload);
    });

    it('propage l’erreur du client', async () => {
      vi.mocked(apiClient.get).mockRejectedValue(new Error('boom'));
      await expect(listProjects(SLUG)).rejects.toThrow('boom');
    });
  });

  it('PUT la commande de test du projet (S1) et rend celle gardée', async () => {
    vi.mocked(apiClient.put).mockResolvedValue(envelope({ projectId: PROJECT_ID, testCommand: 'npm test' }));

    const saved = await setProjectTestCommand(SLUG, PROJECT_ID, 'npm test');

    expect(apiClient.put).toHaveBeenCalledWith(PROJECT_ROUTES.REPO_TEST_COMMAND(SLUG, PROJECT_ID), { testCommand: 'npm test' });
    expect(saved).toBe('npm test');
  });

  describe('setProjectRepo / unsetProjectRepo', () => {
    it('PUT le lien de dépôt (mode CREATE)', async () => {
      const payload = { mode: 'CREATE' as const, repoName: 'new-repo', privateRepo: true };
      const result = { projectId: PROJECT_ID, repoProvider: 'github', repoFullName: 'me/new-repo' };
      vi.mocked(apiClient.put).mockResolvedValue(envelope(result));

      const res = await setProjectRepo(SLUG, PROJECT_ID, payload);

      expect(apiClient.put).toHaveBeenCalledWith(PROJECT_ROUTES.REPO(SLUG, PROJECT_ID), payload);
      expect(res).toEqual(result);
    });

    it('DELETE délie le dépôt', async () => {
      const result = { projectId: PROJECT_ID, repoProvider: null, repoFullName: null };
      vi.mocked(apiClient.delete).mockResolvedValue(envelope(result));

      const res = await unsetProjectRepo(SLUG, PROJECT_ID);

      expect(apiClient.delete).toHaveBeenCalledWith(PROJECT_ROUTES.REPO(SLUG, PROJECT_ID));
      expect(res).toEqual(result);
    });

    it('propage l’erreur du client', async () => {
      vi.mocked(apiClient.put).mockRejectedValue(new Error('repo boom'));
      await expect(
        setProjectRepo(SLUG, PROJECT_ID, { mode: 'LINK', repoFullName: 'a/b' }),
      ).rejects.toThrow('repo boom');
    });
  });

  describe('createProject', () => {
    it('POST le payload de création', async () => {
      const payload = { name: 'New', identifier: 'NEW' };
      const created = { id: 7, ...payload } as any;
      vi.mocked(apiClient.post).mockResolvedValue(envelope(created));

      const result = await createProject(SLUG, payload);

      expect(apiClient.post).toHaveBeenCalledWith(PROJECT_ROUTES.CREATE(SLUG), payload);
      expect(result).toEqual(created);
    });
  });

  describe('getProject', () => {
    it('GET un projet par id', async () => {
      const project = { id: PROJECT_ID, name: 'Alpha' } as any;
      vi.mocked(apiClient.get).mockResolvedValue(envelope(project));

      const result = await getProject(SLUG, PROJECT_ID);

      expect(apiClient.get).toHaveBeenCalledWith(PROJECT_ROUTES.BY_ID(SLUG, PROJECT_ID));
      expect(result).toEqual(project);
    });
  });

  describe('updateProject', () => {
    it('PATCH le payload de mise à jour', async () => {
      const payload = { name: 'Renamed' };
      const updated = { id: PROJECT_ID, name: 'Renamed' } as any;
      vi.mocked(apiClient.patch).mockResolvedValue(envelope(updated));

      const result = await updateProject(SLUG, PROJECT_ID, payload);

      expect(apiClient.patch).toHaveBeenCalledWith(PROJECT_ROUTES.UPDATE(SLUG, PROJECT_ID), payload);
      expect(result).toEqual(updated);
    });
  });

  describe('archiveProject', () => {
    it('POST sur la route archive (sans body)', async () => {
      const project = { id: PROJECT_ID, status: 'ARCHIVED' } as any;
      vi.mocked(apiClient.post).mockResolvedValue(envelope(project));

      const result = await archiveProject(SLUG, PROJECT_ID);

      expect(apiClient.post).toHaveBeenCalledWith(PROJECT_ROUTES.ARCHIVE(SLUG, PROJECT_ID));
      expect(result).toEqual(project);
    });
  });

  describe('favoriteProject', () => {
    it('POST sur la route favorite', async () => {
      const project = { id: PROJECT_ID, isFavorite: true } as any;
      vi.mocked(apiClient.post).mockResolvedValue(envelope(project));

      const result = await favoriteProject(SLUG, PROJECT_ID);

      expect(apiClient.post).toHaveBeenCalledWith(PROJECT_ROUTES.FAVORITE(SLUG, PROJECT_ID));
      expect(result).toEqual(project);
    });
  });

  describe('unfavoriteProject', () => {
    it('DELETE sur la route favorite', async () => {
      const project = { id: PROJECT_ID, isFavorite: false } as any;
      vi.mocked(apiClient.delete).mockResolvedValue(envelope(project));

      const result = await unfavoriteProject(SLUG, PROJECT_ID);

      expect(apiClient.delete).toHaveBeenCalledWith(PROJECT_ROUTES.FAVORITE(SLUG, PROJECT_ID));
      expect(result).toEqual(project);
    });
  });

  describe('deleteProject', () => {
    it('DELETE le projet', async () => {
      vi.mocked(apiClient.delete).mockResolvedValue(envelope(null));

      await deleteProject(SLUG, PROJECT_ID);

      expect(apiClient.delete).toHaveBeenCalledWith(PROJECT_ROUTES.DELETE(SLUG, PROJECT_ID));
    });

    it('propage l’erreur du client', async () => {
      vi.mocked(apiClient.delete).mockRejectedValue(new Error('forbidden'));
      await expect(deleteProject(SLUG, PROJECT_ID)).rejects.toThrow('forbidden');
    });
  });

  describe('listProjectMembers', () => {
    it('GET les membres', async () => {
      const members = [{ id: 1, userId: 10 }] as any;
      vi.mocked(apiClient.get).mockResolvedValue(envelope(members));

      const result = await listProjectMembers(SLUG, PROJECT_ID);

      expect(apiClient.get).toHaveBeenCalledWith(PROJECT_ROUTES.MEMBERS(SLUG, PROJECT_ID));
      expect(result).toEqual(members);
    });
  });

  describe('addProjectMember', () => {
    it('POST le payload d’ajout de membre', async () => {
      const payload = { email: 'a@b.c', role: 'MEMBER' as const };
      const member = { id: 1, userId: 10, role: 'MEMBER' } as any;
      vi.mocked(apiClient.post).mockResolvedValue(envelope(member));

      const result = await addProjectMember(SLUG, PROJECT_ID, payload);

      expect(apiClient.post).toHaveBeenCalledWith(PROJECT_ROUTES.MEMBERS(SLUG, PROJECT_ID), payload);
      expect(result).toEqual(member);
    });
  });

  describe('removeProjectMember', () => {
    it('DELETE le membre', async () => {
      vi.mocked(apiClient.delete).mockResolvedValue(envelope(null));

      await removeProjectMember(SLUG, PROJECT_ID, 99);

      expect(apiClient.delete).toHaveBeenCalledWith(PROJECT_ROUTES.MEMBER(SLUG, PROJECT_ID, 99));
    });
  });

  describe('listProjectTeams', () => {
    it('GET les équipes associées', async () => {
      const teams = [{ teamId: 3, name: 'Core' }] as any;
      vi.mocked(apiClient.get).mockResolvedValue(envelope(teams));

      const result = await listProjectTeams(SLUG, PROJECT_ID);

      expect(apiClient.get).toHaveBeenCalledWith(PROJECT_ROUTES.TEAMS(SLUG, PROJECT_ID));
      expect(result).toEqual(teams);
    });
  });

  describe('attachProjectTeam', () => {
    it('POST { teamId } sur la route teams', async () => {
      const team = { teamId: 3, name: 'Core' } as any;
      vi.mocked(apiClient.post).mockResolvedValue(envelope(team));

      const result = await attachProjectTeam(SLUG, PROJECT_ID, 3);

      expect(apiClient.post).toHaveBeenCalledWith(PROJECT_ROUTES.TEAMS(SLUG, PROJECT_ID), { teamId: 3 });
      expect(result).toEqual(team);
    });
  });

  describe('detachProjectTeam', () => {
    it('DELETE la route team', async () => {
      vi.mocked(apiClient.delete).mockResolvedValue(envelope(null));

      await detachProjectTeam(SLUG, PROJECT_ID, 3);

      expect(apiClient.delete).toHaveBeenCalledWith(PROJECT_ROUTES.TEAM(SLUG, PROJECT_ID, 3));
    });
  });

  describe('listProjectLabels', () => {
    it('GET les labels', async () => {
      const labels = [{ id: 1, name: 'bug' }] as any;
      vi.mocked(apiClient.get).mockResolvedValue(envelope(labels));

      const result = await listProjectLabels(SLUG, PROJECT_ID);

      expect(apiClient.get).toHaveBeenCalledWith(PROJECT_ROUTES.LABELS(SLUG, PROJECT_ID));
      expect(result).toEqual(labels);
    });
  });

  describe('createProjectLabel', () => {
    it('POST le payload de label', async () => {
      const payload = { name: 'bug', color: '#f00' };
      const label = { id: 1, ...payload } as any;
      vi.mocked(apiClient.post).mockResolvedValue(envelope(label));

      const result = await createProjectLabel(SLUG, PROJECT_ID, payload);

      expect(apiClient.post).toHaveBeenCalledWith(PROJECT_ROUTES.LABELS(SLUG, PROJECT_ID), payload);
      expect(result).toEqual(label);
    });
  });

  describe('fileNameFromDisposition', () => {
    it.each([
      ['attachment; filename="APO-2026-10-20.taskforce.zip"', 'APO-2026-10-20.taskforce.zip'],
      ["attachment; filename*=UTF-8''APO%20file.zip", 'APO file.zip'],
      ['attachment', null],
      [undefined, null],
    ])('lit %s', (header, expected) => {
      expect(fileNameFromDisposition(header)).toBe(expected);
    });
  });

  describe('downloadProjectBundle', () => {
    it('télécharge le zip sous le nom donné par le serveur, sans délai maximal, avec la progression', async () => {
      const blob = new Blob(['PK']);
      vi.mocked(apiClient.get).mockImplementation(async (_url, config) => {
        config?.onDownloadProgress?.({ loaded: 5, total: 10 } as any);
        return { data: blob, headers: { 'content-disposition': 'attachment; filename="APO-2026-10-20.taskforce.zip"' } } as any;
      });
      const createObjectURL = vi.fn(() => 'blob:project');
      const revokeObjectURL = vi.fn();
      Object.assign(URL, { createObjectURL, revokeObjectURL });
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      const progress = vi.fn();

      await downloadProjectBundle(SLUG, PROJECT_ID, progress);

      expect(apiClient.get).toHaveBeenCalledWith(PROJECT_ROUTES.BUNDLE(SLUG, PROJECT_ID),
        expect.objectContaining({ responseType: 'blob', timeout: 0 }));
      expect(progress).toHaveBeenCalledWith(50);
      expect(createObjectURL).toHaveBeenCalledWith(blob);
      expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('APO-2026-10-20.taskforce.zip');
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:project');
      click.mockRestore();
    });

    it("prend un nom par défaut quand le serveur n'en donne pas", async () => {
      vi.mocked(apiClient.get).mockResolvedValue({ data: new Blob(['PK']), headers: {} } as any);
      Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      await downloadProjectBundle(SLUG, PROJECT_ID);

      expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe(`project-${PROJECT_ID}.taskforce.zip`);
      click.mockRestore();
    });
  });

  describe('importProjectBundle', () => {
    it('POST le fichier tel quel en application/zip et rend le projet créé', async () => {
      const file = new Blob(['PK'], { type: 'application/zip' });
      const project = { id: 9, name: 'Apollo' } as any;
      vi.mocked(apiClient.post).mockImplementation(async (_url, _body, config) => {
        config?.onUploadProgress?.({ loaded: 1, total: 4 } as any);
        return envelope(project) as any;
      });
      const progress = vi.fn();

      const result = await importProjectBundle(SLUG, file, 'someone-else', progress);

      expect(apiClient.post).toHaveBeenCalledWith(PROJECT_ROUTES.IMPORT(SLUG), file, expect.objectContaining({
        // D'où la personne dit qu'il vient part avec le fichier.
        params: { from: 'someone-else' },
        headers: { 'Content-Type': 'application/zip' },
        timeout: 0,
      }));
      expect(progress).toHaveBeenCalledWith(25);
      expect(result).toEqual(project);
    });
  });

  describe('deleteProjectLabel', () => {
    it('DELETE le label', async () => {
      vi.mocked(apiClient.delete).mockResolvedValue(envelope(null));

      await deleteProjectLabel(SLUG, PROJECT_ID, 5);

      expect(apiClient.delete).toHaveBeenCalledWith(PROJECT_ROUTES.LABEL(SLUG, PROJECT_ID, 5));
    });
  });
});
