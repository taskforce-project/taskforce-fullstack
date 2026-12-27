/**
 * Context d'authentification
 * Gestion globale de l'état d'authentification dans l'application
 */

"use client";

import React, { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { useRouter, usePathname } from "next/navigation";
import { authService, type AuthResponse } from "../api/auth-service";
import { useUserStore } from "../store/user-store";
import { ACCOUNT_ONLY } from "../account-only";
import { desktopBridge, IS_DESKTOP } from "../desktop";
import type { AuthUser, LoginCredentials } from "../auth";
import { afterSignInPath } from "../auth/desktop-handoff";
import { getPasskey } from "../auth/passkeys";

/**
 * Type du contexte d'authentification
 */
interface AuthContextType {
  user: AuthUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** Renvoie la réponse d'auth : `twoFactorRequired` si un code 2FA manque, sinon `user` (l'appelant route selon `onboardingCompleted`). */
  login: (credentials: LoginCredentials) => Promise<AuthResponse>;
  /**
   * Connexion par passkey. `conditional` : attend que la personne choisisse une passkey dans le champ e-mail. Null si
   * elle renonce ou si la demande est annulée ; une erreur si la passkey est refusée.
   */
  loginWithPasskey: (options?: { conditional?: boolean; signal?: AbortSignal }) => Promise<AuthResponse | null>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

/**
 * Contexte d'authentification
 */
const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * Props du provider
 */
interface AuthProviderProps {
  children: ReactNode;
}

/**
 * Provider d'authentification
 * Encapsule l'application pour fournir l'état d'authentification
 */
export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const router = useRouter();
  const pathname = usePathname();
  const { fetchMe, setUser: setStoreUser, clearUser } = useUserStore();

  /**
   * Initialisation - lit le token en localStorage puis charge le profil depuis le backend.
   * Si le token est absent ou expiré, reste non-authentifié.
   */
  useEffect(() => {
    const initAuth = async () => {
      const hasToken = authService.isAuthenticated();
      if (!hasToken) {
        setIsLoading(false);
        return;
      }
      // Tenter de récupérer le profil complet depuis le backend
      const remoteUser = await fetchMe();
      if (remoteUser) {
        setUser(remoteUser);
      } else {
        // Token invalide ou expiré → fallback sur localStorage
        const localUser = authService.getCurrentUser();
        setUser(localUser);
      }
      setIsLoading(false);
    };

    initAuth();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Redirections post-authentification : garde d'onboarding + sortie de la page login.
   *
   * <p><b>Garde d'onboarding</b> : tant que le parcours n'est pas franchi
   * ({@code onboardingCompleted === false}), on force le wizard `/onboarding` - sauf si on y est déjà,
   * ou sur une page d'auth (l'inscription/OAuth est en cours, le rappel gère lui-même la suite). Le
   * test est strictement {@code === false} : si le drapeau est inconnu (ancien cache, réponse
   * partielle), on ne bloque personne. Le wizard, à sa fin, recharge en dur → l'utilisateur revient ici
   * avec {@code onboardingCompleted === true} et n'est plus renvoyé.</p>
   */
  useEffect(() => {
    if (isLoading || !user || globalThis.window === undefined) return;
    const path = pathname ?? globalThis.location.pathname;

    // `/account` : la page du compte, que l'app desktop ouvre pour un compte qui n'a pas d'espace de travail en ligne.
    // `/billing` : le retour de Stripe après un paiement fait depuis l'app desktop, qui dit d'y retourner.
    // Le build du service en ligne n'a pas d'onboarding : le travail vit dans l'app desktop (lib/account-only.ts).
    if (!ACCOUNT_ONLY && user.onboardingCompleted === false && !path.startsWith("/onboarding") && !path.startsWith("/auth")
      && !path.startsWith("/account") && !path.startsWith("/billing")) {
      router.replace("/onboarding");
      return;
    }
    // Sortie de la page login : on route direct vers l'onboarding si non fait - pas de passage par
    // l'app avant (sinon elle « flashe » le temps que la garde ci-dessus se déclenche).
    if (path === "/auth/login") {
      router.replace(afterSignInPath(user.onboardingCompleted === false ? "/onboarding" : "/"));
    }
  }, [user, isLoading, router, pathname]);

  /**
   * Connexion
   */
  const login = async (credentials: LoginCredentials): Promise<AuthResponse> => {
    try {
      const response = await authService.login(credentials);
      // 2FA requis : mot de passe OK mais aucun token émis → on n'établit PAS de session. Le
      // formulaire affiche l'étape « code » et rejoue le login avec le TOTP.
      if (response.twoFactorRequired) {
        return response;
      }
      establishSession(response);
      // La redirection est gérée par le composant appelant, qui décide d'après `onboardingCompleted`.
      return response;
    } catch (error) {
      setUser(null);
      throw error;
    }
  };

  /**
   * Connexion par passkey : un défi du serveur, la passkey choisie dans le navigateur, puis la session.
   */
  const loginWithPasskey = async (options: { conditional?: boolean; signal?: AbortSignal } = {}) => {
    let challenge: { requestId: string; options: Record<string, unknown> };
    try {
      challenge = await authService.passkeySignInOptions(options.conditional === true);
    } catch (error) {
      // Suggestion de fond : sans défi, le champ e-mail ne propose simplement pas de passkey.
      if (options.conditional) return null;
      throw error;
    }
    const credential = await getPasskey(challenge.options, options);
    if (!credential) return null;
    const response = await authService.passkeySignIn({ requestId: challenge.requestId, credential });
    establishSession(response);
    return response;
  };

  /** Session ouverte : l'utilisateur de la réponse tout de suite, son profil complet en arrière-plan. */
  const establishSession = (response: AuthResponse) => {
    // Setter immédiat depuis la réponse login → redirection rapide, pas de blocage réseau
    setUser(response.user);
    setStoreUser(response.user);
    // Enrichir avec le profil complet en arrière-plan (non bloquant)
    void fetchMe().then((remoteUser) => {
      if (remoteUser) {
        setUser(remoteUser);
        setStoreUser(remoteUser);
      }
    });
  };

  /**
   * Déconnexion
   */
  const logout = async () => {
    const desktop = desktopBridge();
    if (desktop) {
      // App desktop : la coque révoque la session, oublie le compte et relance l'app sur son écran de connexion.
      await desktop.signOut();
      return;
    }
    try {
      await authService.logout();
      setUser(null);
      clearUser();
      // Reload DUR (window.location) et non router.push : détruit tous les stores Zustand
      // en mémoire (singletons module-level) pour ne pas mélanger les comptes sur un même
      // navigateur (cache stale au switch de compte → 403, erreurs d'intégrations…). QA2.
      window.location.href = "/auth/login";
    } catch (error) {
      // Même en cas d'erreur, déconnecter côté client
      setUser(null);
      clearUser();
      window.location.href = "/auth/login";
      throw error;
    }
  };

  /**
   * Rafraîchir les données utilisateur depuis le backend
   */
  const refreshUser = async () => {
    const remoteUser = await fetchMe();
    if (remoteUser) {
      setUser(remoteUser);
    } else {
      const localUser = authService.getCurrentUser();
      setUser(localUser);
    }
  };

  const value: AuthContextType = {
    user,
    isAuthenticated: !!user,
    isLoading,
    login,
    loginWithPasskey,
    logout,
    refreshUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * Hook pour utiliser le contexte d'authentification
 * @returns Contexte d'authentification
 * @throws Error si utilisé hors du AuthProvider
 */
export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  
  return context;
}

/**
 * Hook pour vérifier l'authentification et rediriger si nécessaire
 * @param redirectTo - URL de redirection si non authentifié (par défaut: /auth/login)
 */
export function useRequireAuth(redirectTo: string = "/auth/login") {
  const { isAuthenticated, isLoading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    // App desktop : pas de page de connexion dans l'interface, la coque connecte le compte avant d'ouvrir la fenêtre.
    if (!isLoading && !isAuthenticated && !IS_DESKTOP) {
      router.push(redirectTo);
    }
  }, [isAuthenticated, isLoading, redirectTo, router]);

  return { isAuthenticated, isLoading };
}
