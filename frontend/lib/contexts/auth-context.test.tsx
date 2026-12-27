import { describe, it, expect, beforeEach, vi } from 'vitest';
import { waitFor, renderHook, act } from '@testing-library/react';
import { AuthProvider, useAuth, useRequireAuth } from './auth-context';
import * as authService from '../api/auth-service';
import { useRouter } from 'next/navigation';

// Mock dependencies
// `usePathname` doit être fourni : le composant l'utilise (garde d'onboarding / sortie de /auth/login)
// avec un repli `?? globalThis.location.pathname`. On le fait renvoyer le pathname stubbé par chaque
// test (`vi.stubGlobal('location', …)`) → les cas de redirection restent pilotés comme avant.
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(),
  usePathname: vi.fn(() => globalThis.location?.pathname ?? '/'),
}));

vi.mock('../api/auth-service', () => ({
  authService: {
    login: vi.fn(),
    logout: vi.fn(),
    getCurrentUser: vi.fn(),
    isAuthenticated: vi.fn(),
    passkeySignInOptions: vi.fn(),
    passkeySignIn: vi.fn(),
  },
}));

const { mockGetPasskey } = vi.hoisted(() => ({ mockGetPasskey: vi.fn() }));
vi.mock('../auth/passkeys', () => ({ getPasskey: mockGetPasskey }));

