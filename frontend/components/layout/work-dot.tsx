"use client"

import type { DeliveryRun } from "@/lib/api/delivery-service"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useUserStore } from "@/lib/store/user-store"
import { cn } from "@/lib/utils"
import { isMine, runState, type WorkState } from "@/lib/window/missions"

const COLOR: Record<WorkState, string> = {
  working: "bg-brand",
  waiting: "bg-shape-yellow",
  failed: "bg-shape-red",
  done: "bg-current opacity-35",
}

/** L'état d'un travail en un point (R57) : au travail, en attente de vous, en échec, terminé ; son nom au survol. */
export function WorkDot({ state, className }: Readonly<{ state: WorkState; className?: string }>) {
  const label = usePreferencesStore((s) => s.t.window.states[state])
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-state={state}
      className={cn("inline-block size-1.5 shrink-0 rounded-full", COLOR[state], className)}
    />
  )
}

/**
 * Le point d'une mission, le même dans la barre de gauche, les listes et sa vue du travail : orange dès qu'une de ses
 * demandes attend la personne. L'app le sait des demandes ouvertes de l'espace (R128) ; un écran qui lit la chronologie de
 * la mission le sait aussitôt, et le dit par `asks`. Le résultat d'une mission n'attend que la personne qui l'a déléguée :
 * pour les autres, elle est finie.
 */
export function RunDot({ run, asks = false, className }: Readonly<{ run: DeliveryRun; asks?: boolean; className?: string }>) {
  const open = useDeliveryStore((s) => s.openApprovals.some((row) => row.runId === run.id))
  const mine = useUserStore((s) => isMine(run, s.user?.id))
  const state = runState(run, asks || open)
  return <WorkDot state={state === "waiting" && run.status === "DONE" && !mine ? "done" : state} className={className} />
}
