import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useRouter } from 'next/navigation';

/**
 * Le build du service en ligne (NEXT_PUBLIC_ACCOUNT_ONLY=true) : il ne sert que le compte, le travail vit dans l'app
 * desktop. Pas d'onboarding en ligne : un compte qui ne l'a pas fait n'y est jamais renvoyé.
 */
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(),
  usePathname: vi.fn(() => globalThis.location?.pathname ?? '/'),
}));

vi.mock('../api/auth-service', () => ({
  authService: {
    login: vi.fn(),
    logout: vi.fn(),
    getCurrentUser: vi.fn(() => null),
    isAuthenticated: vi.fn(),
  },
}));

vi.mock('../store/user-store', () => ({
  useUserStore: () => ({ fetchMe: vi.fn(async () => null), setUser: vi.fn(), clearUser: vi.fn() }),
}));

vi.stubEnv('NEXT_PUBLIC_ACCOUNT_ONLY', 'true');
const { AuthProvider, useAuth } = await import('./auth-context');
const { authService } = await import('../api/auth-service');

const ADA = {
  id: '1',
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Lovelace',
  onboardingCompleted: false,
};

describe('AuthContext in the account-only build of the online service', () => {
  const router = { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useRouter).mockReturnValue(router as unknown as ReturnType<typeof useRouter>);
    vi.mocked(authService.isAuthenticated).mockReturnValue(true);
    vi.mocked(authService.getCurrentUser).mockReturnValue(ADA as unknown as ReturnType<typeof authService.getCurrentUser>);
  });

  it('never sends an account that has not done the onboarding to it', async () => {
    vi.stubGlobal('location', { pathname: '/' });
    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(router.replace).not.toHaveBeenCalledWith('/onboarding');
  });

  it('leaves the sign-in page for the account page', async () => {
    vi.stubGlobal('location', { pathname: '/auth/login' });
    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/account'));
    expect(router.replace).not.toHaveBeenCalledWith('/onboarding');
  });
});
