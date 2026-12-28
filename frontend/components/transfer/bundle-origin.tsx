"use client"

import { useId } from "react"

import type { BundleFrom } from "@/lib/api/project-service"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"

const CHOICES: ReadonlyArray<{ value: BundleFrom; label: "mine" | "someoneElse" }> = [
  { value: "mine", label: "mine" },
  { value: "someone-else", label: "someoneElse" },
]

/**
 * D'où vient un fichier de projet ou d'espace, demandé avant de l'importer (V142, ADR-032) : rien n'est choisi d'avance,
 * et l'import attend la réponse. Du propre TaskForce de la personne, ses niveaux sont gardés ; d'une autre personne,
 * ses textes comptent comme venus du dehors pour les agents. Trois phrases courtes au plus : la question, ce que veut dire
 * « d'une autre personne », et, tant qu'il n'y a pas de réponse, ce qu'il faut faire.
 */
export function BundleOrigin({ value, onChange, disabled = false }: Readonly<{
  value: BundleFrom | null
  onChange: (value: BundleFrom) => void
  disabled?: boolean
}>) {
  const t = usePreferencesStore((s) => s.t.bundleOrigin)
  const name = useId()
  const hintId = useId()
  return (
    <fieldset className="flex flex-col gap-1.5" aria-describedby={hintId} disabled={disabled}>
      <legend className="text-xs font-medium text-foreground">{t.question}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {CHOICES.map((choice) => (
          <label key={choice.value} className={cn("flex items-center gap-1.5 text-xs text-foreground", disabled ? "opacity-60" : "cursor-pointer")}>
            <input
              type="radio"
              name={name}
              value={choice.value}
              checked={value === choice.value}
              onChange={() => onChange(choice.value)}
              className="size-3.5 accent-primary"
            />
            {t[choice.label]}
          </label>
        ))}
      </div>
      <p id={hintId} className="text-[11px] text-muted-foreground">{t.hint}</p>
      {value === null && <p className="text-[11px] text-muted-foreground">{t.answerFirst}</p>}
    </fieldset>
  )
}
