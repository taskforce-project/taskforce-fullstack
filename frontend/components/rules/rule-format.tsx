"use client"

import { useState } from "react"

import { Fold } from "@/components/ui/fold"
import type { RulesTexts } from "@/lib/rules/rule-words"

/**
 * Le format d'une règle, pour qui veut le lire : à un clic de plus (R133), et hors de la page tant qu'on ne l'a pas
 * demandé, car il porte des références que les phrases ne montrent jamais (R161).
 */
export function RuleFormat({ value, t }: Readonly<{ value: unknown; t: RulesTexts }>) {
  const [open, setOpen] = useState(false)
  return (
    <Fold title={t.showFormat} open={open} onOpenChange={setOpen}>
      {open && (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-xs">
          {JSON.stringify(value, null, 2)}
        </pre>
      )}
    </Fold>
  )
}
