import { create } from "zustand";
import type {
  Workspace,
  WorkspaceMember,
  UpdateWorkspacePayload,
  CreateWorkspacePayload,
  InviteMemberPayload,
  UpdateMemberRolePayload,
} from "../api/workspace-service";
import type { BundleFrom } from "../api/project-service";
import {
  listWorkspaces,
  createWorkspace as createWorkspaceApi,
  getWorkspaceBySlug,
  updateWorkspace,
  getWorkspaceMembers,
  inviteMember,
  updateMemberRole,
  removeMember,
  deleteWorkspace as deleteWorkspaceApi,
  importWorkspaceBundle,
} from "../api/workspace-service";
import { getErrorMessage } from "../api/client";

interface WorkspaceState {
  /** Liste de tous les workspaces de l'utilisateur */
  workspaces: Workspace[];
  /** Workspace actuellement actif (déterminé par le slug dans l'URL) */
  activeWorkspace: Workspace | null;
  members: WorkspaceMember[];
  isLoading: boolean;
  membersLoading: boolean;
  /** Message d'échec du dernier chargement des membres (null si OK) - distingue « aucun membre » de « échec ». */
  membersError: string | null;
  /** true une fois que fetchWorkspaces a été appelé au moins une fois */
  workspacesLoaded: boolean;

  /** Charge tous les workspaces de l'utilisateur */
  fetchWorkspaces: () => Promise<Workspace[]>;

  /** Charge un workspace par son slug et le définit comme actif */
  setActiveBySlug: (slug: string) => Promise<Workspace | null>;

  /** Crée un nouveau workspace */
  createWorkspace: (payload: CreateWorkspacePayload) => Promise<Workspace | null>;

  /**
   * Crée un nouvel espace depuis un fichier d'espace TaskForce et l'ajoute à la liste. `null` si l'import échoue : le
   * message du serveur est dans `importError`.
   */
  importWorkspace: (file: Blob, from: BundleFrom, onProgress?: (pct: number) => void) => Promise<Workspace | null>;
  importError: string | null;

  /** Met à jour les infos du workspace actif */
  updateWorkspaceInfo: (payload: UpdateWorkspacePayload) => Promise<Workspace | null>;

  /** Supprime un workspace (OWNER) et le retire de l'état. Retourne le slug d'un workspace restant. */
  deleteCurrentWorkspace: (slug: string) => Promise<string | null>;

  /** Charge la liste des membres du workspace actif */
  fetchMembers: () => Promise<WorkspaceMember[]>;

  /** Invite un membre par email */
  invite: (payload: InviteMemberPayload) => Promise<WorkspaceMember | null>;

  /** Change le rôle d'un membre */
  changeRole: (memberId: number, payload: UpdateMemberRolePayload) => Promise<WorkspaceMember | null>;

  /** Retire un membre */
  kick: (memberId: number) => Promise<void>;

  clearWorkspace: () => void;

  // Rétrocompatibilité
  workspace: Workspace | null;
  setWorkspace: (workspace: Workspace | null) => void;
  fetchWorkspace: () => Promise<Workspace | null>;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  workspaces: [],
  activeWorkspace: null,
  workspace: null, // alias pour activeWorkspace (rétrocompatibilité)
  members: [],
  isLoading: false,
  membersLoading: false,
  membersError: null,
  workspacesLoaded: false,

  clearWorkspace: () => set({ workspaces: [], activeWorkspace: null, workspace: null, members: [], membersError: null, workspacesLoaded: false }),

  setWorkspace: (workspace) => set({ workspace, activeWorkspace: workspace }),
  fetchWorkspaces: async () => {
    set({ isLoading: true });
    try {
      const workspaces = await listWorkspaces();
      set({ workspaces, isLoading: false, workspacesLoaded: true });
      return workspaces;
    } catch {
      set({ isLoading: false, workspacesLoaded: true });
      return [];
    }
  },

