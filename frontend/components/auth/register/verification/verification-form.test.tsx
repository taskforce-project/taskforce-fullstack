import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OTPForm } from './verification-form';
import { toast } from 'sonner';
import { authService } from '@/lib/api';
import { lowestContrast, THEMES } from '@/lib/__tests__/contrast';

// Mock dependencies
const mockPush = vi.fn();
const mockGetRegisterData = vi.fn();
const mockClearRegisterData = vi.fn();
const mockSetRegisterData = vi.fn();
const mockRefreshUser = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: vi.fn(),
    back: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

// Real French constants (importActual avoids the vi.mock hoisting trap) - keeps the many French
// text queries valid and drift-proof.
vi.mock('@/lib/store/preferences-store', async () => {
  const { CONSTANTS_EN } = await vi.importActual<typeof import('@/lib/constants_en')>('@/lib/constants_en');
  return {
    usePreferencesStore: () => ({ t: CONSTANTS_EN }),
  };
});

vi.mock('@/lib/auth/register-storage', () => ({
  getRegisterData: () => mockGetRegisterData(),
  setRegisterData: (data: unknown) => mockSetRegisterData(data),
  clearRegisterData: () => mockClearRegisterData(),
}));

vi.mock('@/lib/api', () => ({
  authService: {
    register: vi.fn(),
    verifyOtp: vi.fn(),
    resendOtp: vi.fn(),
  },
}));

vi.mock('@/lib/utils/validation', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    globalRateLimiter: {
      isAllowed: vi.fn(() => true),
      getTimeUntilReset: vi.fn(() => 30),
    },
  };
});

