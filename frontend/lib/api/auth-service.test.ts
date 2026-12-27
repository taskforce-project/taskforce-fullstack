import { describe, it, expect, beforeEach, vi } from 'vitest';
import { authService, SignInRefused } from './auth-service';
import * as client from './client';
import { AUTH_ROUTES } from '../config/api-routes';
import { getRegisterData, setRegisterData } from '../auth/register-storage';

// Mock apiClient
vi.mock('./client', () => ({
  apiClient: {
    post: vi.fn(),
    get: vi.fn(),
  },
  getErrorMessage: vi.fn((error: any) => error.message || 'An error occurred'),
}));

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] || null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
})();

Object.defineProperty(global, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

describe('authService - API Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
  });

  describe('login', () => {
    it('should login successfully with valid credentials', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'Login successful',
          data: {
            user: {
              id: '123',
              email: 'test@example.com',
              firstName: 'Test',
              lastName: 'User',
              role: 'USER' as const,
            },
            accessToken: 'mock-access-token',
            refreshToken: 'mock-refresh-token',
            expiresIn: 3600,
          },
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      const credentials = {
        email: 'test@example.com',
        password: 'Test@2024!',
      };

      const response = await authService.login(credentials);

      expect(response).toBeDefined();
      expect(response.user).toBeDefined();
      expect(response.user.email).toBe('test@example.com');
      expect(response.accessToken).toBe('mock-access-token');
      expect(response.refreshToken).toBe('mock-refresh-token');
      expect(response.expiresIn).toBe(3600);
      
      expect(client.apiClient.post).toHaveBeenCalledWith(AUTH_ROUTES.LOGIN, credentials);
    });

    it('should store tokens in localStorage on successful login', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'Login successful',
          data: {
            user: {
              id: '123',
              email: 'test@example.com',
              firstName: 'Test',
              lastName: 'User',
              role: 'USER' as const,
            },
            accessToken: 'mock-access-token',
            refreshToken: 'mock-refresh-token',
            expiresIn: 3600,
          },
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      const credentials = {
        email: 'test@example.com',
        password: 'Test@2024!',
      };

      await authService.login(credentials);

      expect(localStorageMock.setItem).toHaveBeenCalledWith('accessToken', 'mock-access-token');
      // Le refresh token n'est plus stocké côté JS : il vit dans un cookie HttpOnly posé par le backend.
      expect(localStorageMock.setItem).not.toHaveBeenCalledWith('refreshToken', expect.anything());
      expect(localStorageMock.setItem).toHaveBeenCalledWith('user', JSON.stringify(mockResponse.data.data.user));
    });

    it('should throw error when login fails', async () => {
      vi.mocked(client.apiClient.post).mockRejectedValue(new Error('Invalid credentials'));
      vi.mocked(client.getErrorMessage).mockReturnValue('Invalid credentials');

      const credentials = {
        email: 'wrong@example.com',
        password: 'WrongPassword',
      };

      await expect(authService.login(credentials)).rejects.toThrow('Invalid credentials');
    });

    it('says what helps next when the account has one more step', async () => {
      vi.mocked(client.apiClient.post).mockRejectedValueOnce(
        Object.assign(new Error('Finish it.'), { response: { status: 401, data: { message: 'Finish it.', data: { next: 'reset' } } } }),
      );

      const refusal = await authService.login({ email: 'a@b.co', password: 'x' }).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(SignInRefused);
      expect((refusal as SignInRefused).next).toBe('reset');
    });
  });

  describe('register', () => {
    it('should register successfully with valid data', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'Registration successful',
          data: {
            userId: 'mock-user-id',
            email: 'newuser@example.com',
          },
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      const registerData = {
        email: 'newuser@example.com',
        password: 'NewUser@2024!',
        firstName: 'New',
        lastName: 'User',
      };

      const response = await authService.register(registerData);

      expect(response).toBeDefined();
      expect(response.userId).toBe('mock-user-id');
      expect(response.email).toBe('newuser@example.com');
      
      expect(client.apiClient.post).toHaveBeenCalledWith(AUTH_ROUTES.REGISTER, registerData);
    });

    it('should throw error when registration fails', async () => {
      vi.mocked(client.apiClient.post).mockRejectedValue(new Error('Registration failed'));
      vi.mocked(client.getErrorMessage).mockReturnValue('Registration failed');

      const invalidData = {
        email: '',
        password: '',
        firstName: '',
        lastName: '',
      };

      await expect(authService.register(invalidData)).rejects.toThrow('Registration failed');
    });
  });

  describe('verifyOtp', () => {
    const signUp = {
      email: 'test@example.com',
      otpCode: '123456',
      password: 'Password123!',
      firstName: 'Test',
      lastName: 'User',
    };

    it('should verify OTP successfully with correct code', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'OTP verified successfully',
          data: {
            verified: true,
            message: 'OTP verified successfully',
            authData: {
              user: {
                id: '123',
                email: 'test@example.com',
                firstName: 'Test',
                lastName: 'User',
                role: 'USER' as const,
              },
              accessToken: 'access-token',
              refreshToken: 'refresh-token',
              expiresIn: 3600,
            },
          },
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      const response = await authService.verifyOtp(signUp);

      expect(response).toBeDefined();
      expect(response.verified).toBe(true);
      expect(response.message).toBe('OTP verified successfully');
      expect(response.authData).toBeDefined();
      expect(response.authData?.user.email).toBe('test@example.com');
      
      expect(client.apiClient.post).toHaveBeenCalledWith(AUTH_ROUTES.VERIFY_OTP, signUp);
    });

    it('should store tokens when OTP verification includes authData', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'OTP verified successfully',
          data: {
            verified: true,
            message: 'OTP verified successfully',
            authData: {
              user: {
                id: '123',
                email: 'test@example.com',
                firstName: 'Test',
                lastName: 'User',
                role: 'USER' as const,
              },
              accessToken: 'access-token',
              refreshToken: 'refresh-token',
              expiresIn: 3600,
            },
          },
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      await authService.verifyOtp(signUp);

      expect(localStorageMock.setItem).toHaveBeenCalledWith('accessToken', 'access-token');
      expect(localStorageMock.setItem).not.toHaveBeenCalledWith('refreshToken', expect.anything());
    });

    it('should fail with incorrect OTP code', async () => {
      vi.mocked(client.apiClient.post).mockRejectedValue(new Error('Invalid OTP code'));
      vi.mocked(client.getErrorMessage).mockReturnValue('Invalid OTP code');

      await expect(authService.verifyOtp({ ...signUp, otpCode: '000000' })).rejects.toThrow('Invalid OTP code');
    });
  });

  describe('resendOtp', () => {
    it('should resend OTP successfully', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'OTP resent successfully',
          data: {
            message: 'OTP resent successfully',
            expiresIn: 300,
          },
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      const response = await authService.resendOtp('test@example.com');

      expect(response).toBeDefined();
      expect(response.message).toBe('OTP resent successfully');
      expect(response.expiresIn).toBe(300);
      
      expect(client.apiClient.post).toHaveBeenCalledWith(AUTH_ROUTES.RESEND_OTP, {
        email: 'test@example.com',
      });
    });

    it('should throw error when resend fails', async () => {
      vi.mocked(client.apiClient.post).mockRejectedValue(new Error('Failed to resend OTP'));
      vi.mocked(client.getErrorMessage).mockReturnValue('Failed to resend OTP');

      await expect(authService.resendOtp('')).rejects.toThrow('Failed to resend OTP');
    });
  });

  describe('forgotPassword', () => {
    it('should send password reset link successfully', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'Password reset link sent',
          data: {},
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      const response = await authService.forgotPassword('test@example.com');

      expect(response).toBeDefined();
      expect(response.message).toBe('Password reset link sent');
      
      expect(client.apiClient.post).toHaveBeenCalledWith(AUTH_ROUTES.FORGOT_PASSWORD, {
        email: 'test@example.com',
      });
    });

    it('should throw error when forgot password fails', async () => {
      vi.mocked(client.apiClient.post).mockRejectedValue(new Error('Email not found'));
      vi.mocked(client.getErrorMessage).mockReturnValue('Email not found');

      await expect(authService.forgotPassword('unknown@example.com')).rejects.toThrow('Email not found');
    });
  });

  describe('resetPassword', () => {
    it('should reset password successfully with valid OTP', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'Password reset',
          data: {},
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      const response = await authService.resetPassword('test@example.com', '123456', 'NewPass@2024!');

      expect(response).toBeDefined();
      expect(response.message).toBe('Password reset');
      
      expect(client.apiClient.post).toHaveBeenCalledWith(AUTH_ROUTES.RESET_PASSWORD, {
        email: 'test@example.com',
        otpCode: '123456',
        newPassword: 'NewPass@2024!',
      });
    });

    it('should throw error with invalid OTP', async () => {
      vi.mocked(client.apiClient.post).mockRejectedValue(new Error('Invalid OTP code'));
      vi.mocked(client.getErrorMessage).mockReturnValue('Invalid OTP code');

      await expect(authService.resetPassword('test@example.com', '000000', 'NewPass@2024!')).rejects.toThrow('Invalid OTP code');
    });
  });

  describe('refreshToken', () => {
    it('should refresh access token successfully', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'Token refreshed',
          data: {
            accessToken: 'new-access-token',
            expiresIn: 3600,
          },
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      const response = await authService.refreshToken('refresh-token');

      expect(response).toBeDefined();
      expect(response.accessToken).toBe('new-access-token');
      expect(response.expiresIn).toBe(3600);
      
      expect(client.apiClient.post).toHaveBeenCalledWith(AUTH_ROUTES.REFRESH_TOKEN, {
        refreshToken: 'refresh-token',
      });
    });

    it('should store new access token in localStorage', async () => {
      const mockResponse = {
        data: {
          success: true,
          message: 'Token refreshed',
          data: {
            accessToken: 'new-access-token',
            expiresIn: 3600,
          },
        },
      };

      vi.mocked(client.apiClient.post).mockResolvedValue(mockResponse);

      await authService.refreshToken('refresh-token');

      expect(localStorageMock.setItem).toHaveBeenCalledWith('accessToken', 'new-access-token');
    });

    it('should throw error when refresh fails', async () => {
      vi.mocked(client.apiClient.post).mockRejectedValue(new Error('Invalid refresh token'));
      vi.mocked(client.getErrorMessage).mockReturnValue('Invalid refresh token');

      await expect(authService.refreshToken('invalid-token')).rejects.toThrow('Invalid refresh token');
    });
  });

  describe('logout', () => {
    it('should clear localStorage on logout', async () => {
      await authService.logout();

      expect(localStorageMock.removeItem).toHaveBeenCalledWith('accessToken');
      expect(localStorageMock.removeItem).toHaveBeenCalledWith('refreshToken');
      expect(localStorageMock.removeItem).toHaveBeenCalledWith('user');
    });

    it('should clear localStorage even if logout fails', async () => {
      // Force an error during logout
      try {
        await authService.logout();
      } catch {
        // Expected to clear storage even on error
      }

      expect(localStorageMock.removeItem).toHaveBeenCalled();
    });
  });

  describe('getCurrentUser', () => {
    it('should return user from localStorage', () => {
      const mockUser = {
        id: '123',
        email: 'test@example.com',
        firstName: 'Test',
        lastName: 'User',
        role: 'USER' as const,
      };

      localStorageMock.setItem('user', JSON.stringify(mockUser));
      vi.mocked(localStorageMock.getItem).mockReturnValue(JSON.stringify(mockUser));

      const user = authService.getCurrentUser();

      expect(user).toEqual(mockUser);
    });

    it('should return null when no user in localStorage', () => {
      vi.mocked(localStorageMock.getItem).mockReturnValue(null);

      const user = authService.getCurrentUser();

      expect(user).toBeNull();
    });
  });

  describe('isAuthenticated', () => {
    it('should return true when user and token exist', () => {
      vi.mocked(localStorageMock.getItem).mockImplementation((key: string) => {
        if (key === 'accessToken') return 'token';
        if (key === 'user') return '{"id":"123"}';
        return null;
      });

      const isAuth = authService.isAuthenticated();

      expect(isAuth).toBe(true);
    });

    it('should return false when no token', () => {
      vi.mocked(localStorageMock.getItem).mockReturnValue(null);

      const isAuth = authService.isAuthenticated();

      expect(isAuth).toBe(false);
    });
  });
});

