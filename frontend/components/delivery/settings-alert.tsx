"use client"

import { useEffect, useState } from "react"
import { Loader2, ShieldAlert } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import type { DeliveryRun } from "@/lib/api/delivery-service"
import { ACCEPT_COMMAND, isSettingsAlert } from "@/lib/delivery/settings-alert"
import { fillText } from "@/lib/delivery/result-card"
import type { DesktopGateHold } from "@/lib/desktop"
import { acceptsInApp, useDesktopRunnerStore } from "@/lib/store/desktop-runner-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { parseServerDate } from "@/lib/utils/server-date"

/**
 * La carte d'une mission plus ancienne que l'alerte ne la propose pas : l'alerte d'une mission plus récente s'accepte de
 * la sienne (R159, second tour de #571). Une alerte posée ailleurs sur l'ordinateur n'a pas de numéro ici, celui d'une
 * autre base ne se compare pas (F1) : c'est le moment où elle a été posée qui compte, après la fin de la mission.
 */
function olderThan(hold: DesktopGateHold, run: Pick<DeliveryRun, "id" | "endedAt">): boolean {
  if (hold.run !== null) return hold.run > run.id
  if (!hold.at || !run.endedAt) return false
  return parseServerDate(run.endedAt).getTime() < Date.parse(hold.at)
}

/**
 * Là où une mission s'arrête, ou ne part pas, parce que les réglages de Claude Code ont changé sur l'ordinateur (N1, revue
 * de #571) : comment accepter ce changement, si la personne l'a fait elle-même. Dans l'app de bureau, un bouton, qui dit
 * avant d'agir quelles clés ont changé, pendant quelle mission, et que les missions reprendront avec ces réglages ; pour
 * un runner lancé à la main, la commande. Une fois l'alerte levée, plus rien ne se montre. L'alerte est celle du compte
 * de l'ordinateur : posée dans un autre travail, elle refuse aussi les missions de celui-ci, et s'accepte d'ici (F1).
 */
export function SettingsAlert({ run, compact = false }: Readonly<{
  run: Pick<DeliveryRun, "id" | "status" | "error" | "endedAt">
  compact?: boolean
}>) {
  const t = usePreferencesStore((s) => s.t.missions.settingsAlert)
  const alert = run.status === "FAILED" && isSettingsAlert(run.error)
  const inApp = alert && acceptsInApp()
  const hold = useDesktopRunnerStore((s) => s.hold)
  const checked = useDesktopRunnerStore((s) => s.checked)
  const accepting = useDesktopRunnerStore((s) => s.accepting)
  const fetchHold = useDesktopRunnerStore((s) => s.fetchHold)
  const acceptSettings = useDesktopRunnerStore((s) => s.acceptSettings)
  const [accepted, setAccepted] = useState(false)

  useEffect(() => {
    if (inApp) void fetchHold()
  }, [inApp, fetchHold])

  if (!alert || accepted) return null
  const box = compact ? "flex flex-col gap-1.5 text-[11px]" : "flex flex-col gap-2 border border-border bg-card p-3 text-xs"

  if (!inApp) {
    const [before, after] = t.command.split("{command}")
    return (
      <div role="note" aria-label={t.label} className={box}>
        <p className="text-foreground">
          {before}<code className="bg-muted px-1 font-mono">{ACCEPT_COMMAND}</code>{after}
        </p>
      </div>
    )
  }

  // Pas encore lue, déjà levée, ou ses réglages sont revenus : rien à accepter ; ni sur la carte d'une mission plus
  // ancienne qu'elle.
  if (!checked || !hold || olderThan(hold, run)) return null
  // La mission dont l'alerte tient : celle-ci, une mission d'avant, qui l'a fait refuser, ou celle d'un autre travail.
  let mission = hold.issue ? fillText(t.earlierMission, { issue: hold.issue }) : t.anEarlierMission
  if (hold.run === null) mission = t.otherWork
  else if (hold.run === run.id) mission = t.thisMission

  async function onAccept() {
    if (await acceptSettings()) {
      setAccepted(true)
      toast.success(t.accepted)
    } else {
      toast.error(useDesktopRunnerStore.getState().error ?? t.accept)
    }
  }

  return (
    <div role="note" aria-label={t.label} className={box}>
      <p className="flex items-start gap-1.5 text-foreground">
        <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-ink-yellow" aria-hidden="true" />
        <span>{hold.policy ? fillText(t.policyChanged, { mission }) : fillText(t.changed, { mission, keys: hold.keys.join(", ") })}</span>
      </p>
      <p className="text-muted-foreground">{t.explain}</p>
      <Button size="sm" variant="outline" className="w-fit" disabled={accepting} onClick={() => void onAccept()}>
        {accepting && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
        {t.accept}
      </Button>
    </div>
  )
}
