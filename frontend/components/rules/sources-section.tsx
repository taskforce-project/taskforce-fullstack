"use client"

import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { AlertTriangle, Loader2, Plus, X } from "lucide-react"
import { toast } from "sonner"

import { Fold } from "@/components/ui/fold"
import { SectionHeader } from "@/components/ui/section-header"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { UNSEEN_CHIP, webCodes, webParts } from "@/lib/delivery/approval-command"
import { coversBelow } from "@/lib/evidence/verifier/sources"
import { dayOf, fill, type RulesTexts } from "@/lib/rules/rule-words"
import { sourceProblem } from "@/lib/rules/source-problem"
import { useSourcesStore } from "@/lib/store/sources-store"
import { browserAddress, hostWritten, mixesAlphabets, readableAddress, unicodeHost } from "@/lib/utils/site-name"

/**
 * Où va le focus quand un ajout ou un retrait finit : le champ de l'adresse (ou, la liste pleine, la phrase qui dit pourquoi
 * il n'y est plus), la croix d'une source, ou la ligne du compte.
 */
type FocusTarget = { to: "address" } | { to: "remove"; id: number } | { to: "count" }

/**
 * Une adresse au nom lisible, chaque lettre qui se fait passer pour une lettre latine, ou ne se voit pas, marquée par son
 * code, comme sur la page de vérification et la carte d'une lecture du web (la même fonction) : rendue par React, jamais en
 * HTML.
 */
function MarkedAddress({ text }: Readonly<{ text: string }>) {
  return (
    <>
      {webParts(text).map((part) => part.kind === "text"
        ? <span key={part.at}>{part.text}</span>
        : <span key={part.at} className={UNSEEN_CHIP}>{part.code}</span>)}
    </>
  )
}

/**
 * Les sources de l'espace (ADR-032), dans l'écran des règles et des sources : les adresses du web que les agents lisent sans
 * demander. Chacune se montre en texte, jamais en lien, telle que le serveur la garde ; ce qu'elle couvre, jugé par le code
 * du vérificateur, le même que celui du runner (R159 de #570, M1) ; qui l'a donnée et quand. Un propriétaire ou un
 * administrateur en ajoute et en retire ; tout membre les lit. La limite se dit avant le champ de l'adresse, qu'elle décrit :
 * un site qui montre ce qu'il reçoit en ferait une sortie (R161 de #570, M1).
 *
 * <p>L'espace garde et compare le nom d'un site sous sa forme ASCII (`xn--bcher-kva.de`) : la liste le montre lisible
 * (`bücher.de`), puis cette forme en gris. Un nom qui mêle des alphabets, comme un sosie d'un autre site, reçoit un
 * avertissement à l'ajout, sans refus (R161 de #570, second tour), comme un nom dont la liste marquera une lettre : un sosie
 * écrit dans un seul alphabet (R161 de #595, F4).</p>
 */
