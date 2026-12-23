"use client"

import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { AlertTriangle, Loader2, Plus, X } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { coversBelow } from "@/lib/evidence/verifier/sources"
import { dayOf, fill, type RulesTexts } from "@/lib/rules/rule-words"
import { useSourcesStore } from "@/lib/store/sources-store"

/** Où va le focus quand un ajout ou un retrait finit : le champ de l'adresse, la croix d'une source, ou la ligne du compte. */
type FocusTarget = { to: "address" } | { to: "remove"; id: number } | { to: "count" }

/**
 * Les sources de l'espace (ADR-032), dans l'écran des règles et des sources : les adresses du web que les agents lisent sans
 * demander. Chacune se montre en texte, jamais en lien, telle que le serveur la garde ; ce qu'elle couvre, jugé par le code
 * du vérificateur, le même que celui du runner (R159 de #570, M1) ; qui l'a donnée et quand. Un propriétaire ou un
 * administrateur en ajoute et en retire ; tout membre les lit. La limite se dit avant le champ de l'adresse, qu'elle décrit :
 * un site qui montre ce qu'il reçoit en ferait une sortie (R161 de #570, M1).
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
  const problemId = useId()
  const [problem, setProblem] = useState<string | null>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const countRef = useRef<HTMLParagraphElement>(null)
  const crosses = useRef(new Map<number, HTMLButtonElement>())
  const [focusTo, setFocusTo] = useState<FocusTarget | null>(null)
  const focused = useRef<FocusTarget | null>(null)

  useEffect(() => {
    if (slug) void fetchSources(slug)
  }, [slug, fetchSources])

  // Au clavier, le focus va où il sert une fois l'enregistrement fini : les boutons sont désactivés pendant, et un retrait
  // fait disparaître sa croix. Sans cela, il tombait sur le conteneur du dialogue (R161 de #570, F2). L'ajout qui remplit la
  // liste ôte le formulaire : le focus va alors au compte.
  useEffect(() => {
    if (focusTo === null || saving || focused.current === focusTo) return
    focused.current = focusTo
    const cross = focusTo.to === "remove" ? crosses.current.get(focusTo.id) : undefined
    const target = (focusTo.to === "address" ? urlRef.current : cross) ?? countRef.current
    target?.focus()
  }, [focusTo, saving, list])

  async function add(event: FormEvent) {
    event.preventDefault()
    if (!url.trim()) return
    // Sans son schéma, le navigateur ne disait que « Please enter a URL. » : TaskForce dit ce qui manque, avant tout envoi
    // (R161 de #570, F3).
    if (!/^https?:\/\//i.test(url.trim())) {
      setProblem(w.noScheme)
      setFocusTo({ to: "address" })
      return
    }
    if (await addSource(slug, url.trim(), note.trim() || null)) {
      setUrl("")
      setNote("")
      toast.success(w.added)
    } else {
      toast.error(useSourcesStore.getState().error ?? w.failed)
    }
    setFocusTo({ to: "address" })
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

  return (
    <section aria-labelledby="rules-sources" className="flex flex-col gap-1.5">
      <h4 id="rules-sources" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{w.title}</h4>
      <p className="text-xs text-muted-foreground">{w.intro}</p>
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
              {list.sources.map((source) => (
                <li key={source.id} className="flex items-start justify-between gap-3 py-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="break-all font-mono text-[13px] text-foreground">{source.url}</span>
                    <span className="text-xs text-muted-foreground">{coversBelow(source.url) ? w.coversUnder : w.coversPage}</span>
                    {source.note && <span className="text-sm text-foreground">{source.note}</span>}
                    <span className="text-xs text-muted-foreground">
                      {source.addedBy ? fill(w.addedBy, { who: source.addedBy, date: dayOf(source.addedAt) }) : fill(w.addedOn, { date: dayOf(source.addedAt) })}
                    </span>
                  </div>
                  {list.canEdit && (
                    <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" disabled={saving}
                      ref={(cross) => { if (cross) crosses.current.set(source.id, cross); else crosses.current.delete(source.id) }}
                      title={fill(w.remove, { url: source.url })} aria-label={fill(w.remove, { url: source.url })}
                      onClick={() => void remove(source.id)}>
                      <X className="size-4" aria-hidden="true" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p ref={countRef} tabIndex={-1} className="text-xs text-muted-foreground">{fill(w.count, { count: list.sources.length, max: list.max })}</p>
          <p id={limitId} className="flex items-start gap-1.5 text-xs font-medium text-foreground">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-ink-yellow" aria-hidden="true" />
            {w.limit}
          </p>
          {list.canEdit ? (
            full ? <p className="text-xs text-muted-foreground">{fill(w.full, { max: list.max })}</p> : (
              <form noValidate onSubmit={(event) => void add(event)} className="flex flex-col gap-2 pt-1">
                <div className="flex flex-col gap-1">
                  <label htmlFor={urlId} className="text-xs font-medium text-foreground">{w.urlLabel}</label>
                  <Input ref={urlRef} id={urlId} type="url" inputMode="url" required maxLength={2048} value={url} placeholder={w.urlPlaceholder}
                    aria-invalid={problem !== null} aria-describedby={problem === null ? limitId : `${problemId} ${limitId}`}
                    onChange={(event) => { setUrl(event.target.value); setProblem(null) }} />
                  {problem !== null && <p id={problemId} role="alert" className="text-xs font-medium text-ink-red">{problem}</p>}
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={noteId} className="text-xs font-medium text-foreground">{w.noteLabel}</label>
                  <Input id={noteId} maxLength={300} value={note} placeholder={w.notePlaceholder} onChange={(event) => setNote(event.target.value)} />
                </div>
                <Button type="submit" size="sm" className="self-start" disabled={saving || !url.trim()}>
                  {saving ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
                  {w.add}
                </Button>
              </form>
            )
          ) : (
            <p className="text-xs text-muted-foreground">{w.readOnly}</p>
          )}
          <p className="text-xs text-muted-foreground">{w.inTask}</p>
        </>
      )}
    </section>
  )
}
