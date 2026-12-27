"use client";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { usePreferencesStore } from "@/lib/store/preferences-store";
import { useState, useEffect, useRef } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { getRegisterData, setRegisterData, clearRegisterData, type RegisterData } from "@/lib/auth/register-storage";
import { validateOTP, globalRateLimiter } from "@/lib/utils/validation";
import { authService } from "@/lib/api";
import { Loader2 } from "lucide-react";

/** Un code d'inscription vaut 15 minutes. */
const CODE_LIFETIME_MS = 15 * 60 * 1000;

/** Le dernier code parti à l'adresse de cette inscription vaut encore : en envoyer un autre le remplacerait. */
function codeStillValid(signUp: RegisterData): boolean {
  return (
    signUp.codeSentTo === signUp.email &&
    signUp.codeSentAt !== undefined &&
    Date.now() - signUp.codeSentAt < CODE_LIFETIME_MS
  );
}

export function OTPForm({ className, ...props }: React.ComponentProps<"div">) {
  const router = useRouter();
  const { t } = usePreferencesStore();
  const [isLoading, setIsLoading] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [otp, setOtp] = useState("");
  const [signUp, setSignUp] = useState<RegisterData | null>(null);
  const userEmail = signUp?.email ?? "";
  const [countdown, setCountdown] = useState(0);
  // L'inscription a été refusée : aucun code n'est parti, la page le dit au lieu de demander un code.
  const [notSent, setNotSent] = useState<string | null>(null);
  const hasSentRegistration = useRef(false);

  useEffect(() => {
    // Récupérer les données des étapes précédentes et envoyer l'inscription
    const registerData = getRegisterData();
    if (!registerData?.email || !registerData?.password || !registerData?.firstName || !registerData?.lastName) {
      toast.error(t.auth.ui.verifySessionExpired, {
        description: t.auth.ui.verifySessionExpiredDesc,
      });
      router.push('/auth/register');
      return;
    }
    
    setSignUp(registerData);

    // Envoyer l'inscription avec toutes les données si pas déjà fait
    // useRef empêche le double appel en React StrictMode (dev)
    // Page rouverte alors que le code reçu vaut encore, par exemple quand le téléphone recharge l'onglet au retour des
    // e-mails : rien ne part, sinon ce code ne vaudrait plus rien. « Resend code » en envoie un autre à la demande.
    if (codeStillValid(registerData)) {
      hasSentRegistration.current = true;
    }
    if (!hasSentRegistration.current) {
      hasSentRegistration.current = true;
      
      const sendRegistration = async () => {
        const firstRegister = registerData.codeSentTo !== registerData.email;
        try {
          // Page rouverte : un code est déjà parti à cette adresse. En demander un autre suffit, et le contrôle humain
          // de l'étape 1 ne sert qu'une fois.
          if (registerData.codeSentTo === registerData.email) {
            await authService.resendOtp(registerData.email);
            setRegisterData({ codeSentAt: Date.now() });
          } else {
            const result = await authService.register({
              email: registerData.email,
              password: registerData.password,
              firstName: registerData.firstName,
              lastName: registerData.lastName,
              // Émis au chargement de l'étape 1, ils ne sont consommés qu'ici : c'est le seul appel
              // d'inscription réellement envoyé au serveur.
              challengeToken: registerData.challengeToken,
              turnstileToken: registerData.turnstileToken,
            });

            // Instance sans vérification d'e-mail : le compte est déjà prêt, aucun code ne viendra.
            if (result?.otpSent === false) {
              clearRegisterData();
              toast.success(t.auth.ui.accountReadyTitle, { description: t.auth.ui.accountReadyDesc });
              router.push('/auth/login');
              return;
            }

            setRegisterData({ codeSentTo: registerData.email, codeSentAt: Date.now() });
          }
          toast.success(t.auth.ui.verifyCodeSentTitle, {
            description: t.auth.ui.verifyCodeSentDesc,
          });
        } catch (error) {
          const errorMessage = (error instanceof Error ? error.message : String(error)) || t.auth.ui.verifyRegisterError;
          if (firstRegister) {
            // Rien n'est parti : la page dit pourquoi et mène à la connexion, au lieu d'attendre un code.
            setNotSent(errorMessage);
            return;
          }
          // Un code était déjà parti à cette adresse : il vaut encore, la personne peut le saisir.
          toast.error(t.common.error, { description: errorMessage });
        }
      };

      sendRegistration();
    }
  }, [router, t]);

  useEffect(() => {
    if (countdown > 0) {
      const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [countdown]);

  const handleResendCode = async () => {
    // Rate limiting - 1 renvoi par minute
    if (!globalRateLimiter.isAllowed("resend-otp", 1, 60 * 1000)) {
      const timeLeft = globalRateLimiter.getTimeUntilReset("resend-otp", 60 * 1000);
      toast.error(t.common.error, {
        description: t.auth.ui.verifyResendWait.replace("{seconds}", String(timeLeft)),
      });
      return;
    }

    setIsResending(true);
    
    try {
      // Appel API pour renvoyer l'OTP
      await authService.resendOtp(userEmail);
      setRegisterData({ codeSentTo: userEmail, codeSentAt: Date.now() });

      toast.success(t.auth.ui.verifyCodeResent);
      setCountdown(60);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      toast.error(t.common.error, {
        description: errorMessage || t.auth.ui.verifySendError,
      });
    } finally {
      setIsResending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signUp) return;

    // Validation format OTP
    if (!validateOTP(otp)) {
      toast.error(t.common.error, {
        description: t.auth.ui.verifyInvalidCode6,
      });
      return;
    }

    setIsLoading(true);

    try {
      // Le compte est créé ici, avec le mot de passe et le nom saisis à l'étape 1.
      await authService.verifyOtp({
        email: signUp.email,
        otpCode: otp,
        password: signUp.password,
        firstName: signUp.firstName,
        lastName: signUp.lastName,
      });

      // Nettoyer les données temporaires
      clearRegisterData();

      // Compte vérifié, mais pas d'auto-login (tokens émis par Keycloak, qui exige le mot de
      // passe). On redirige vers la connexion.
      toast.success(t.auth.ui.verifySuccessTitle, {
        description: t.auth.ui.verifySuccessDesc,
      });
      router.push('/auth/login');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      toast.error(t.common.error, {
        description: errorMessage || "Invalid verification code",
      });
      // Le champ est plein : sans le vider, le code suivant n'en remplacerait que le dernier chiffre.
      setOtp("");
    } finally {
      setIsLoading(false);
    }
  };

  const getResendButtonText = () => {
    if (countdown > 0) return t.auth.ui.resendIn.replace("{seconds}", String(countdown));
    if (isResending) return t.auth.ui.sendingShort;
    return t.auth.ui.resendCode;
  };

  if (notSent) {
    return (
      <div className={cn("w-full text-center", className)} {...props}>
        <h1 className="auth-title">{t.auth.ui.verifyNotSentTitle}</h1>
        <p className="auth-subtitle" role="alert">{notSent}</p>
        <Button asChild className="auth-submit mt-6 w-full">
          <Link href="/auth/login">{t.auth.ui.signIn}</Link>
        </Button>
        <p className="mt-4 text-xs">
          <Link href="/auth/forgot-password" className="auth-link">{t.auth.ui.forgotPassword}</Link>
        </p>
      </div>
    );
  }

  return (
    <div className={cn("w-full", className)} {...props}>
      {/* Le fil d'étapes est porté par la page. La barre de progression, le « Étape 3 sur 3 » et le
          bouton retour en position absolue ont été retirés : doublon pour les deux premiers,
          recouvrement de la barre supérieure pour le troisième. Le panneau illustré à droite
          disparaît aussi - il doublait la hauteur de la carte sans rien apporter. */}
      <div>
        <div>
          <form onSubmit={handleSubmit} className="flex flex-col">
            <FieldGroup>
              <Field className="items-center text-center">
                <h1 className="auth-title">{t.auth.ui.verifyTitle}</h1>
                <p className="auth-subtitle">
                  {t.auth.ui.verifySentTo.replace("{email}", userEmail)}
                </p>
              </Field>
              <Field className="items-center">
                <FieldLabel htmlFor="otp" className="sr-only">
                  {t.auth.ui.verifyTitle}
                </FieldLabel>
                <InputOTP
                  maxLength={6}
                  id="otp"
                  required
                  value={otp}
                  onChange={setOtp}
                  disabled={isLoading}
                  containerClassName="gap-4 justify-center"
                >
                  <InputOTPGroup>
                    <InputOTPSlot index={0} />
                    <InputOTPSlot index={1} />
                    <InputOTPSlot index={2} />
                  </InputOTPGroup>
                  <InputOTPSeparator />
                  <InputOTPGroup>
                    <InputOTPSlot index={3} />
                    <InputOTPSlot index={4} />
                    <InputOTPSlot index={5} />
                  </InputOTPGroup>
                </InputOTP>
                <FieldDescription className="text-center">
                  {t.auth.ui.verifyOtpHint}
                </FieldDescription>
              </Field>
              <Field>
                <Button type="submit" disabled={isLoading || otp.length !== 6}>
                  {isLoading ? (<><Loader2 className="size-4 animate-spin" /> {t.auth.ui.verifying}</>) : t.auth.ui.verifyButton}
                </Button>
                <FieldDescription className="text-center">
                  {t.auth.ui.verifyNotReceived}{" "}
                  <Button
                    type="button"
                    variant="link"
                    onClick={handleResendCode}
                    disabled={isResending || countdown > 0}
                    // L'encre bleue, faite pour le texte : le bleu primaire manque de contraste sur le fond sombre.
                    className="p-0 h-auto text-ink-blue"
                  >
                    {getResendButtonText()}
                  </Button>
                </FieldDescription>
              </Field>
            </FieldGroup>
          </form>
        </div>
      </div>

      <p className="mt-5 text-center text-xs">
        <button
          type="button"
          onClick={() => router.push("/auth/register")}
          disabled={isLoading}
          className="auth-link-muted disabled:opacity-50"
        >
          {t.auth.ui.backToRegister}
        </button>
      </p>
    </div>
  );
}
