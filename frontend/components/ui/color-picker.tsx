"use client"

import { useState } from "react"

import { CONSTANTS_EN } from "@/lib/constants_en"
import { cn } from "@/lib/utils"

/** Préréglages partagés (statuts, libellés…) : formes et encres de la palette, en hex (stockés en base). */
export const COLOR_PRESETS: readonly string[] = [
  "#736e67", // gris
  "#2f6bf6", // bleu
  "#a9c6ff", // ciel
  "#418b5c", // vert
  "#e2f78c", // citron
  "#ffaa0d", // jaune
  "#e14322", // rouge
  "#f99bc3", // rose
  "#1e4fc4", // encre bleue
  "#2d6b45", // encre verte
  "#8a5300", // encre jaune
  "#a3336c", // encre rose
]

const HEX_RE = /^#([0-9a-fA-F]{6})$/

/**
 * Sélecteur de couleur : grille de presets + champ hex libre.
 * Contrôlé via `value` / `onChange`. Le code tapé ne part qu'entier, à Entrée ou en quittant le champ : `onChange` peut
 * enregistrer aussitôt, et ne reçoit jamais une couleur à moitié écrite. Un code incomplet, ou Échap, rend la couleur d'avant.
 */
export function ColorPicker({
  value,
  onChange,
  className,
}: {
  readonly value: string
  readonly onChange: (color: string) => void
  readonly className?: string
}) {
  /** Ce qu'on est en train de taper ; `null` : le champ montre la couleur choisie. */
  const [draft, setDraft] = useState<string | null>(null)

  function commit() {
    if (draft === null) return
    setDraft(null)
    if (HEX_RE.test(draft) && draft.toLowerCase() !== value.toLowerCase()) onChange(draft)
  }

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="grid grid-cols-6 gap-1.5">
        {COLOR_PRESETS.map((color) => (
          <button
            key={color}
            type="button"
            onClick={() => onChange(color)}
            aria-label={color}
            aria-pressed={value.toLowerCase() === color.toLowerCase()}
            className={cn(
              "size-6 rounded-md border transition-all",
              value.toLowerCase() === color.toLowerCase()
                ? "ring-2 ring-offset-1 ring-foreground/60 border-transparent"
                : "border-border/60 hover:scale-110"
            )}
            style={{ backgroundColor: color }}
          />
        ))}
      </div>
      <div className="flex items-center gap-2">
        <span
          className="size-5 shrink-0 rounded-md border border-border/60"
          style={{ backgroundColor: [draft, value].find((color) => color !== null && HEX_RE.test(color)) ?? "transparent" }}
        />
        <input
          type="text"
          value={draft ?? value}
          aria-label={CONSTANTS_EN.accessibility.colorCode}
          onChange={(e) => {
            const typed = e.target.value.trim()
            setDraft((typed.startsWith("#") ? typed : `#${typed}`).slice(0, 7))
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); commit() }
            if (e.key === "Escape") setDraft(null)
          }}
          placeholder="#2f6bf6"
          spellCheck={false}
          className="h-7 min-w-0 flex-1 rounded-md border border-input bg-field px-2 text-xs font-mono outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
      </div>
    </div>
  )
}
