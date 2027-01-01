"use client"

import { type CSSProperties, Fragment, useId, useState } from "react"

import { LINK } from "@/lib/utils/link"
import { Fold } from "@/components/ui/fold"
import { commandParts, foldCommand, textParts, UNSEEN_CHIP, unseenCodes, webCodes, webParts } from "@/lib/delivery/approval-command"
import { fillText } from "@/lib/delivery/result-card"
import { usePreferencesStore } from "@/lib/store/preferences-store"

const FOCUS = "rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"

const count = (n: number): string => n.toLocaleString("en-US")

/**
 * Une ligne de la commande, sous son numéro : trop longue pour l'écran, elle continue en retrait, sans numéro, et ne
 * passe pas pour une commande de plus. Lue de gauche à droite comme elle s'écrit : des lettres de droite à gauche ne
 * déplacent pas les caractères qui les entourent (R159 de #567, L4 et L5). Le numéro n'est pas du texte, la copie ne le
 * prend pas, et un lecteur d'écran ne le lit pas (son texte de remplacement est vide, m1 de #609).
 */
const LINE = "relative block pl-[calc(var(--gutter)_+_0.5rem)] [unicode-bidi:bidi-override] before:absolute before:left-0 "
  + "before:w-(--gutter) before:text-right before:text-muted-foreground before:content-[attr(data-line)_/_'']"

/** Une ligne sans numéro : le titre d'une pull request, qui n'en a qu'une. */
const PLAIN = "block [unicode-bidi:bidi-override]"

/** Un nom sur une ligne (une branche, un dépôt), marqué comme une commande. Son cadre pose le sens de lecture ({@link LINE}). */
export function MarkedName({ text }: Readonly<{ text: string }>) {
  return (
    <>
      {commandParts(text).map((part) => part.kind === "text"
        ? <Fragment key={part.at}>{part.text}</Fragment>
        : <span key={part.at} className={UNSEEN_CHIP}>{part.code}</span>)}
    </>
  )
}

/**
 * Le texte de la commande, chaque caractère qui ne se voit pas marqué par son code ; rendu par React, jamais en HTML. `web` :
 * l'adresse ou la requête d'une lecture du web, marquée comme sur la page de vérification et dans la liste des sources.
 * `plain` : un texte qui se lit (une pull request), où seul ce qui ne se voit pas est marqué.
 */
export function CommandText({ text, web = false, numbered = true, plain = false }: Readonly<{
  text: string; web?: boolean; numbered?: boolean; plain?: boolean
}>) {
  const lines = text.split("\n")
  // La colonne des numéros a la largeur du plus grand, en chiffres : « 69 » ou « 1 024 » ne débordent pas sur le texte, au
  // téléphone non plus.
  const gutter = { "--gutter": `${Math.max(2, String(lines.length).length)}ch` } as CSSProperties
  return (
    <>
      {lines.map((line, n) => (
        <span key={n} data-line={numbered ? n + 1 : undefined} className={numbered ? LINE : PLAIN} style={numbered ? gutter : undefined}>
          {(plain ? textParts(line) : web ? webParts(line) : commandParts(line)).map((part) => part.kind === "text"
            ? <span key={part.at}>{part.text}</span>
            : <span key={part.at} className={UNSEEN_CHIP}>{part.code}</span>)}
          {n < lines.length - 1 && "\n"}
        </span>
      ))}
    </>
  )
}

/** La demande porte des caractères que l'écran ne montre pas : dit en tête de ce qui accorde, la commande ouverte juste dessous. */
export function UnseenNotice({ id, codes }: Readonly<{ id: string; codes: string[] }>) {
  const t = usePreferencesStore((s) => s.t.missions)
  return (
    <p id={id} className="break-words rounded-md bg-tint-yellow px-3 py-2 font-medium text-foreground">
      {fillText(t.requestUnseen, { codes: codes.join(", ") })}
    </p>
  )
}

/**
 * L'outil, puis la commande entière, repliée après quelques lignes ; « Show all » est un bouton, au clavier comme à la souris.
 * `onUnfold` : la commande vient d'être montrée entière (la carte n'accorde qu'après, R159 de #567, M1). `whole` : jamais
 * repliée (une lecture du web, R159 de #570, M3).
 */
function CommandBlock({ tool, text, onUnfold, whole = false, warned = false }: Readonly<{
  tool: string; text: string; onUnfold?: () => void; whole?: boolean; warned?: boolean
}>) {
  const t = usePreferencesStore((s) => s.t.missions)
  const [all, setAll] = useState(false)
  const id = useId()
  const fold = whole ? { ...foldCommand(text), head: text, folded: false } : foldCommand(text)
  const codes = warned ? [] : whole ? webCodes(text) : unseenCodes(text)
  const showAll = fold.lines > 1
    ? fillText(t.commandShowAll, { lines: count(fold.lines), characters: count(fold.characters) })
    : fillText(t.commandShowAllOneLine, { characters: count(fold.characters) })
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs">
      <span className="font-medium text-muted-foreground">{tool}</span>
      <pre id={id} className="whitespace-pre-wrap wrap-anywhere rounded-md bg-block-soft px-2.5 py-2 font-mono text-xs leading-relaxed text-foreground">
        <code dir="ltr"><CommandText text={all || !fold.folded ? text : fold.head} web={whole} /></code>
      </pre>
      {fold.folded && (
        <button type="button" aria-expanded={all} aria-controls={id} onClick={() => { if (!all) onUnfold?.(); setAll(!all) }}
          className={`w-fit font-medium ${LINK} ${FOCUS}`}>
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
 * `whole` : l'adresse ou la requête d'une lecture du web, tout ce que la personne a à juger, se montre toujours, entière
 * et dépliée (R159 de #570, M3), sous un nom qui se lit : « The address » ou « The search », pas le nom interne de l'outil,
 * qui passerait sinon au premier plan (R161 de #570, F4). Une commande qui porte un caractère marqué s'ouvre d'office, où
 * qu'elle se montre : l'avertissement se lit sans un clic. `warned` : la carte l'a déjà dit en tête, il ne se répète pas.
 */
export function ApprovalCommand({ tool, text, open = false, whole = false, warned = false, onUnfold }: Readonly<{
  tool: string
  text: string
  open?: boolean
  whole?: boolean
  warned?: boolean
  onUnfold?: () => void
}>) {
  const t = usePreferencesStore((s) => s.t.missions)
  if (whole) return <CommandBlock tool={tool === "WebSearch" ? t.commandQuery : t.commandAddress} text={text} whole warned={warned} />
  if (open || unseenCodes(text).length > 0) return <CommandBlock tool={tool} text={text} onUnfold={onUnfold} warned={warned} />
  return (
    <Fold title={t.showCommand}><CommandBlock tool={tool} text={text} onUnfold={onUnfold} /></Fold>
  )
}
