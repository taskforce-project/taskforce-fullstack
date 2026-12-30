"use client"

import type { ReactNode } from "react"
import { ArrowRight, CircleHelp, FileDiff, GitBranch, GitCommitHorizontal, Globe, Lock, type LucideIcon } from "lucide-react"

import { MarkedName } from "@/components/sheets/approval-command"
import type { PullRequestDelivery } from "@/lib/api/delivery-service"
import { leavesLine, leavesParts } from "@/lib/delivery/approval-words"
import { fillText } from "@/lib/delivery/result-card"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"

/** Un fait de la livraison. Un nom de branche ou de dépôt se lit entier : il passe à la ligne, jamais coupé par des points. */
function Fact({ icon: Icon, warn = false, mono = false, children }: Readonly<{ icon: LucideIcon; warn?: boolean; mono?: boolean; children: ReactNode }>) {
  return (
    <span
      className={cn(
        "inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-md px-2 py-0.5",
        warn ? "bg-tint-yellow text-ink-yellow" : "bg-soft text-foreground",
        mono ? "font-mono text-xs" : "font-medium",
      )}
    >
      <Icon className={cn("size-3.5 shrink-0", !warn && "text-muted-foreground")} />
      {children}
    </span>
  )
}

/** Un nom se lit de gauche à droite, lettre après lettre, comme il s'écrit : aucune ne déplace celles qui l'entourent. */
const NAME = "min-w-0 wrap-anywhere [unicode-bidi:bidi-override]"

/**
 * Ce qui part, en tête d'une carte de livraison (R161 de #614) : la branche et la base où la pull request propose de la
 * fusionner, le dépôt et qui peut le lire, les commits, les fichiers. Des pastilles pour l'œil ; un lecteur d'écran lit la
 * phrase entière (`leavesLine`), qui dit exactement les mêmes faits. Une visibilité publique ou inconnue se remarque : c'est
 * ce qui change la décision. Un nombre que personne n'a dit ne s'affiche pas ; un nombre que le runner n'a pas pu compter se dit. Un caractère d'un nom qui ne se voit pas se
 * montre par son code, comme dans une commande.
 */
export function DeliveryRoute({ delivery, unshown }: Readonly<{ delivery: PullRequestDelivery; unshown?: number | null }>) {
  const t = usePreferencesStore((s) => s.t.missions)
  const w = t.delivery.leaves
  const { commits, files, uncounted, visibility } = leavesParts(delivery, t, unshown)
  const known = delivery.visibility === "private" ? Lock : delivery.visibility === "public" ? Globe : CircleHelp
  return (
    <div>
      <p className="sr-only">{leavesLine(delivery, t, unshown)}</p>
      <div className="flex min-w-0 flex-wrap gap-1.5" aria-hidden="true" data-slot="delivery-route">
        <Fact icon={GitBranch} mono>
          {delivery.branch ? (
            <span className={NAME} dir="ltr">
              <MarkedName text={delivery.branch} />
              <ArrowRight className="mx-1 inline size-3 align-[-0.1em] text-muted-foreground" />
              <MarkedName text={delivery.base} />
            </span>
          ) : <span className={NAME} dir="ltr"><MarkedName text={fillText(w.intoBase, { base: delivery.base })} /></span>}
        </Fact>
        <Fact icon={known} warn={delivery.visibility !== "private"}>
          <span className={NAME} dir="ltr"><MarkedName text={fillText(w.where, { repo: delivery.repo, visibility })} /></span>
        </Fact>
        {commits && <Fact icon={GitCommitHorizontal}>{commits}</Fact>}
        {files && <Fact icon={FileDiff}>{files}</Fact>}
      </div>
      {/* Le runner n'a pas pu compter les fichiers : la carte le dit, elle ne se tait pas. */}
      {uncounted && <p className="mt-1 text-xs text-ink-yellow">{uncounted}</p>}
    </div>
  )
}
