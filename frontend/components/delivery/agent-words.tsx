import { Fold } from "@/components/ui/fold"
import { Markdown } from "@/components/ui/lightweight-markdown"
import { leadAndRest } from "@/lib/delivery/result-card"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Ce que l'agent dit avoir fait : son premier paragraphe se lit, le reste de son compte rendu se déplie sur place. Un compte
 * rendu court se lit en entier.
 */
export function AgentWords({ words }: Readonly<{ words: string }>) {
  const readAll = usePreferencesStore((s) => s.t.missions.result.readAll)
  const { lead, rest } = leadAndRest(words)
  return (
    <div className="flex max-w-prose flex-col gap-2 text-sm">
      <Markdown content={lead} compact className="space-y-2 break-words leading-relaxed text-foreground" />
      {rest && (
        <Fold title={readAll}>
          <Markdown content={rest} compact className="space-y-2 break-words leading-relaxed text-foreground" />
        </Fold>
      )}
    </div>
  )
}
