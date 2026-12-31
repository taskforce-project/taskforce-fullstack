"use client"

import { ChoiceChip } from "@/components/ui/choice-chip"
import { WEBHOOK_EVENTS } from "@/lib/api/integration-service"

/**
 * Puces des événements d'un workspace (webhooks sortants, canaux Slack) : aucune sélection = tous les événements.
 */
export function EventPicker({ value, onChange }: Readonly<{ value: string[]; onChange: (next: string[]) => void }>) {
  function toggle(event: string) {
    onChange(value.includes(event) ? value.filter((e) => e !== event) : [...value, event])
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {WEBHOOK_EVENTS.map((event) => (
        <ChoiceChip key={event} pressed={value.includes(event)} onClick={() => toggle(event)}>{event}</ChoiceChip>
      ))}
      <span className="text-2xs text-muted-foreground">{value.length === 0 ? "All events" : ""}</span>
    </div>
  )
}
