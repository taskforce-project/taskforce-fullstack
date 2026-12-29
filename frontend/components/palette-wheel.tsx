"use client"

import { useMemo } from "react"

import { Dial, type DialSegment } from "@/components/ui/dial"
import { fillText } from "@/lib/delivery/result-card"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useProjectStore } from "@/lib/store/project-store"
import { useUserStore } from "@/lib/store/user-store"
import { waitingCount } from "@/lib/window/waiting"

/** Une destination de la roue : la ligne de la palette qu'elle montre, son icône et son nom. */
export interface Destination extends DialSegment {
  readonly name: string
}

/** Ce que le moyeu ajoute au nom : un nombre vrai quand il y en a un, sinon ce qu'on y trouve. */
function useCaption(key: string | undefined): string | null {
  const t = usePreferencesStore((s) => s.t.search.wheel)
  const projects = useProjectStore((s) => s.projects)
  const approvals = useDeliveryStore((s) => s.openApprovals)
  const runs = useDeliveryStore((s) => s.workspaceRuns)
  const me = useUserStore((s) => s.user?.id)
  if (key === undefined) return null
  if (key === "screen-waitingForYou") {
    const count = waitingCount(approvals, runs, me)
    if (count === 0) return t.nothingWaiting
    return count === 1 ? t.oneWaiting : fillText(t.waiting, { count })
  }
  if (key === "screen-projects") {
    const count = projects.filter((project) => project.status !== "ARCHIVED").length
    return count === 1 ? t.oneProject : fillText(t.projects, { count })
  }
  return (t.captions as Readonly<Record<string, string>>)[key] ?? null
}

/**
 * « Where to? » : les destinations de l'app en roue, à côté de la liste, tant que rien n'est tapé. Chacune est aussi une
 * ligne de la liste, la même : la souris sur un secteur choisit sa ligne, la ligne choisie au clavier désigne son secteur,
 * et un clic l'ouvre. La roue ne porte donc rien qu'on ne trouve au clavier (cf. {@link Dial}).
 */
export function PaletteWheel({ destinations, selected, onSelect, onOpen }: Readonly<{
  destinations: readonly Destination[]
  /** La ligne choisie dans la palette, une destination ou non. */
  selected: string
  onSelect: (key: string) => void
  onOpen: (key: string) => void
}>) {
  const title = usePreferencesStore((s) => s.t.search.wheel.title)
  const here = useMemo(() => destinations.find((destination) => destination.key === selected), [destinations, selected])
  const caption = useCaption(here?.key)
  return (
    <div data-slot="palette-wheel" className="hidden w-72 shrink-0 items-center justify-center p-3 min-[760px]:flex [@media(max-height:560px)]:hidden">
      <Dial
        segments={destinations}
        active={here?.key ?? null}
        glow
        onPoint={(key) => { if (key) onSelect(key) }}
        onPick={onOpen}
        className="w-full"
      >
        <span className="px-1 text-[0.9375rem] font-semibold leading-tight text-foreground">{here?.name ?? title}</span>
        {caption && <span className="mt-1 max-w-[88px] text-2xs leading-tight text-muted-foreground">{caption}</span>}
      </Dial>
    </div>
  )
}
