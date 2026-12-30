"use client"

import { Eye, ListTodo, PencilLine, SendHorizontal, SquareCheckBig, type LucideIcon } from "lucide-react"

import { Dial } from "@/components/ui/dial"
import type { MissionFigure } from "@/lib/delivery/mission-figures"
import type { MissionStep, MissionStepKey } from "@/lib/delivery/mission-sequence"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"

const ICON: Readonly<Record<MissionStepKey, LucideIcon>> = {
  understand: Eye, plan: ListTodo, do: PencilLine, check: SquareCheckBig, handover: SendHorizontal,
}

const NOT_YET: ReadonlySet<MissionStep["state"]> = new Set(["not-started", "skipped"])

/** La mission s'est arrêtée à cette étape, ou l'étape a échoué : le centre le dit, sans nombre. */
const endedBadly = (state: MissionStep["state"]): state is "failed" | "stopped" => state === "failed" || state === "stopped"

/**
 * Un nombre court se lit en grand ; « 45/48 », un cran dessous ; « 1204/1310 », encore un. La grande roue a une largeur fixe,
 * pour laisser la sienne à la carte d'à côté : son nombre aussi, sinon les mots du plus grand texte touchent le bord.
 */
function sizeOf(value: string): string {
  if (value.length <= 3) return "text-xl @min-[660px]:text-[34px]"
  return value.length <= 5 ? "text-sm @min-[660px]:text-2xl" : "text-xs tracking-tighter @min-[660px]:text-lg"
}

/**
 * La roue d'une mission : ses cinq étapes en secteurs, celle où elle en est en noir plein, et au centre un nombre vrai avec
 * ce qu'il compte ({@link missionFigure}). Sans nombre connu, le centre dit seulement le nom de l'étape ; avant le départ,
 * qu'elle n'a pas commencé, sans secteur plein. Une étape où la mission s'est arrêtée, ou qui a échoué, le dit sous son nom
 * plutôt qu'un nombre ; l'échec a la teinte rouge. La souris sur un secteur, ou sur la ligne d'une étape, montre le sien ; la
 * liste d'à côté reste ce qu'on lit au clavier et à la voix. Dans un volet, la roue est petite : un mot sous le nombre, ou
 * l'icône de l'étape, jamais un texte sous 12 px.
 */
export function MissionWheel({ steps, shown, figure, live, onPoint, className }: Readonly<{
  steps: readonly MissionStep[]
  /** L'étape montrée : celle que la souris désigne, sinon celle où en est la mission. */
  shown: MissionStep | undefined
  figure: MissionFigure | null
  /** La mission travaille, ou attend une réponse : le secteur montré porte le halo. */
  live: boolean
  onPoint: (key: MissionStepKey | null) => void
  className?: string
}>) {
  const states = usePreferencesStore((s) => s.t.missionSequence.states)
  if (!shown) return null
  const here = !shown.current || shown.state !== "not-started"
  const Icon = ICON[shown.key]
  const ended = endedBadly(shown.state) ? states[shown.state] : null
  return (
    <Dial
      segments={steps.map((step) => ({ key: step.key, icon: ICON[step.key], quiet: NOT_YET.has(step.state), failed: step.state === "failed" }))}
      active={here ? shown.key : null}
      glow={live}
      onPoint={(key) => onPoint(key as MissionStepKey | null)}
      iconClassName="scale-[1.6] @min-[660px]:scale-100"
      className={className}
    >
      {figure && !ended ? (
        <>
          <span className={cn("font-semibold leading-none text-foreground", sizeOf(figure.value))}>{figure.value}</span>
          <span className="mt-0.5 text-xs leading-none text-muted-foreground @min-[660px]:hidden">{figure.unit}</span>
          <span className="mt-1 hidden px-2 text-xs leading-tight text-muted-foreground @min-[660px]:block">{figure.caption}</span>
        </>
      ) : (
        <>
          {here && <Icon className="size-5 text-foreground @min-[660px]:hidden" />}
          <span className={cn("w-min font-medium leading-tight text-foreground @min-[660px]:text-base", here ? "hidden @min-[660px]:block" : "text-xs")}>
            {here ? shown.name : states["not-started"]}
          </span>
          {ended && (
            <span className={cn("mt-0.5 text-xs leading-none", shown.state === "failed" ? "text-ink-red" : "text-muted-foreground")}>{ended}</span>
          )}
        </>
      )}
    </Dial>
  )
}