describe('authService - couverture OAuth / challenge / fallbacks / garde-fous', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    // Isolation : un test précédent peut avoir surchargé getErrorMessage (clearAllMocks ne réinitialise
    // pas les implémentations) → on rétablit le comportement par défaut pour des assertions déterministes.
    vi.mocked(client.getErrorMessage).mockImplementation((e: any) => e?.message || 'An error occurred');
  });

  it('getChallenge renvoie le défi en cas de succès', async () => {
    const challenge = { token: 't', required: true, turnstileSiteKey: 'sk', turnstileRequired: true };
    vi.mocked(client.apiClient.get).mockResolvedValue({ data: { success: true, message: 'ok', data: challenge } } as any);
    await expect(authService.getChallenge()).resolves.toEqual(challenge);
  });

  it('getChallenge renvoie un défi inactif si le serveur est injoignable', async () => {
    vi.mocked(client.apiClient.get).mockRejectedValue(new Error('réseau'));
    await expect(authService.getChallenge()).resolves.toEqual({ token: '', required: false, turnstileSiteKey: '', turnstileRequired: false });
  });

  it("oauthAuthorizeUrl renvoie l'URL d'autorisation signée", async () => {
    vi.mocked(client.apiClient.get).mockResolvedValue({ data: { data: { authUrl: 'https://idp/auth?state=x' } } } as any);
    await expect(authService.oauthAuthorizeUrl('github', 'http://cb')).resolves.toBe('https://idp/auth?state=x');
  });

  it('oauthAuthorizeUrl propage une erreur', async () => {
    vi.mocked(client.apiClient.get).mockRejectedValue(new Error('boom'));
    await expect(authService.oauthAuthorizeUrl('github', 'http://cb')).rejects.toThrow('boom');
  });

  it('oauthCallback persiste les jetons et renvoie la session', async () => {
    const data = { user: { id: '1', email: 'a@b.co', firstName: 'A', lastName: 'B', role: 'USER' }, accessToken: 'at', refreshToken: 'rt', expiresIn: 3600 };
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { data } } as any);
    await expect(authService.oauthCallback({ code: 'c', state: 's', redirectUri: 'r' })).resolves.toEqual(data);
    expect(localStorageMock.setItem).toHaveBeenCalledWith('accessToken', 'at');
    expect(localStorageMock.setItem).not.toHaveBeenCalledWith('refreshToken', expect.anything());
  });

  it('oauthCallback propage une erreur', async () => {
    vi.mocked(client.apiClient.post).mockRejectedValue(new Error('bad-code'));
    const refusal = authService.oauthCallback({ code: 'c', state: 's', redirectUri: 'r' });
    await expect(refusal).rejects.toThrow('bad-code');
    await expect(refusal).rejects.not.toBeInstanceOf(SignInRefused);
  });

  it.each(['register', 'reset'] as const)('oauthCallback dit la suite « %s » que le refus propose', async (next) => {
    vi.mocked(client.apiClient.post).mockRejectedValue(
      Object.assign(new Error('Refused.'), { response: { status: 400, data: { message: 'Refused.', data: { next } } } }),
    );
    const refusal = authService.oauthCallback({ code: 'c', state: 's', redirectUri: 'r' });
    await expect(refusal).rejects.toBeInstanceOf(SignInRefused);
    await expect(refusal).rejects.toMatchObject({ message: 'Refused.', next });
  });

  it('oauthCallback ignore une suite inconnue', async () => {
    vi.mocked(client.apiClient.post).mockRejectedValue(
      Object.assign(new Error('Refused.'), { response: { status: 400, data: { message: 'Refused.', data: { next: 'elsewhere' } } } }),
    );
    await expect(authService.oauthCallback({ code: 'c', state: 's', redirectUri: 'r' })).rejects.not.toBeInstanceOf(SignInRefused);
  });

  it("oauthCallback ne persiste rien quand le 2FA est requis (OSS-1.1)", async () => {
    const data = { twoFactorRequired: true, twoFactorChallenge: 'sealed' };
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { data } } as any);
    await expect(authService.oauthCallback({ code: 'c', state: 's', redirectUri: 'r' })).resolves.toEqual(data);
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
  });

  it('oauthTwoFactor échange défi + code contre la session et la persiste', async () => {
    const data = { user: { id: '1', email: 'a@b.co', firstName: 'A', lastName: 'B', role: 'USER' }, accessToken: 'at', expiresIn: 3600 };
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { data } } as any);
    await expect(authService.oauthTwoFactor({ challenge: 'sealed', totp: '123456' })).resolves.toEqual(data);
    expect(client.apiClient.post).toHaveBeenCalledWith(AUTH_ROUTES.OAUTH_TWO_FACTOR, { challenge: 'sealed', totp: '123456' });
    expect(localStorageMock.setItem).toHaveBeenCalledWith('accessToken', 'at');
  });

  it('oauthTwoFactor propage une erreur', async () => {
    vi.mocked(client.apiClient.post).mockRejectedValue(new Error('bad-totp'));
    await expect(authService.oauthTwoFactor({ challenge: 'sealed', totp: '000000' })).rejects.toThrow('bad-totp');
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
  });

  it('passkeySignInOptions renvoie le défi, sans toast global quand il est demandé en fond', async () => {
    const challenge = { requestId: 'req-1', options: { challenge: 'c' } };
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { data: challenge } } as any);

    await expect(authService.passkeySignInOptions()).resolves.toEqual(challenge);
    expect(client.apiClient.post).toHaveBeenLastCalledWith(AUTH_ROUTES.PASSKEY_OPTIONS, undefined, { silentError: false });

    await authService.passkeySignInOptions(true);
    expect(client.apiClient.post).toHaveBeenLastCalledWith(AUTH_ROUTES.PASSKEY_OPTIONS, undefined, { silentError: true });
  });

  it('passkeySignInOptions propage une erreur', async () => {
    vi.mocked(client.apiClient.post).mockRejectedValue(new Error('too-many'));
    await expect(authService.passkeySignInOptions()).rejects.toThrow('too-many');
  });

  it('passkeySignIn échange la réponse du navigateur contre la session et la persiste', async () => {
    const data = { user: { id: '1', email: 'a@b.co', firstName: 'A', lastName: 'B', role: 'USER' }, accessToken: 'at', expiresIn: 3600 };
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { data } } as any);
    const payload = { requestId: 'req-1', credential: { id: 'abc' } };

    await expect(authService.passkeySignIn(payload)).resolves.toEqual(data);
    expect(client.apiClient.post).toHaveBeenCalledWith(AUTH_ROUTES.PASSKEY_LOGIN, payload);
    expect(localStorageMock.setItem).toHaveBeenCalledWith('accessToken', 'at');
  });

  it('passkeySignIn propage une erreur sans rien persister', async () => {
    vi.mocked(client.apiClient.post).mockRejectedValue(new Error('refused'));
    await expect(authService.passkeySignIn({ requestId: 'req-1', credential: {} })).rejects.toThrow('refused');
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
  });

  it('forgotPassword retombe sur un message par défaut si le serveur ne renvoie rien', async () => {
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { message: '' } } as any);
    await expect(authService.forgotPassword('a@b.co')).resolves.toEqual({ message: 'Email sent' });
  });

  it('resetPassword retombe sur un message par défaut si le serveur ne renvoie rien', async () => {
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { message: '' } } as any);
    await expect(authService.resetPassword('a@b.co', '123456', 'New@Pass1')).resolves.toEqual({ message: 'Password reset' });
  });

  it("logout purge le localStorage même si l'appel serveur échoue", async () => {
    vi.mocked(client.apiClient.post).mockRejectedValue(new Error('session déjà expirée'));
    await authService.logout();
    expect(localStorageMock.removeItem).toHaveBeenCalledWith('accessToken');
    expect(localStorageMock.removeItem).toHaveBeenCalledWith('refreshToken');
    expect(localStorageMock.removeItem).toHaveBeenCalledWith('user');
  });

  it('getCurrentUser renvoie null si le JSON stocké est corrompu', () => {
    localStorageMock.setItem('user', '{ceci-nest-pas-du-json');
    expect(authService.getCurrentUser()).toBeNull();
  });
});

