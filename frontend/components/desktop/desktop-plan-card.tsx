"use client"

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react"

import { Check, Copy, Loader2 } from "lucide-react"

import { cn } from "@/lib/utils"
import { LINK } from "@/lib/utils/link"
import { DesktopUpgradeDialog } from "@/components/desktop/desktop-upgrade-dialog"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { desktopAccountsOn } from "@/lib/desktop-accounts"
import { billingAction, ownerManagesLine, TEAM_CONTACT, teamContactHref } from "@/lib/desktop-billing"
import { cardLines, planName } from "@/lib/desktop-license"
import { useDesktopAccountStore } from "@/lib/store/desktop-account-store"
import { useLicenseStore, type PlanCheck } from "@/lib/store/license-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Le temps que « Trying again… » reste au moins à l'écran : une lecture qui échoue tout de suite le remplacerait avant
 * qu'on l'ait vu, et la ligne semblerait ne pas avoir bougé.
 */
export const SHOW_READING_MS = 600

/**
 * L'offre du poste, dans Réglages > Compte de l'app desktop : gratuite pour une personne seule, l'équipe sinon, avec son
 * échéance (le CEO, 06/12/2026). La licence est vérifiée par le backend local, sans réseau. Des lignes fantômes le temps
 * de la lire, une ligne discrète si elle n'a pas pu l'être, avec de quoi la relire tout de suite. La ligne est une zone
 * annoncée (`role="status"`) : elle dit la nouvelle lecture, le bouton inactif le temps qu'elle dure, puis un nouvel
 * échec, pas avant que la nouvelle lecture ait pu se lire (cf. {@link SHOW_READING_MS}). Inactif, le bouton garde le
 * focus (`aria-disabled`, pas `disabled`). Relue après un échec, par ce bouton ou ailleurs (un signal de la coque, le
 * retour sur la fenêtre), l'offre prend le focus du bouton qui disparaît s'il l'avait encore, au lieu de le laisser
 * tomber sur la page entière ; un focus mis ailleurs entre-temps y reste. Elle vient alors dans la vue : plus haute que
 * la ligne qu'elle remplace, elle peut finir sous le bord des réglages. Sa marge de défilement garde son anneau de focus
 * entier dans la vue.
 *
 * Avec un compte connecté, la carte propose de payer l'équipe (Stripe, dans le navigateur) à qui le peut : la
 * propriétaire, ou la personne sans équipe ; à la propriétaire d'une équipe payée, de gérer son abonnement (cf.
 * `billingAction`). Un admin ou un membre lit que la propriétaire s'en occupe. Dans le quart d'heure qui suit l'ouverture
 * du portail, la carte à l'écran relit l'offre en ligne d'elle-même (cf. `viewPlan`). Avec un compte connecté, « Check for
 * changes » la relit tout de suite, et dit dans sa zone annoncée qu'elle cherche, puis que l'offre est à jour, que le
 * service n'a pas répondu, ou qu'il demande d'attendre une minute. Si elle trouve la session finie, le lien disparaît
 * avec le compte : « Sign in again » prend son focus.
 *
 * Tant que l'équipe n'est pas en vente (`TEAM_ON_SALE`), la carte ne propose aucun paiement : à qui pourrait la prendre,
 * avec ou sans compte, elle dit ce que l'équipe apportera et l'adresse où dire son intérêt, lisible et sélectionnable,
 * en lien vers un e-mail dont l'objet est rempli, avec un bouton qui la copie. À la propriétaire d'un essai qui court,
 * qui a déjà ce que l'équipe apporte, seulement l'adresse.
 *
 * Comptes en ligne éteints (lib/desktop-accounts.ts), la carte fait comme sans compte connecté : ni relecture en ligne,
 * ni paiement, ni portail ; l'offre gardée sur l'ordinateur se lit. Elle n'annonce pas d'offre d'équipe : le panneau du
 * compte, au-dessus, dit où nous écrire.
 */