describe('AuthContext', () => {
  const mockRouter = {
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
  };

  const mockUser = {
    id: '123',
    email: 'test@example.com',
    firstName: 'Test',
    lastName: 'User',
    role: 'USER' as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useRouter).mockReturnValue(mockRouter as unknown as ReturnType<typeof useRouter>);
    vi.stubGlobal('location', { pathname: '/dashboard' });
    // Le contexte gate désormais l'init sur isAuthenticated() (présence d'un token) PUIS getCurrentUser().
    // On laisse getCurrentUser() piloter l'état (intention historique des tests) → token présent par défaut.
    vi.mocked(authService.authService.isAuthenticated).mockReturnValue(true);
  });

  describe('AuthProvider', () => {
    it('should initialize with user from localStorage', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(mockUser);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.user).toEqual(mockUser);
      expect(result.current.isAuthenticated).toBe(true);
    });

    it('should initialize with no user when localStorage is empty', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(null);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.user).toBeNull();
      expect(result.current.isAuthenticated).toBe(false);
    });

    it('should redirect to home when authenticated on login page', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(mockUser);
      vi.stubGlobal('location', { pathname: '/auth/login' });

      renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      // Le contexte redirige la page login authentifiée vers la racine ("/"), qui route ensuite.
      await waitFor(() => {
        expect(mockRouter.replace).toHaveBeenCalledWith('/');
      });
    });

    it('should not auto-redirect when authenticated on home page', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(mockUser);
      vi.stubGlobal('location', { pathname: '/' });

      renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(mockRouter.replace).not.toHaveBeenCalled();
      });
    });

    it('should not redirect when on other pages', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(mockUser);
      vi.stubGlobal('location', { pathname: '/dashboard' });

      renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(mockRouter.replace).not.toHaveBeenCalled();
      });
    });
  });

  describe('login', () => {
    it('should login successfully and update user state', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(null);
      vi.mocked(authService.authService.login).mockResolvedValue({
        user: mockUser,
        accessToken: 'token',
        refreshToken: 'refresh',
        expiresIn: 3600,
      });

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        await result.current.login({
          email: 'test@example.com',
          password: 'password',
        });
      });

      expect(result.current.user).toEqual(mockUser);
      expect(result.current.isAuthenticated).toBe(true);
    });

    it('should handle login failure', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(null);
      vi.mocked(authService.authService.login).mockRejectedValue(
        new Error('Invalid credentials')
      );

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await expect(async () => {
        await act(async () => {
          await result.current.login({
            email: 'wrong@example.com',
            password: 'wrong',
          });
        });
      }).rejects.toThrow('Invalid credentials');

      expect(result.current.user).toBeNull();
      expect(result.current.isAuthenticated).toBe(false);
    });
  });

  describe('loginWithPasskey', () => {
    const challenge = { requestId: 'req-1', options: { challenge: 'c' } };

    async function signedOut() {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(null);
      const hook = renderHook(() => useAuth(), { wrapper: AuthProvider });
      await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
      return hook.result;
    }

    it('signs in with the passkey picked in the browser', async () => {
      vi.mocked(authService.authService.passkeySignInOptions).mockResolvedValue(challenge);
      mockGetPasskey.mockResolvedValue({ id: 'abc' });
      vi.mocked(authService.authService.passkeySignIn).mockResolvedValue({ user: mockUser, accessToken: 'at', expiresIn: 3600 });
      const result = await signedOut();

      await act(async () => {
        await expect(result.current.loginWithPasskey()).resolves.toMatchObject({ accessToken: 'at' });
      });

      expect(mockGetPasskey).toHaveBeenCalledWith(challenge.options, {});
      expect(authService.authService.passkeySignIn).toHaveBeenCalledWith({ requestId: 'req-1', credential: { id: 'abc' } });
      expect(result.current.user).toEqual(mockUser);
    });

    it('opens nothing when the person closes the passkey window', async () => {
      vi.mocked(authService.authService.passkeySignInOptions).mockResolvedValue(challenge);
      mockGetPasskey.mockResolvedValue(null);
      const result = await signedOut();

      await act(async () => {
        await expect(result.current.loginWithPasskey()).resolves.toBeNull();
      });

      expect(authService.authService.passkeySignIn).not.toHaveBeenCalled();
      expect(result.current.user).toBeNull();
    });

    it('stays quiet when the email field cannot get a challenge', async () => {
      vi.mocked(authService.authService.passkeySignInOptions).mockRejectedValue(new Error('offline'));
      const result = await signedOut();
      const signal = new AbortController().signal;

      await act(async () => {
        await expect(result.current.loginWithPasskey({ conditional: true, signal })).resolves.toBeNull();
      });

      expect(authService.authService.passkeySignInOptions).toHaveBeenCalledWith(true);
      expect(mockGetPasskey).not.toHaveBeenCalled();
    });

    it('reports a missing challenge when the person asked for a passkey', async () => {
      vi.mocked(authService.authService.passkeySignInOptions).mockRejectedValue(new Error('offline'));
      const result = await signedOut();

      await act(async () => {
        await expect(result.current.loginWithPasskey()).rejects.toThrow('offline');
      });
    });
  });

  describe('logout', () => {
    it('should logout successfully and redirect', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(mockUser);
      vi.mocked(authService.authService.logout).mockResolvedValue();

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        await result.current.logout();
      });

      expect(result.current.user).toBeNull();
      expect(result.current.isAuthenticated).toBe(false);
      // QA2 : rechargement dur (`window.location`) et non `router.push`. Une navigation cliente
      // laisserait vivants les stores Zustand, qui sont des singletons au niveau module - deux
      // comptes successifs sur le même navigateur mélangeraient leurs caches (403, intégrations
      // fantômes). Seul un rechargement complet les détruit.
      expect(window.location.href).toBe('/auth/login');
      expect(mockRouter.push).not.toHaveBeenCalled();
    });

    it('should handle logout errors gracefully', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(mockUser);
      vi.mocked(authService.authService.logout).mockRejectedValue(
        new Error('Logout failed')
      );

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      try {
        await act(async () => {
          await result.current.logout();
        });
      } catch {
        // Expected to throw
      }

      // La déconnexion doit aboutir même si l'appel serveur échoue : l'état client est purgé et le
      // rechargement dur a lieu dans les deux branches.
      expect(window.location.href).toBe('/auth/login');
    });
  });

  describe('refreshUser', () => {
    it('should refresh user from localStorage', async () => {
      vi.mocked(authService.authService.getCurrentUser)
        .mockReturnValueOnce(null)
        .mockReturnValueOnce(mockUser);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.user).toBeNull();

      // refreshUser est async (tente fetchMe() puis retombe sur getCurrentUser()) → il faut l'attendre.
      await act(async () => {
        await result.current.refreshUser();
      });

      expect(result.current.user).toEqual(mockUser);
      expect(result.current.isAuthenticated).toBe(true);
    });
  });

  describe('useAuth hook', () => {
    it('should throw error when used outside AuthProvider', () => {
      // Suppress console.error for this test
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(() => {
        renderHook(() => useAuth());
      }).toThrow('useAuth must be used within an AuthProvider');

      consoleSpy.mockRestore();
    });

    it('should return auth context when used inside AuthProvider', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(mockUser);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current).toHaveProperty('user');
      expect(result.current).toHaveProperty('isAuthenticated');
      expect(result.current).toHaveProperty('isLoading');
      expect(result.current).toHaveProperty('login');
      expect(result.current).toHaveProperty('logout');
      expect(result.current).toHaveProperty('refreshUser');
    });
  });

  describe('useRequireAuth hook', () => {
    it('should not redirect when authenticated', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(mockUser);

      const { result } = renderHook(
        () => useRequireAuth(),
        {
          wrapper: AuthProvider,
        }
      );

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.isAuthenticated).toBe(true);
      expect(mockRouter.push).not.toHaveBeenCalled();
    });

    it('should redirect to login when not authenticated', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(null);

      renderHook(
        () => useRequireAuth(),
        {
          wrapper: AuthProvider,
        }
      );

      await waitFor(() => {
        expect(mockRouter.push).toHaveBeenCalledWith('/auth/login');
      });
    });

    it('should redirect to custom route when not authenticated', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(null);

      renderHook(
        () => useRequireAuth('/custom-login'),
        {
          wrapper: AuthProvider,
        }
      );

      await waitFor(() => {
        expect(mockRouter.push).toHaveBeenCalledWith('/custom-login');
      });
    });

    it('should eventually redirect when not authenticated', async () => {
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue(null);

      const { result } = renderHook(
        () => useRequireAuth(),
        {
          wrapper: AuthProvider,
        }
      );

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // Should redirect after loading completes
      expect(mockRouter.push).toHaveBeenCalledWith('/auth/login');
    });
  });

  describe('init & redirections', () => {
    it("reste non authentifié quand aucun token n'est présent", async () => {
      vi.mocked(authService.authService.isAuthenticated).mockReturnValue(false);

      const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.user).toBeNull();
      expect(result.current.isAuthenticated).toBe(false);
    });

    it("force /onboarding tant que l'onboarding n'est pas terminé", async () => {
      vi.stubGlobal('location', { pathname: '/dashboard' });
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue({ ...mockUser, onboardingCompleted: false });

      renderHook(() => useAuth(), { wrapper: AuthProvider });

      await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/onboarding'));
    });

    it("leaves Stripe's return page in place, after a payment made from the desktop app", async () => {
      vi.stubGlobal('location', { pathname: '/billing/done' });
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue({ ...mockUser, onboardingCompleted: false });

      const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockRouter.replace).not.toHaveBeenCalled();
    });

    it("depuis /auth/login, route vers l'app quand l'onboarding est fait", async () => {
      vi.stubGlobal('location', { pathname: '/auth/login' });
      vi.mocked(authService.authService.getCurrentUser).mockReturnValue({ ...mockUser, onboardingCompleted: true });

      renderHook(() => useAuth(), { wrapper: AuthProvider });

      await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'));
    });
  });
});