  setActiveBySlug: async (slug: string) => {
    // D'abord chercher dans le cache local
    const cached = get().workspaces.find((w) => w.slug === slug);
    if (cached) {
      set({ activeWorkspace: cached, workspace: cached });
      return cached;
    }
    // Sinon charger depuis l'API
    set({ isLoading: true });
    try {
      const workspace = await getWorkspaceBySlug(slug);
      set((state) => ({
        activeWorkspace: workspace,
        workspace: workspace,
        workspaces: state.workspaces.some((w) => w.slug === slug)
          ? state.workspaces.map((w) => (w.slug === slug ? workspace : w))
          : [...state.workspaces, workspace],
        isLoading: false,
      }));
      return workspace;
    } catch {
      set({ isLoading: false });
      return null;
    }
  },

  importError: null,

  importWorkspace: async (file, from, onProgress) => {
    set({ importError: null });
    try {
      const workspace = await importWorkspaceBundle(file, from, onProgress);
      set((state) => ({ workspaces: [...state.workspaces, workspace] }));
      return workspace;
    } catch (err) {
      set({ importError: getErrorMessage(err) });
      return null;
    }
  },

  createWorkspace: async (payload) => {
    try {
      const workspace = await createWorkspaceApi(payload);
      set((state) => ({ workspaces: [...state.workspaces, workspace] }));
      return workspace;
    } catch {
      return null;
    }
  },

  updateWorkspaceInfo: async (payload) => {
    const slug = get().activeWorkspace?.slug;
    if (!slug) return null;
    set({ isLoading: true });
    try {
      const workspace = await updateWorkspace(slug, payload);
      set((state) => ({
        activeWorkspace: workspace,
        workspace: workspace,
        workspaces: state.workspaces.map((w) => (w.slug === slug ? workspace : w)),
        isLoading: false,
      }));
      return workspace;
    } catch {
      set({ isLoading: false });
      return null;
    }
  },

  deleteCurrentWorkspace: async (slug) => {
    await deleteWorkspaceApi(slug);
    const remaining = get().workspaces.filter((w) => w.slug !== slug);
    const wasActive = get().activeWorkspace?.slug === slug;
    const nextActive = wasActive ? (remaining[0] ?? null) : get().activeWorkspace;
    set({
      workspaces: remaining,
      activeWorkspace: nextActive,
      workspace: nextActive,
      members: wasActive ? [] : get().members,
    });
    return remaining[0]?.slug ?? null;
  },

  fetchMembers: async () => {
    const slug = get().activeWorkspace?.slug;
    if (!slug) return [];
    set({ membersLoading: true, membersError: null });
    try {
      const members = await getWorkspaceMembers(slug);
      set({ members, membersLoading: false });
      return members;
    } catch {
      set({ membersLoading: false, membersError: "Could not load members." });
      return [];
    }
  },

  invite: async (payload) => {
    const slug = get().activeWorkspace?.slug;
    if (!slug) return null;
    try {
      const member = await inviteMember(slug, payload);
      set((state) => ({ members: [...state.members, member] }));
      return member;
    } catch {
      return null;
    }
  },

  changeRole: async (memberId, payload) => {
    const slug = get().activeWorkspace?.slug;
    if (!slug) return null;
    try {
      const updated = await updateMemberRole(slug, memberId, payload);
      set((state) => ({
        members: state.members.map((m) => (m.id === memberId ? updated : m)),
      }));
      return updated;
    } catch {
      return null;
    }
  },

  kick: async (memberId) => {
    const slug = get().activeWorkspace?.slug;
    if (!slug) return;
    await removeMember(slug, memberId);
    set((state) => ({
      members: state.members.filter((m) => m.id !== memberId),
    }));
  },

  // Rétrocompatibilité
  fetchWorkspace: async () => {
    const workspaces = await get().fetchWorkspaces();
    const first = workspaces[0] ?? null;
    if (first) set({ activeWorkspace: first, workspace: first });
    return first;
  },
}));

