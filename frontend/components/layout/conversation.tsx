"use client"

import { AgentChat } from "@/components/agent/agent-chat"
import { Composer } from "@/components/agent/composer"
import { useCortexStore } from "@/lib/store/cortex-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"

/**
 * La conversation avec Cortex dans sa colonne (R119, séance n°18) : elle vit dans le shell, et reste la même d'un
 * écran à l'autre. Son texte tient sur une colonne de 720 px au plus, centrée ; le compositeur est en bas, à la même
 * largeur, avec dessous le modèle et l'indicateur de contexte. Sans volet, elle prend toute la place ; à côté d'un
 * volet, elle garde 360 px au moins. Tant que rien n'est dit, ce qui attend, les suggestions et le compositeur se
 * tiennent au milieu de la hauteur, au lieu de laisser un grand vide au-dessus d'eux ; au premier message, le
 * compositeur descend à sa place, sans glisser quand la personne a demandé moins de mouvement.
 */
export function Conversation() {
  const label = usePreferencesStore((s) => s.t.shell.chatLabel)
  const empty = useCortexStore((s) => s.turns.length === 0 && s.conversationId === null && s.sentAt === null)
  return (
    <section aria-label={label} className="cortex-column flex min-h-0 min-w-90 flex-1 flex-col">
      <AgentChat layout="column" />
      <div className="shrink-0 px-3 pb-2 pt-1 md:px-4">
        <div className="mx-auto w-full max-w-[720px]">
          <Composer variant="column" />
        </div>
      </div>
      {/* La moitié de ce que l'arrivée et le compositeur laissent libre (27,5rem pour les deux, au plus) : une hauteur qui
          ne dépend pas de leur contenu, pour descendre d'un trait quand il change. */}
      <div
        aria-hidden="true"
        data-slot="arrival-space"
        data-open={empty || undefined}
        className={cn(
          "shrink-0 transition-[height] duration-200 ease-out motion-reduce:transition-none",
          empty ? "h-[max(0px,calc((100%-27.5rem)/2))]" : "h-0",
        )}
      />
    </section>
  )
}
