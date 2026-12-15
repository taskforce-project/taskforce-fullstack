"use client"

import { useEffect, useState } from "react"
import { usePathname, useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"

import { clearReturnPath, rememberReturnPath, returnPath } from "@/lib/auth/return-path"
import { useAuth } from "@/lib/contexts/auth-context"
import { AccountShell } from "@/components/layout/account-shell"
import { AppShell } from "@/components/layout/app-shell"
import { LoginIntro } from "@/components/layout/login-intro"
import { TwoFactorNudge } from "@/components/security/two-factor-nudge"
import { getSessionToken } from "@/lib/api/session-token"
import { ACCOUNT_HOME, ACCOUNT_ONLY, isAccountPage } from "@/lib/account-only"
import { IS_DESKTOP } from "@/lib/desktop"

export default function ProtectedLayout({
  children,
}: {
  readonly children: React.ReactNode
}) {
  const { isAuthenticated, isLoading } = useAuth()
  const router = useRouter()
  const pathname = usePathname()
  const [mounted, setMounted] = useState(false)

  // Intro de connexion : jouée UNE fois juste après un login (drapeau `tf.intro` posé par le callback
  // OAuth). Lu de façon SYNCHRONE au 1er rendu → l'overlay est présent dès la première frame, il
  // couvre donc le spinner d'auth ET l'hydratation de l'app (pas de « loader au début »).
  const [showIntro, setShowIntro] = useState<boolean>(() => {
    if (typeof window === "undefined") return false
    try {
      return sessionStorage.getItem("tf.intro") === "1"
    } catch {
      return false
    }
  })

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    // Consommé une seule fois : on retire le drapeau dès qu'il a servi.
    if (!showIntro) return
    try {
      sessionStorage.removeItem("tf.intro")
    } catch {
      /* ignore */
    }
  }, [showIntro])

  useEffect(() => {
    if (!mounted || isLoading) return
    // Ne rediriger que si : pas authentifié ET pas de token en localStorage
    // Évite les faux positifs dus au timing React (état contexte pas encore propagé)
    // App desktop : pas de page de connexion dans l'interface, la coque connecte le compte avant d'ouvrir la fenêtre.
    const hasLocalToken = !!getSessionToken()
    if (!isAuthenticated && !hasLocalToken && !IS_DESKTOP) {
      // La page de vérification d'un dossier, ou le lien d'un témoin : la connexion y ramènera (R161 M4 de #552).
      rememberReturnPath(globalThis.location?.pathname ?? "")
      router.replace("/auth/login")
    } else if (isAuthenticated && ACCOUNT_ONLY && !isAccountPage(pathname)) {
      // Le build du service en ligne ne sert que la page du compte : le travail vit dans l'app desktop.
      router.replace(ACCOUNT_HOME)
    } else if (isAuthenticated && returnPath() === pathname) {
      // Arrivée sur la page demandée avant la connexion : elle ne détourne plus les connexions suivantes.
      clearReturnPath()
    }
  }, [mounted, isAuthenticated, isLoading, router, pathname])

  const authLoading = !mounted || isLoading
  const hasLocalToken = typeof window !== "undefined" && !!getSessionToken()
  // Une page que le build du service en ligne ne sert pas ne se rend pas le temps d'aller au compte : rien ne s'y charge.
  const blocked = (!authLoading && !isAuthenticated && !hasLocalToken) || (ACCOUNT_ONLY && !isAccountPage(pathname))

  return (
    <>
      {authLoading ? (
        // Pendant la vérif d'auth : si l'intro joue, elle couvre déjà tout → pas de spinner (sinon on
        // le verrait « clignoter » avant l'overlay). Sans intro : le spinner habituel.
        showIntro ? null : (
          <div className="min-h-screen flex items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        )
      ) : blocked ? null : (
        <>
          {/* Conteneur pleine hauteur : c'est lui qui donne sa hauteur à l'app (l'AppShell est en h-full). */}
          {ACCOUNT_ONLY ? (
            <AccountShell>{children}</AccountShell>
          ) : (
            <div className="h-svh">
              <AppShell>{children}</AppShell>
            </div>
          )}
          {/* Nudge sécurité 2FA (best-effort, une fois par session) - ne rend rien, déclenche un toast. Pas dans
              l'app desktop : la double authentification se règle sur le compte en ligne. Ni sur la page du compte, qui la
              porte elle-même : la suggestion ouvrirait des réglages que ce build n'a pas. */}
          {!IS_DESKTOP && !ACCOUNT_ONLY && <TwoFactorNudge />}
        </>
      )}

      {/* Overlay d'intro - rendu au niveau LE PLUS HAUT (stable à travers la transition loading→app,
          donc l'animation ne redémarre pas). L'app charge dessous ; la vague se dissout dessus. */}
      {showIntro && <LoginIntro phase="reveal" onDone={() => setShowIntro(false)} />}
    </>
  )
}