export function SourcesSection({ slug, t }: Readonly<{ slug: string; t: RulesTexts }>) {
  const w = t.sources
  const list = useSourcesStore((s) => (s.slug === slug ? s.sources : null))
  const loadFailed = useSourcesStore((s) => s.loadFailed)
  const saving = useSourcesStore((s) => s.saving)
  const fetchSources = useSourcesStore((s) => s.fetchSources)
  const addSource = useSourcesStore((s) => s.addSource)
  const removeSource = useSourcesStore((s) => s.removeSource)
  const [url, setUrl] = useState("")
  const [note, setNote] = useState("")
  const urlId = useId()
  const noteId = useId()
  const limitId = useId()
  const scopeId = useId()
  const problemId = useId()
  const lookalikeId = useId()
  const [problem, setProblem] = useState<string | null>(null)
  // Sous le refus d'un nom que le serveur ne lit pas comme un navigateur : l'adresse telle que le navigateur la lit (M2).
  const [inAscii, setInAscii] = useState<string | null>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const countRef = useRef<HTMLParagraphElement>(null)
  const fullRef = useRef<HTMLParagraphElement>(null)
  const problemRef = useRef<HTMLDivElement>(null)
  const lookalikeRef = useRef<HTMLParagraphElement>(null)
  const crosses = useRef(new Map<number, HTMLButtonElement>())
  const [focusTo, setFocusTo] = useState<FocusTarget | null>(null)
  const focused = useRef<FocusTarget | null>(null)
  // Le nom tapé, jugé à mesure : il mêle des alphabets, comme un sosie d'un autre site (UTS #39), ou il a un caractère que la
  // liste marquera, une lettre qui ne se voit pas, ou un sosie dans un mot dont chaque lettre passe pour latine, même tout
  // entier dans un alphabet (R161 de #595, F4) ; un vrai nom russe ou grec, non (second tour, M1).
  const typedHost = hostWritten(url)
  const lookalike = typedHost !== null && (mixesAlphabets(typedHost) || webCodes(unicodeHost(typedHost)).length > 0)

  useEffect(() => {
    if (slug) void fetchSources(slug)
  }, [slug, fetchSources])

  // Au clavier, le focus va où il sert une fois l'enregistrement fini : les boutons sont désactivés pendant, et un retrait
  // fait disparaître sa croix. Sans cela, il tombait sur le conteneur du dialogue (R161 de #570, F2). L'ajout qui remplit la
  // liste ôte le formulaire : le focus va alors à la phrase qui dit pourquoi (second tour, N5).
  useEffect(() => {
    if (focusTo === null || saving || focused.current === focusTo) return
    focused.current = focusTo
    const cross = focusTo.to === "remove" ? crosses.current.get(focusTo.id) : undefined
    const target = (focusTo.to === "address" ? urlRef.current ?? fullRef.current : cross) ?? countRef.current
    target?.focus()
  }, [focusTo, saving, list])

  // Dans une fenêtre basse, le refus et l'avertissement tombaient sous le bord visible quand on arrive au champ au clavier :
  // chacun se met en vue quand il paraît, une fois, sans faire défiler plus qu'il ne faut, et après le focus, qui sinon ne
  // ramènerait que le champ (R161 de #595, F3).
  useEffect(() => {
    if (problem !== null) problemRef.current?.scrollIntoView({ block: "nearest" })
  }, [problem])
  useEffect(() => {
    if (lookalike) lookalikeRef.current?.scrollIntoView({ block: "nearest" })
  }, [lookalike])

  async function add(event: FormEvent) {
    event.preventDefault()
    if (!url.trim()) return
    // Sans son schéma, le navigateur ne disait que « Please enter a URL. » : TaskForce dit ce qui manque, avant tout envoi
    // (R161 de #570, F3), comme le caractère qu'une adresse ne tient pas, et où (second tour, N2).
    const refused = sourceProblem(url.trim(), w)
    if (refused !== null) {
      setProblem(refused)
      setInAscii(null)
      setFocusTo({ to: "address" })
      return
    }
    if (await addSource(slug, url.trim(), note.trim() || null)) {
      setUrl("")
      setNote("")
      // Gardée sans refus, la source dit encore qu'elle peut en imiter une autre : la liste la montre, ses lettres marquées.
      if (lookalike) toast.warning(w.addedLookalike)
      else toast.success(w.added)
    } else {
      // Un refus du serveur reste sous le champ, comme ceux que l'app voit avant l'envoi, et non dans un toast qui passe
      // (R161 de #595, M2) ; une panne se dit en toast.
      const refusal = useSourcesStore.getState().refusal
      if (refusal !== null) {
        setProblem(refusal.reason)
        setInAscii(refusal.readOtherwise ? browserAddress(url.trim()) : null)
      } else {
        toast.error(useSourcesStore.getState().error ?? w.failed)
      }
    }
    setFocusTo({ to: "address" })
  }

  /**
   * L'adresse telle que les navigateurs la lisent, mise dans le champ d'un geste, au clavier comme à la souris : le refus
   * s'efface, le focus reste au champ, et il n'y a rien à retaper (R161 de #595, second tour, F2).
   */
  function takeAscii(address: string) {
    setUrl(address)
    setProblem(null)
    setInAscii(null)
    urlRef.current?.focus()
  }

  async function remove(id: number) {
    const sources = list?.sources ?? []
    const at = sources.findIndex((source) => source.id === id)
    const next = sources[at + 1] ?? sources[at - 1]
    if (await removeSource(slug, id)) {
      toast.success(w.removed)
      setFocusTo(next ? { to: "remove", id: next.id } : { to: "count" })
    } else {
      toast.error(useSourcesStore.getState().error ?? w.failed)
      setFocusTo({ to: "remove", id })
    }
  }

  const full = list !== null && list.sources.length >= list.max
  const described = [problem === null ? null : problemId, lookalike ? lookalikeId : null, scopeId, limitId].filter(Boolean).join(" ")

  return (
    <section aria-labelledby="rules-sources" className="flex flex-col gap-3">
      <SectionHeader id="rules-sources" title={w.title} description={w.intro} help={<><p>{w.covers}</p><p>{w.inTask}</p></>} />
      {list === null ? (
        loadFailed ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground">{w.loadFailed}</p>
            <Button variant="outline" size="sm" onClick={() => void fetchSources(slug)}>{t.retry}</Button>
          </div>
        ) : (
          <div className="flex justify-center py-4"><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label={w.title} /></div>
        )
      ) : (
        <>
          {list.sources.length === 0 ? (
            <p className="py-1 text-sm text-muted-foreground">{w.none}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border/60">
              {list.sources.map((source) => {
                const { readable, ascii } = readableAddress(source.url)
                const codes = webCodes(readable)
                return (
                <li key={source.id} className="flex items-start justify-between gap-3 py-3">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="break-all font-mono text-sm text-foreground"><MarkedAddress text={readable} /></span>
                    {ascii !== null && <span className="break-all font-mono text-xs text-muted-foreground">{fill(w.ascii, { host: ascii })}</span>}
                    {codes.length > 0 && <span className="text-xs text-ink-yellow">{fill(w.marked, { codes: codes.join(", ") })}</span>}
                    <span className="text-xs text-muted-foreground">{coversBelow(source.url) ? w.coversUnder : w.coversPage}</span>
                    {source.note && <span className="text-sm text-foreground">{source.note}</span>}
                    <span className="text-xs text-muted-foreground">
                      {source.addedBy ? fill(w.addedBy, { who: source.addedBy, date: dayOf(source.addedAt) }) : fill(w.addedOn, { date: dayOf(source.addedAt) })}
                    </span>
                  </div>
                  {list.canEdit && (
                    <Button type="button" variant="ghost" size="icon" className="size-control-sm shrink-0" disabled={saving}
                      ref={(cross) => { if (cross) crosses.current.set(source.id, cross); else crosses.current.delete(source.id) }}
                      title={fill(w.remove, { url: source.url })} aria-label={fill(w.remove, { url: source.url })}
                      onClick={() => void remove(source.id)}>
                      <X className="size-4" aria-hidden="true" />
                    </Button>
                  )}
                </li>
                )
              })}
            </ul>
          )}
          <p ref={countRef} tabIndex={-1} className="text-xs text-muted-foreground">{fill(w.count, { count: list.sources.length, max: list.max })}</p>
          {list.canEdit ? (
            full ? <p ref={fullRef} tabIndex={-1} className="text-sm text-foreground">{fill(w.full, { max: list.max })}</p> : (
              // Replié : on vient d'abord lire ses sources. La limite s'ouvre avec le champ de l'adresse, et avant lui.
              <Fold variant="row" title={w.addTitle} contentClassName="flex flex-col gap-3">
              <p id={limitId} className="flex items-start gap-2 text-sm font-medium text-foreground">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-ink-yellow" aria-hidden="true" />
                {w.limit}
              </p>
              <form noValidate onSubmit={(event) => void add(event)} className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <label htmlFor={urlId} className="text-sm font-medium text-foreground">{w.urlLabel}</label>
                  <Input ref={urlRef} id={urlId} type="url" inputMode="url" required maxLength={2048} value={url} placeholder={w.urlPlaceholder}
                    aria-invalid={problem !== null} aria-describedby={described}
                    onChange={(event) => { setUrl(event.target.value); setProblem(null); setInAscii(null) }} />
                  {/* Ce que l'adresse ouvre aux agents se lit à côté du champ, avant l'ajout, pas seulement sur la ligne ajoutée. */}
                  <p id={scopeId} className="text-xs text-muted-foreground">{w.scope}</p>
                  {problem !== null && (
                    <div ref={problemRef} id={problemId} role="alert" className="flex flex-col gap-0.5 text-xs">
                      <p className="font-medium text-ink-red">{problem}</p>
                      {inAscii !== null && (
                        <>
                          <p className="wrap-anywhere text-foreground">{fill(w.browserAddress, { address: inAscii })}</p>
                          <Button type="button" variant="outline" size="sm" className="mt-1 self-start" onClick={() => takeAscii(inAscii)}>
                            {w.useAddress}
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                  {lookalike && (
                    <p ref={lookalikeRef} id={lookalikeId} className="flex items-start gap-1.5 text-xs font-medium text-foreground">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-ink-yellow" aria-hidden="true" />
                      {w.lookalike}
                    </p>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={noteId} className="text-sm font-medium text-foreground">{w.noteLabel}</label>
                  <Input id={noteId} maxLength={300} value={note} placeholder={w.notePlaceholder} onChange={(event) => setNote(event.target.value)} />
                </div>
                <Button type="submit" size="sm" className="self-start" disabled={saving || !url.trim()}>
                  {saving ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
                  {w.add}
                </Button>
              </form>
              </Fold>
            )
          ) : (
            <p className="text-sm text-muted-foreground">{w.readOnly}</p>
          )}
        </>
      )}
    </section>
  )
}
