"use client"

import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { Loader2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import type { LicenseStatus } from "@/lib/api/license-service"
import type { DesktopBillingInterval } from "@/lib/desktop"
import {
  amountNote,
  defaultSeats,
  firstPaymentLine,
  MAX_SEATS,
  MAX_TEAM_NAME,
  MIN_SEATS,
  needsTeamName,
  readSeats,
  seatPriceLine,
  totalLine,
  upgradeLabel,
} from "@/lib/desktop-billing"
import { useLicenseStore } from "@/lib/store/license-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"

const LABEL = "text-xs font-medium uppercase tracking-wide text-muted-foreground"

/** Le refus du service pour moins de sièges que de personnes dans l'équipe (`TeamBilling.Refusal`). */
const TOO_FEW_SEATS = "TOO_FEW_SEATS"

/**
 * Passer l'équipe à l'abonnement, depuis Réglages > Compte de l'app desktop : la période, les sièges et, sans équipe, son
 * nom ; puis la page de paiement de Stripe s'ouvre dans le navigateur. Le dialogue attend ensuite la licence de l'équipe
 * payée, que le store relit (cf. `license-store.ts`), et le dit. Fermé pendant l'attente, il la retrouve à sa réouverture :
 * l'attente continue sans lui. Le bouton qui l'ouvre est son déclencheur : le focus y revient à la fermeture.
 *
 * L'équipe payée change l'offre de la carte (gérer l'abonnement, plus le prendre) : le bouton part, mais le dialogue
 * ouvert reste le temps de dire que le paiement est arrivé. Fermé ensuite, il rend le focus à la carte (`returnFocus`),
 * faute de bouton où le rendre.
 */
export function DesktopUpgradeDialog({ status, offered, returnFocus }: Readonly<{
  status: LicenseStatus
  /** La carte propose l'abonnement : sans, le dialogue n'est là que s'il est ouvert. */
  offered: boolean
  /** Où mettre le focus quand le dialogue se ferme après le départ de son bouton. */
  returnFocus: () => void
}>) {
  const t = usePreferencesStore((s) => s.t.desktopLicense)
  const checkout = useLicenseStore((s) => s.checkout)
  const checkPayment = useLicenseStore((s) => s.checkPayment)
  const resetBilling = useLicenseStore((s) => s.resetBilling)
  const abandonPayment = useLicenseStore((s) => s.abandonPayment)
  const viewPayment = useLicenseStore((s) => s.viewPayment)
  const opening = useLicenseStore((s) => s.opening)
  const checking = useLicenseStore((s) => s.checking)
  const payment = useLicenseStore((s) => s.payment)
  const error = useLicenseStore((s) => s.billingError)
  const refusal = useLicenseStore((s) => s.billingRefusal)
  const prices = useLicenseStore((s) => s.prices)
  const pricesRead = useLicenseStore((s) => s.pricesRead)
  const loadPrices = useLicenseStore((s) => s.loadPrices)
  const ids = useId()
  const named = needsTeamName(status)
  const label = upgradeLabel(t, status)
  const [open, setOpen] = useState(false)
  const [period, setPeriod] = useState<DesktopBillingInterval>("MONTH")
  const [seats, setSeats] = useState(() => String(defaultSeats(status)))
  const [name, setName] = useState("")
  // Les champs se disent faux une fois la demande tentée, pas pendant la saisie.
  const [tried, setTried] = useState(false)
  // « Check again » n'a rien trouvé : la ligne le dit, sinon le bouton redevenu actif serait la seule réponse.
  const [checked, setChecked] = useState(false)
  // « Check again » relit : la ligne dit « Checking… ». Les relectures d'elles-mêmes, toutes les 30 secondes quand le
  // paiement fait attend sa confirmation, ne s'annoncent pas à chaque fois.
  const [asking, setAsking] = useState(false)
  // L'équipe existait au paiement : ses autres personnes recevront l'offre à leur prochain renouvellement. Une équipe que
  // le paiement crée n'a encore personne d'autre, et rien ne dit d'ajout : les invitations ne sont pas encore là.
  const [teamExisted, setTeamExisted] = useState(false)
  const nameField = useRef<HTMLInputElement>(null)
  const seatsField = useRef<HTMLInputElement>(null)
  // « Start again » rend le choix : le focus va à son premier champ, le bouton qui l'avait ayant disparu.
  const restarted = useRef(false)

  // L'attente ne relit d'elle-même que dialogue ouvert ; fermé, au retour sur la fenêtre seulement (cf. license-store.ts).
  useEffect(() => {
    viewPayment(open)
    return () => viewPayment(false)
  }, [open, viewPayment])

  // Les prix sont ceux de Stripe, lus à l'ouverture : sans eux, le dialogue dit que Stripe montrera le montant.
  useEffect(() => {
    if (open) void loadPrices()
  }, [open, loadPrices])

  const seatCount = readSeats(seats)
  // Le service a refusé ces sièges (moins que de personnes dans l'équipe) : sa phrase va au champ, qui se dit faux.
  const seatsRefused = error !== null && refusal === TOO_FEW_SEATS
  const seatsInvalid = (tried && seatCount === null) || seatsRefused
  const nameMissing = named && name.trim().length === 0
  // Un essai, une offre donnée ou une période héritée qui court : Stripe ne prend rien avant sa fin.
  const firstPayment = firstPaymentLine(t, status)
  const note = amountNote(t, prices, pricesRead)
  // La ligne du total, tant que les prix sont à lire ou lus : sans prix, rien à sa place, la phrase sur Stripe suffit.
  const showsTotal = prices !== null || !pricesRead
  // L'attente finie, ou le paiement fait que Stripe n'a pas encore confirmé : la licence se relit à la demande.
  const onDemand = payment === "late" || payment === "confirming" || payment === "unconfirmed"

  const onOpenChange = (next: boolean) => {
    // Un paiement reçu dont le dialogue était fermé ne se redit pas : rouvert plus tard, il repart du choix.
    if (next && payment === "received") resetBilling()
    setOpen(next)
    if (!next) {
      resetBilling()
      setTried(false)
      setChecked(false)
    }
  }

  useEffect(() => {
    if (!restarted.current || payment !== "idle") return
    restarted.current = false
    ;(named ? nameField.current : document.getElementById(`${ids}-${period}`))?.focus()
  }, [payment, named, ids, period])

  const startAgain = () => {
    setChecked(false)
    restarted.current = true
    abandonPayment()
  }

  const checkAgain = async () => {
    if (checking) return
    setChecked(false)
    setAsking(true)
    const paid = await checkPayment()
    setAsking(false)
    if (!paid) setChecked(true)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setTried(true)
    // Le premier champ faux prend le focus : son texte, qui dit quoi changer, se lit avec lui.
    if (nameMissing || seatCount === null) {
      ;(nameMissing ? nameField : seatsField).current?.focus()
      return
    }
    if (opening) return
    setTeamExisted(!named)
    const opened = await checkout({ interval: period, seats: seatCount, ...(named ? { team: name.trim() } : {}) })
    // Les sièges refusés prennent le focus : la phrase du service, qui dit combien en prendre, se lit avec eux.
    if (!opened && useLicenseStore.getState().billingRefusal === TOO_FEW_SEATS) seatsField.current?.focus()
  }

  if (!offered && !open) return null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {offered && (
        <DialogTrigger asChild>
          {/* En contour, comme « Manage subscription » : le bouton le plus fort des réglages n'est pas un achat. */}
          <Button size="sm" variant="outline" className="self-start">{label}</Button>
        </DialogTrigger>
      )}
      {/* L'attente et sa fin n'ont qu'une façon de fermer, nommée : « Close » en bas, sans la croix du coin. La fenêtre de
          l'app descend à 600 px de haut : avec un refus du service, le dialogue défile plutôt que de sortir de l'écran. */}
      <DialogContent
        size="sm"
        className="max-h-[calc(100svh-2rem)] overflow-y-auto"
        showCloseButton={payment === "idle"}
        onCloseAutoFocus={(event) => {
          if (offered) return
          event.preventDefault()
          returnFocus()
        }}
      >
        {payment === "idle" ? (
          <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} noValidate>
            <DialogHeader>
              <DialogTitle>{label}</DialogTitle>
              <DialogDescription>{t.upgradeDescription}</DialogDescription>
            </DialogHeader>
            {named && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${ids}-name`} className={LABEL}>{t.teamName}</label>
                <Input
                  ref={nameField}
                  id={`${ids}-name`}
                  value={name}
                  maxLength={MAX_TEAM_NAME}
                  autoComplete="organization"
                  aria-invalid={(tried && nameMissing) || undefined}
                  aria-describedby={`${ids}-name-hint`}
                  onChange={(event) => setName(event.target.value)}
                />
                <p id={`${ids}-name-hint`} className={cn("text-xs", tried && nameMissing ? "text-destructive" : "text-muted-foreground")}>
                  {tried && nameMissing ? t.teamNameMissing : t.teamNameHint}
                </p>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <p id={`${ids}-period`} className={LABEL}>{t.period}</p>
              <RadioGroup
                aria-labelledby={`${ids}-period`}
                value={period}
                onValueChange={(value) => setPeriod(value === "YEAR" ? "YEAR" : "MONTH")}
                className="flex flex-col gap-2"
              >
                {([["MONTH", t.monthly], ["YEAR", t.yearly]] as const).map(
                  ([value, label]) => (
                    <label
                      key={value}
                      htmlFor={`${ids}-${value}`}
                      className={cn(
                        "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors",
                        period === value ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40",
                      )}
                    >
                      <RadioGroupItem value={value} id={`${ids}-${value}`} className="mt-0.5" />
                      <span className="flex flex-col">
                        <span className="text-sm font-medium text-foreground">{label}</span>
                        {prices && <span className="text-xs text-muted-foreground">{seatPriceLine(t, prices, value)}</span>}
                      </span>
                    </label>
                  ),
                )}
              </RadioGroup>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-seats`} className={LABEL}>{t.seats}</label>
              <Input
                ref={seatsField}
                id={`${ids}-seats`}
                type="number"
                inputMode="numeric"
                min={MIN_SEATS}
                max={MAX_SEATS}
                step={1}
                className="w-32"
                value={seats}
                aria-invalid={seatsInvalid || undefined}
                aria-describedby={showsTotal ? `${ids}-seats-hint ${ids}-total` : `${ids}-seats-hint`}
                onChange={(event) => setSeats(event.target.value)}
              />
              <p id={`${ids}-seats-hint`} className={cn("text-xs", seatsInvalid ? "text-destructive" : "text-muted-foreground")}>
                {tried && seatCount === null ? t.seatsInvalid : seatsRefused ? error : t.seatsHint}
              </p>
            </div>
            <div className="flex flex-col gap-1">
              {showsTotal && (
                <p id={`${ids}-total`} className="text-sm font-medium text-foreground" aria-live="polite">
                  {seatCount === null || !prices ? "\u00a0" : totalLine(t, prices, period, seatCount)}
                </p>
              )}
              {firstPayment && <p className="text-xs text-muted-foreground">{firstPayment}</p>}
              {note && <p className="text-xs text-muted-foreground">{note}</p>}
            </div>
            {error && !seatsRefused && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>{t.cancel}</Button>
              <Button type="submit" size="sm" aria-disabled={opening || undefined}>
                {opening ? (<><Loader2 className="size-4 animate-spin" aria-hidden />{t.opening}</>) : t.continueToPayment}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="flex flex-col gap-4">
            {/* La vue change sans que le focus bouge : son titre et son texte s'annoncent. */}
            <DialogHeader aria-live="polite" aria-atomic="true">
              <DialogTitle>
                {payment === "received" ? t.receivedTitle : payment === "late" ? t.lateTitle
                  : payment === "confirming" || payment === "unconfirmed" ? t.confirmingTitle : t.waitingTitle}
              </DialogTitle>
              <DialogDescription>
                {payment === "received" ? (teamExisted ? t.receivedTeam : t.received) : payment === "late" ? t.late
                  : payment === "confirming" ? t.confirming : payment === "unconfirmed" ? t.unconfirmed : t.waiting}
              </DialogDescription>
            </DialogHeader>
            {payment !== "received" && (
              <p role="status" className="flex min-h-5 items-center gap-2 text-sm text-muted-foreground">
                {payment === "waiting" || (onDemand && asking) ? (
                  <><Loader2 className="size-4 animate-spin" aria-hidden />{onDemand ? t.checking : t.waitingStatus}</>
                ) : onDemand && checked ? t.notYet : null}
              </p>
            )}
            <DialogFooter>
              {(payment === "waiting" || payment === "late") && (
                <Button type="button" variant="ghost" size="sm" className="sm:mr-auto" onClick={startAgain}>
                  {t.startAgain}
                </Button>
              )}
              {onDemand && (
                <Button type="button" variant="outline" size="sm" aria-disabled={checking || undefined}
                  onClick={() => void checkAgain()}>
                  {t.checkAgain}
                </Button>
              )}
              <Button type="button" size="sm" onClick={() => onOpenChange(false)}>{t.close}</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
