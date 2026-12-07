"use client"

import { useId, useState } from "react"

import { commandParts, foldCommand, unseenCodes } from "@/lib/delivery/approval-command"
import { fillText } from "@/lib/delivery/result-card"
import { usePreferencesStore } from "@/lib/store/preferences-store"

const FOCUS = "rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"

const count = (n: number): string => n.toLocaleString("en-US")

/** Le texte de la commande, chaque caractère qui ne se voit pas marqué par son code ; rendu par React, jamais en HTML. */
function CommandText({ text }: Readonly<{ text: string }>) {
  return (
    <>
      {commandParts(text).map((part) => part.kind === "text"
        ? <span key={part.at}>{part.text}</span>
        : <span key={part.at} className="mx-px rounded-[2px] bg-tint-yellow px-0.5 text-ink-yellow">{part.code}</span>)}
    </>
  )
}

/**
 * L'outil, puis la commande entière, repliée après quelques lignes ; « Show all » est un bouton, au clavier comme à la souris.
 * `onUnfold` : la commande vient d'être montrée entière (la carte n'accorde qu'après, R159 de #567, M1).
 */
function CommandBlock({ tool, text, onUnfold }: Readonly<{ tool: string; text: string; onUnfold?: () => void }>) {
  const t = usePreferencesStore((s) => s.t.missions)
  const [all, setAll] = useState(false)
  const id = useId()
  const fold = foldCommand(text)
  const codes = unseenCodes(text)
  const showAll = fold.lines > 1
    ? fillText(t.commandShowAll, { lines: count(fold.lines), characters: count(fold.characters) })
    : fillText(t.commandShowAllOneLine, { characters: count(fold.characters) })
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[11px]">
      <span className="font-medium text-muted-foreground">{tool}</span>
      <pre id={id} className="whitespace-pre-wrap break-all bg-muted px-1.5 py-1 font-mono text-[11px] leading-relaxed text-foreground">
        <code><CommandText text={all || !fold.folded ? text : fold.head} /></code>
      </pre>
      {fold.folded && (
        <button type="button" aria-expanded={all} aria-controls={id} onClick={() => { if (!all) onUnfold?.(); setAll(!all) }}
          className={`w-fit text-muted-foreground underline-offset-2 hover:text-foreground hover:underline ${FOCUS}`}>
          {all ? t.commandShowLess : showAll}
        </button>
      )}
      {codes.length > 0 && <p className="text-ink-yellow">{fillText(t.commandUnseen, { codes: codes.join(", ") })}</p>}
    </div>
  )
}

/**
 * La commande qu'une demande porte, là où l'on accorde ou refuse (R133 : une phrase d'abord, le brut à deux clics, rien
 * de supprimé) : derrière « Show the command », l'outil puis la commande entière, en chasse fixe et à la ligne, repliée
 * après quelques lignes. `open` : l'interrupteur « Show commands » de la vue du travail est mis, le premier clic tombe.
 */
export function ApprovalCommand({ tool, text, open = false, onUnfold }: Readonly<{
  tool: string
  text: string
  open?: boolean
  onUnfold?: () => void
}>) {
  const t = usePreferencesStore((s) => s.t.missions)
  if (open) return <CommandBlock tool={tool} text={text} onUnfold={onUnfold} />
  return (
    <details className="min-w-0 text-[11px]">
      <summary className={`w-fit cursor-pointer text-muted-foreground hover:text-foreground ${FOCUS}`}>{t.showCommand}</summary>
      <div className="mt-1"><CommandBlock tool={tool} text={text} onUnfold={onUnfold} /></div>
    </details>
  )
}