export function DesktopPlanCard() {
  const t = usePreferencesStore((s) => s.t.desktopLicense)
  const status = useLicenseStore((s) => s.status)
  const failed = useLicenseStore((s) => s.failed)
  const load = useLicenseStore((s) => s.load)
  const openPortal = useLicenseStore((s) => s.openPortal)
  const opening = useLicenseStore((s) => s.opening)
  const billingError = useLicenseStore((s) => s.billingError)
  const viewPlan = useLicenseStore((s) => s.viewPlan)
  const checkPlan = useLicenseStore((s) => s.checkPlan)
  // La relecture demandée par « Check for changes » : en cours, puis ce qu'elle a donné.
  const [check, setCheck] = useState<"checking" | PlanCheck | null>(null)
  const connected = useDesktopAccountStore((s) => s.account?.signedIn === true)
  const online = desktopAccountsOn()
  const signedIn = connected && online
  const loadAccount = useDesktopAccountStore((s) => s.load)
  // La session fermée en ligne : la carte le dit, avec de quoi se reconnecter, comme le bloc du compte sans session.
  const signIn = useDesktopAccountStore((s) => s.signIn)
  const signingIn = useDesktopAccountStore((s) => s.signingIn)
  const signInError = useDesktopAccountStore((s) => s.error)
  const plan = useRef<HTMLDivElement>(null)
  const checkButton = useRef<HTMLButtonElement>(null)
  const signInAgainButton = useRef<HTMLButtonElement>(null)
  // « Check for changes » avait le focus quand la session s'est révélée finie : « Sign in again », qui le remplace, le prend.
  const focusSignIn = useRef(false)
  const manageHint = useId()
  // Le focus était sur « Try again » quand la ligne a disparu : l'offre qui la remplace le prend.
  const focusWasOnRetry = useRef(false)
  // React détache la ref du bouton avant de l'ôter de la page : le focus y est encore, ou non.
  const retryButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      focusWasOnRetry.current = document.activeElement === button
    }
  }, [])
  // La nouvelle lecture demandée par la personne : en cours, puis son échec.
  const [retry, setRetry] = useState<"reading" | "failed" | null>(null)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    viewPlan(true)
    return () => viewPlan(false)
  }, [viewPlan])

  useLayoutEffect(() => {
    if (check !== "ended" || !focusSignIn.current) return
    focusSignIn.current = false
    signInAgainButton.current?.focus()
  }, [check])

  useLayoutEffect(() => {
    if (!status || !focusWasOnRetry.current) return
    focusWasOnRetry.current = false
    plan.current?.focus({ preventScroll: true })
    plan.current?.scrollIntoView({ block: "nearest" })
  }, [status])

  const tryAgain = async () => {
    if (retry === "reading") return
    setRetry("reading")
    const shown = new Promise((resolve) => setTimeout(resolve, SHOW_READING_MS))
    const read = await load()
    if (read === null) await shown
    setRetry(read === null ? "failed" : null)
  }

  const checkNow = async () => {
    if (check === "checking") return
    setCheck("checking")
    const shown = new Promise((resolve) => setTimeout(resolve, SHOW_READING_MS))
    const [found] = await Promise.all([checkPlan(), shown])
    // La session a pris fin en ligne : la coque a détaché le compte. Relu, il ne se dit plus connecté au-dessus, et
    // l'offre Équipe n'est plus proposée ; la ligne de la fin de session reste jusqu'à la reconnexion, qui relance l'app.
    if (found === "ended") {
      focusSignIn.current = document.activeElement === checkButton.current
      await loadAccount()
    }
    setCheck(found)
  }

  if (!status && failed) {
    const reading = retry === "reading"
    const line = reading ? t.tryingAgain : retry === "failed" ? t.stillUnreadable : t.unreadable
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span role="status">{line}</span>
        <Button
          ref={retryButton}
          variant="secondary"
          size="sm"
          className="aria-disabled:cursor-default aria-disabled:opacity-50"
          aria-disabled={reading || undefined}
          onClick={() => void tryAgain()}
        >
          {t.tryAgain}
        </Button>
      </p>
    )
  }
  if (!status) {
    return (
      <div className="flex flex-col gap-1.5 py-0.5" aria-hidden>
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
    )
  }
  // Payer ou gérer demande un compte ; dire son intérêt, non.
  const offer = billingAction(status)
  const action = signedIn || (online && offer === "contact") ? offer : null
  const ownerManages = ownerManagesLine(t, status)
  // Le paiement arrivé remplace le bouton du dialogue par « Manage subscription » : fermé, le dialogue rend le focus à
  // l'offre, qui dit la nouvelle.
  const focusPlan = () => {
    plan.current?.focus({ preventScroll: true })
    plan.current?.scrollIntoView({ block: "nearest" })
  }
  return (
    <div className="flex flex-col gap-3">
      <div
        ref={plan}
        tabIndex={-1}
        className="flex scroll-m-1 flex-col gap-1 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <p className="text-sm text-foreground">{planName(t, status)}</p>
        {cardLines(t, status).map((line) => (!online && line === t.freeHint ? t.freeHintOff : line)).map((line) => (
          <p key={line} className="text-sm text-muted-foreground">{line}</p>
        ))}
        {ownerManages && <p className="text-sm text-muted-foreground">{ownerManages}</p>}
      </div>
      {(signedIn || check === "ended") && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {signedIn && (
            <Button
              ref={checkButton}
              variant="secondary"
              size="sm"
              className="aria-disabled:cursor-default aria-disabled:opacity-50"
              aria-disabled={check === "checking" || undefined}
              onClick={() => void checkNow()}
            >
              {t.checkPlan}
            </Button>
          )}
          <span role="status">
            {check === "checking" ? t.checking
              : check === "current" ? t.planCurrent
              : check === "unreachable" ? t.planUnreachable
              : check === "limited" ? t.planLimited
              : check === "ended" ? t.planSessionEnded
              : null}
          </span>
          {check === "ended" && (
            <Button
              ref={signInAgainButton}
              variant="secondary"
              size="sm"
              className="aria-disabled:cursor-default aria-disabled:opacity-50"
              aria-disabled={signingIn || undefined}
              onClick={() => {
                if (!signingIn) void signIn(false)
              }}
            >
              {t.signInAgain}
            </Button>
          )}
          {check === "ended" && signInError && !signingIn && <span role="alert" className="text-destructive">{signInError}</span>}
        </p>
      )}
      {action === "contact" && <TeamContact trialRunning={status.plan === "TRIAL" && runningStates.has(status.state)} />}
      {signedIn && <DesktopUpgradeDialog status={status} offered={action === "subscribe"} returnFocus={focusPlan} />}
      {action === "manage" && (
        <div className="flex flex-col gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            aria-disabled={opening || undefined}
            aria-describedby={manageHint}
            onClick={() => {
              if (!opening) void openPortal()
            }}
          >
            {opening ? (<><Loader2 className="size-4 animate-spin" aria-hidden />{t.opening}</>) : t.manage}
          </Button>
          {/* Ce que le portail permet, résilier compris, et qu'il s'ouvre dans le navigateur : avant d'y aller. */}
          <p id={manageHint} className="text-xs text-muted-foreground">{t.manageHint}</p>
          {billingError && <p role="alert" className="text-sm text-destructive">{billingError}</p>}
        </div>
      )}
    </div>
  )
}