// Une inscription de cet onglet qui attend son code garde le mot de passe choisi : toute connexion réussie l'efface.
describe('authService - a sign-in forgets the sign-up that waited for its code', () => {
  const session = { user: { id: '1', email: 'a@b.co', firstName: 'A', lastName: 'B' }, accessToken: 'at', expiresIn: 3600 };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    setRegisterData({ firstName: 'A', lastName: 'B', email: 'a@b.co', password: 'Password123!', codeSentTo: 'a@b.co' });
  });

  it.each([
    ['a password', () => authService.login({ email: 'a@b.co', password: 'x' })],
    ['GitHub or Google', () => authService.oauthCallback({ code: 'c', state: 's', redirectUri: 'r' })],
    ['a second factor after GitHub or Google', () => authService.oauthTwoFactor({ challenge: 'sealed', totp: '123456' })],
    ['a passkey', () => authService.passkeySignIn({ requestId: 'req-1', credential: {} })],
  ])('with %s', async (_way, signIn) => {
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { data: session } } as never);

    await signIn();

    expect(getRegisterData()).toBeNull();
  });

  it('with the session a code opens', async () => {
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { data: { verified: true, message: 'ok', authData: session } } } as never);

    await authService.verifyOtp({ email: 'a@b.co', otpCode: '123456', password: 'x', firstName: 'A', lastName: 'B' });

    expect(getRegisterData()).toBeNull();
  });

  it('but not before its second factor is typed', async () => {
    vi.mocked(client.apiClient.post).mockResolvedValue({ data: { data: { twoFactorRequired: true } } } as never);

    await authService.login({ email: 'a@b.co', password: 'x' });

    expect(getRegisterData()).not.toBeNull();
  });
});