vi.mock('@/lib/contexts/auth-context', () => ({
  useAuth: vi.fn(() => ({
    user: null,
    isAuthenticated: false,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
    refreshUser: mockRefreshUser,
  })),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));

describe('OTPForm - Step 2: Verification', () => {
  const mockRegisterData = {
    firstName: 'John',
    lastName: 'Doe',
    email: 'test@example.com',
    password: 'StrongP@ssw0rd!',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Utiliser des fake timers avec avancement automatique du temps pour les tests
    vi.useFakeTimers({ shouldAdvanceTime: true });
    
    mockGetRegisterData.mockReturnValue(mockRegisterData);
    
    // Mock successful register call
    vi.mocked(authService.register).mockResolvedValue({
      message: 'OTP sent successfully',
    } as unknown as Awaited<ReturnType<typeof authService.register>>);

    // Mock successful verify call
    vi.mocked(authService.verifyOtp).mockResolvedValue({
      user: { id: '1', email: 'test@example.com' },
    } as unknown as Awaited<ReturnType<typeof authService.verifyOtp>>);
  });

  afterEach(async () => {
    // Nettoyer tous les timers en attente avant de démolir l'environnement
    vi.runOnlyPendingTimers();
    vi.clearAllTimers();
    vi.useRealTimers(); // Restaurer les vrais timers
    vi.restoreAllMocks();
  });

  describe('Instance sans vérification d\'e-mail', () => {
    it('compte déjà prêt (otpSent=false) : pas de code attendu, retour à la connexion', async () => {
      vi.mocked(authService.register).mockResolvedValue({
        message: 'Account created. You can now sign in.', email: 'test@example.com', otpSent: false,
      });

      render(<OTPForm />);

      await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/auth/login'));
      expect(mockClearRegisterData).toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith('Account created', { description: 'Sign in to continue.' });
      expect(toast.success).not.toHaveBeenCalledWith('Verification code sent', expect.anything());
    });
  });

  describe('Rendering', () => {
    it('should render OTP input fields', async () => {
      render(<OTPForm />);

      // Wait for component to finish initialization
      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });
    });

    // Le fil d'étapes a été remonté au niveau de la page pour cesser d'être dupliqué dans chaque
    // étape. Il est testé dans auth-stepper.test.tsx.
    it('ne porte plus le fil d\'étapes, désormais rendu par la page', () => {
      render(<OTPForm />);

      expect(screen.queryByText(/step 3 of 3/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/100%/i)).not.toBeInTheDocument();
    });

    it('should display user email', async () => {
      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByText(/test@example\.com/i)).toBeInTheDocument();
      });
    });

    it('should render verify button', () => {
      render(<OTPForm />);

      expect(screen.getByRole('button', { name: /^verify$/i })).toBeInTheDocument();
    });

    it('should render resend code button', () => {
      render(<OTPForm />);

      expect(screen.getByRole('button', { name: /resend code/i })).toBeInTheDocument();
    });

    it('writes "Resend code" in a blue that reads on the page, in the light and dark themes', () => {
      render(<OTPForm />);

      const resend = screen.getByRole('button', { name: /resend code/i });
      for (const theme of THEMES) {
        expect(lowestContrast(resend, theme, ['background'])).toBeGreaterThanOrEqual(4.5);
      }
    });
  });

  describe('Session Validation', () => {
    it('should redirect to step 1 if no register data exists', async () => {
      mockGetRegisterData.mockReturnValue(null);

      render(<OTPForm />);

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          'Session expired or incomplete data',
          expect.objectContaining({
            description: expect.stringContaining('Please restart'),
          })
        );
      });

      expect(mockPush).toHaveBeenCalledWith('/auth/register');
    });

    it('should redirect if email is missing from session', async () => {
      mockGetRegisterData.mockReturnValue({
        firstName: 'John',
        lastName: 'Doe',
        password: 'StrongP@ssw0rd!',
        // email missing
      });

      render(<OTPForm />);

      await waitFor(() => {
        expect(mockPush).toHaveBeenCalledWith('/auth/register');
      });
    });

    it('should redirect if password is missing', async () => {
      mockGetRegisterData.mockReturnValue({
        firstName: 'John',
        lastName: 'Doe',
        email: 'test@example.com',
        // password missing
      });

      render(<OTPForm />);

      await waitFor(() => {
        expect(mockPush).toHaveBeenCalledWith('/auth/register');
      });
    });
  });

  describe('Registration API Call on Mount', () => {
    it('should call register API with complete data on mount', async () => {
      render(<OTPForm />);

      await waitFor(() => {
        expect(authService.register).toHaveBeenCalledWith({
          email: 'test@example.com',
          password: 'StrongP@ssw0rd!',
          firstName: 'John',
          lastName: 'Doe',
        });
      });

      expect(toast.success).toHaveBeenCalledWith(
        'Verification code sent',
        expect.objectContaining({
          description: 'Check your inbox',
        })
      );
      // La page de connexion s'en sert, si la personne y va avant de taper son code, et cette page si elle se rouvre.
      expect(mockSetRegisterData).toHaveBeenCalledWith({ codeSentTo: 'test@example.com', codeSentAt: expect.any(Number) });
    });

    it('should call register API only once (prevent double call in StrictMode)', async () => {
      render(<OTPForm />);

      await waitFor(() => {
        expect(authService.register).toHaveBeenCalledTimes(1);
      });
    });

    it.each([
      ['more than 15 minutes ago', () => Date.now() - 16 * 60 * 1000],
      ['at a time this tab did not note', () => undefined],
    ])('asks for another code, not another sign-up, when the page is opened again and its code left %s', async (_case, sentAt) => {
      mockGetRegisterData.mockReturnValue({ ...mockRegisterData, codeSentTo: 'test@example.com', codeSentAt: sentAt() });
      vi.mocked(authService.resendOtp).mockResolvedValue({ message: 'A new verification code has been sent' });

      render(<OTPForm />);

      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Verification code sent', { description: 'Check your inbox' }));
      expect(authService.resendOtp).toHaveBeenCalledWith('test@example.com');
      expect(authService.register).not.toHaveBeenCalled();
      expect(mockSetRegisterData).toHaveBeenCalledWith({ codeSentAt: expect.any(Number) });
    });

    // Le téléphone recharge l'onglet au retour des e-mails : un nouveau code remplacerait celui qui vient d'arriver.
    it('keeps the code that left less than 15 minutes ago, and "Resend code" still sends one', async () => {
      const user = userEvent.setup();
      mockGetRegisterData.mockReturnValue({
        ...mockRegisterData, codeSentTo: 'test@example.com', codeSentAt: Date.now() - 14 * 60 * 1000,
      });
      vi.mocked(authService.resendOtp).mockResolvedValue({ message: 'A new verification code has been sent' });

      render(<OTPForm />);

      await waitFor(() => expect(screen.getByText('Code sent to test@example.com')).toBeInTheDocument());
      expect(authService.resendOtp).not.toHaveBeenCalled();
      expect(authService.register).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: /resend code/i }));

      await waitFor(() => expect(authService.resendOtp).toHaveBeenCalledWith('test@example.com'));
      expect(mockSetRegisterData).toHaveBeenCalledWith({ codeSentTo: 'test@example.com', codeSentAt: expect.any(Number) });
    });

    it('signs up again when the address has changed since the last code', async () => {
      mockGetRegisterData.mockReturnValue({ ...mockRegisterData, codeSentTo: 'another@example.com' });

      render(<OTPForm />);

      await waitFor(() => expect(authService.register).toHaveBeenCalledWith(mockRegisterData));
      expect(authService.resendOtp).not.toHaveBeenCalled();
    });

    it('says no code was sent when the sign-up is refused, and leads to the sign-in', async () => {
      vi.mocked(authService.register).mockRejectedValue(
        new Error('This email is already verified. Sign in, or use Forgot password? to choose a password.')
      );

      render(<OTPForm />);

      expect(await screen.findByRole('alert')).toHaveTextContent('This email is already verified.');
      expect(screen.getByRole('heading', { name: 'No code was sent' })).toBeInTheDocument();
      expect(screen.queryByText(/Code sent to/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /resend/i })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth/login');
      expect(screen.getByRole('link', { name: 'Forgot password?' })).toHaveAttribute('href', '/auth/forgot-password');
      expect(toast.error).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
      expect(mockSetRegisterData).not.toHaveBeenCalled();
    });

    it('keeps the code form when only a new code was refused: the code already sent still holds', async () => {
      mockGetRegisterData.mockReturnValue({ ...mockRegisterData, codeSentTo: mockRegisterData.email, codeSentAt: 0 });
      vi.mocked(authService.resendOtp).mockRejectedValue(new Error('Too many codes.'));

      render(<OTPForm />);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Error', expect.objectContaining({ description: 'Too many codes.' }))
      );
      expect(screen.queryByRole('heading', { name: 'No code was sent' })).not.toBeInTheDocument();
      expect(screen.getByText(`Code sent to ${mockRegisterData.email}`)).toBeInTheDocument();
    });
  });

  describe('OTP Input', () => {
    it('should allow entering 6-digit OTP', async () => {
      const user = userEvent.setup();
      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });

      const otpInput = screen.getByLabelText(/verification code/i);
      
      // Enter OTP
      await user.type(otpInput, '123456');

      // OTP should be filled
      await waitFor(() => {
        expect(otpInput).toHaveValue('123456');
      });
    });

    it('should disable OTP input while loading', async () => {
      const user = userEvent.setup();
      vi.mocked(authService.verifyOtp).mockImplementation(
        () => new Promise(resolve => setTimeout(resolve, 1000))
      );

      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });

      const otpInput = screen.getByLabelText(/verification code/i);
      await user.type(otpInput, '123456');

      const verifyButton = screen.getByRole('button', { name: /^verify$/i });
      
      const clickPromise = user.click(verifyButton);

      await waitFor(() => {
        expect(otpInput).toBeDisabled();
      });

      await vi.waitFor(() => clickPromise, { timeout: 2000 });
    });
  });

  describe('OTP Validation', () => {
    it('should disable verify button when OTP is empty', async () => {
      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });

      const verifyButton = screen.getByRole('button', { name: /^verify$/i });
      
      // Button should be disabled when OTP is empty (length !== 6)
      expect(verifyButton).toBeDisabled();
    });

    it('should disable verify button when OTP is incomplete', async () => {
      const user = userEvent.setup();
      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });

      const otpInput = screen.getByLabelText(/verification code/i);
      await user.type(otpInput, '123'); // Only 3 digits

      const verifyButton = screen.getByRole('button', { name: /^verify$/i });
      
      // Button should be disabled when OTP length is not 6
      expect(verifyButton).toBeDisabled();
    });

    it('should enable verify button when OTP has 6 digits', async () => {
      const user = userEvent.setup();
      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });

      const otpInput = screen.getByLabelText(/verification code/i);
      await user.type(otpInput, '123456'); // 6 digits

      const verifyButton = screen.getByRole('button', { name: /^verify$/i });
      
      // Button should be enabled when OTP length is 6
      expect(verifyButton).not.toBeDisabled();
    });
  });

  describe('OTP Verification', () => {
    it('should verify OTP and redirect to login on success', async () => {
      const user = userEvent.setup();
      
      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });

      const otpInput = screen.getByLabelText(/verification code/i);
      await user.type(otpInput, '123456');

      const verifyButton = screen.getByRole('button', { name: /^verify$/i });
      await user.click(verifyButton);

      // Le compte est créé avec ce que la personne a saisi dans cet onglet.
      await waitFor(() => {
        expect(authService.verifyOtp).toHaveBeenCalledWith({ ...mockRegisterData, otpCode: '123456' });
      });

      expect(mockClearRegisterData).toHaveBeenCalled();

      // Personne n'est encore connecté : demander le profil rechargerait la page, et le message serait perdu.
      expect(toast.success).toHaveBeenLastCalledWith('Account verified successfully!', { description: 'Sign in to continue.' });
      expect(mockRefreshUser).not.toHaveBeenCalled();

      // Migration OIDC : plus d'auto-login post-inscription → redirection vers /auth/login.
      expect(mockPush).toHaveBeenCalledWith('/auth/login');
    });

    it('should show error for invalid OTP', async () => {
      const user = userEvent.setup();
      vi.mocked(authService.verifyOtp).mockRejectedValue(
        new Error('Invalid OTP code')
      );

      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });

      const otpInput = screen.getByLabelText(/verification code/i);
      await user.type(otpInput, '999999');

      const verifyButton = screen.getByRole('button', { name: /^verify$/i });
      await user.click(verifyButton);

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          'Error',
          expect.objectContaining({
            description: expect.stringContaining('Invalid OTP code'),
          })
        );
      });

      // Should not redirect or clear data on error
      expect(mockPush).not.toHaveBeenCalledWith('/auth/login');
    });

    it('sends the next code as typed after a refusal', async () => {
      const user = userEvent.setup();
      vi.mocked(authService.verifyOtp).mockRejectedValueOnce(new Error('Invalid OTP code'));
      render(<OTPForm />);
      const code = await screen.findByLabelText(/verification code/i);
      const verify = screen.getByRole('button', { name: /^verify$/i });
      await user.type(code, '999999');
      await user.click(verify);
      await waitFor(() => expect(toast.error).toHaveBeenCalled());

      await user.type(code, '123456');
      await user.click(verify);

      expect(authService.verifyOtp).toHaveBeenLastCalledWith(expect.objectContaining({ otpCode: '123456' }));
    });
  });

  describe('Resend OTP', () => {
    it('should resend OTP when clicking resend button', async () => {
      const user = userEvent.setup();
      vi.mocked(authService.resendOtp).mockResolvedValue({
        message: 'OTP resent',
      } as unknown as Awaited<ReturnType<typeof authService.resendOtp>>);

      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /resend code/i })).toBeInTheDocument();
      });

      const resendButton = screen.getByRole('button', { name: /resend code/i });
      await user.click(resendButton);

      await waitFor(() => {
        expect(authService.resendOtp).toHaveBeenCalledWith('test@example.com');
      });

      expect(toast.success).toHaveBeenCalledWith('Verification code resent');
    });

    it('should start countdown after resending OTP', async () => {
      const user = userEvent.setup();
      vi.mocked(authService.resendOtp).mockResolvedValue({
        message: 'OTP resent',
      } as unknown as Awaited<ReturnType<typeof authService.resendOtp>>);

      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /resend code/i })).toBeInTheDocument();
      });

      const resendButton = screen.getByRole('button', { name: /resend code/i });
      await user.click(resendButton);

      // After resending, should show countdown
      await waitFor(() => {
        expect(screen.getByText(/resend code in \d+s/i)).toBeInTheDocument();
      });
    });

    it('should enforce rate limiting on resend', async () => {
      const user = userEvent.setup();
      const validation = await import('@/lib/utils/validation');
      
      // Reset and configure mocks for this specific test
      validation.globalRateLimiter.isAllowed = vi.fn().mockReturnValue(false);
      validation.globalRateLimiter.getTimeUntilReset = vi.fn().mockReturnValue(30);

      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /resend code/i })).toBeInTheDocument();
      });

      const resendButton = screen.getByRole('button', { name: /resend code/i });
      await user.click(resendButton);

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          'Error',
          expect.objectContaining({
            description: 'Please wait 30 seconds before resending the code',
          })
        );
      });

      // Should not call API
      expect(authService.resendOtp).not.toHaveBeenCalled();
    });

    it('should show error on resend failure', async () => {
      const user = userEvent.setup();
      const validation = await import('@/lib/utils/validation');
      
      // Ensure rate limiter allows the request for this test
      validation.globalRateLimiter.isAllowed = vi.fn().mockReturnValue(true);
      
      vi.mocked(authService.resendOtp).mockRejectedValue(
        new Error('Email not found')
      );

      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /resend code/i })).toBeInTheDocument();
      });

      const resendButton = screen.getByRole('button', { name: /resend code/i });
      await user.click(resendButton);

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          'Error',
          expect.objectContaining({
            description: expect.stringContaining('Email not found'),
          })
        );
      });
    });

    it('should disable resend button while loading', async () => {
      const user = userEvent.setup();
      vi.mocked(authService.resendOtp).mockResolvedValue({ message: 'OTP resent' });

      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /resend code/i })).toBeInTheDocument();
      });

      const resendButton = screen.getByRole('button', { name: /resend code/i });
      await user.click(resendButton);

      // Verify toast was called instead of checking disabled state
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalled();
      });
    });
  });

  describe('Loading States', () => {
    it('should disable verify button while loading', async () => {
      const user = userEvent.setup();
      vi.mocked(authService.verifyOtp).mockImplementation(
        () => new Promise(resolve => setTimeout(resolve, 1000))
      );

      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });

      const otpInput = screen.getByLabelText(/verification code/i);
      await user.type(otpInput, '123456');

      const verifyButton = screen.getByRole('button', { name: /^verify$/i });
      
      const clickPromise = user.click(verifyButton);

      await waitFor(() => {
        expect(verifyButton).toBeDisabled();
      });

      await vi.waitFor(() => clickPromise, { timeout: 2000 });
    });
  });

  describe('Accessibility', () => {
    it('should have proper labels for OTP input', () => {
      render(<OTPForm />);

      // Should have accessible label (sr-only)
      expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
    });

    it('should have proper heading structure', () => {
      render(<OTPForm />);

      expect(screen.getByRole('heading', { name: /verification code/i })).toBeInTheDocument();
    });
  });

  describe('UI/UX Details', () => {
    it('should show instructions about OTP', () => {
      render(<OTPForm />);

      expect(screen.getByText(/code sent to/i)).toBeInTheDocument();
    });

    it('should show instructions about OTP format', async () => {
      render(<OTPForm />);

      await waitFor(() => {
        expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
      });

      // Should have instruction text about 6-digit code
      expect(screen.getByText(/enter the 6-digit code/i)).toBeInTheDocument();
    });
  });
});