/** Les états d'une licence qui court encore. */
const runningStates = new Set(["ACTIVE", "ENDING", "GRACE"])

/** Le temps que « Copied » reste dit. */
export const COPIED_MS = 2000

/**
 * Ce que l'équipe apportera, puis où écrire : l'adresse telle qu'elle est, en lien vers un e-mail à l'objet rempli, et
 * un bouton qui la copie, pour qui écrit depuis un webmail. Sa zone annoncée, sur sa propre ligne, dit « Copied ». Si la
 * copie n'a pas marché, la carte sélectionne elle-même l'adresse, et la zone dit de la copier à la main. Pendant un
 * essai, seulement l'adresse.
 */
function TeamContact({ trialRunning }: Readonly<{ trialRunning: boolean }>) {
  const t = usePreferencesStore((s) => s.t.desktopLicense)
  const [before, after = ""] = t.teamContact.split("{email}")
  const [copy, setCopy] = useState<"copied" | "failed" | null>(null)
  const address = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    if (copy !== "copied") return
    const timer = setTimeout(() => setCopy(null), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copy])
  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(TEAM_CONTACT)
      setCopy("copied")
    } catch {
      // Un glisser sur le lien le déplace, un double clic n'en prend qu'un mot : l'adresse se sélectionne ici, entière.
      if (address.current) window.getSelection()?.selectAllChildren(address.current)
      setCopy("failed")
    }
  }
  const copyNote = { copied: t.copied, failed: t.copyFailed }
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      {!trialRunning && <p>{t.teamComing}</p>}
      <p>
        {before}
        <a ref={address} href={teamContactHref()} className={cn("select-text", LINK)}>{TEAM_CONTACT}</a>
        {after}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="ml-1 size-6 align-middle"
          title={t.copyAddress}
          aria-label={t.copyAddress}
          onClick={() => void copyAddress()}
        >
          {copy === "copied" ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
        </Button>
        <span role="status" className="block text-xs">{copy && copyNote[copy]}</span>
      </p>
    </div>
  )
}
