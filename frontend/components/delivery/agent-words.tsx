import { Fold } from "@/components/ui/fold"
import { Markdown } from "@/components/ui/lightweight-markdown"
import { fillText, leadAndRest, paragraphCount } from "@/lib/delivery/result-card"
import { usePreferencesStore } from "@/lib/store/preferences-store"

const TEXT = "space-y-2 break-words leading-relaxed text-foreground"

/**
 * Ce que l'agent dit avoir fait, dans un bloc à part, sous le nom que TaskForce lui donne : ses mots se lisent à côté des
 * contrôles et des boutons, sans jamais passer pour eux (`quoted`). Son premier paragraphe se lit, le reste de son compte
 * rendu se déplie sur place, et la ligne qui l'ouvre dit combien il en reste : c'est souvent là qu'il écrit ses réserves. Un
 * compte rendu court se lit en entier.
 */
export function AgentWords({ words }: Readonly<{ words: string }>) {
  const t = usePreferencesStore((s) => s.t.missions.result)
  const { lead, rest } = leadAndRest(words)
  const left = paragraphCount(rest)
  return (
    <div role="group" aria-label={t.inItsWords} data-slot="agent-words"
      className="flex flex-col gap-2 rounded-r-md border-l-2 border-foreground/25 bg-block-soft px-4 py-3 text-sm">
      <p className="text-xs font-medium text-muted-foreground">{t.inItsWords}</p>
      <div className="flex max-w-prose flex-col gap-2">
        <Markdown content={lead} quoted className={TEXT} />
        {rest && (
          <Fold title={left === 1 ? t.readRestOne : fillText(t.readRest, { count: left })}>
            <Markdown content={rest} quoted className={TEXT} />
          </Fold>
        )}
      </div>
    </div>
  )
}
