"use client"

import { Fragment, useState, type ReactNode } from "react"
import {
  Check, Copy, Info, Lightbulb, AlertTriangle, CheckCircle2, XCircle, AlertCircle, Quote,
} from "lucide-react"

import { UNSEEN_CHIP, webParts } from "@/lib/delivery/approval-command"
import { LINK } from "@/lib/utils/link"

/**
 * Rendu Markdown riche et SANS dépendance (pas de react-markdown/shiki/tiptap - réseau du poste).
 * Couvre : titres H1–H4, listes, gras/italique, ==surlignage==, code inline, **blocs de code**
 * (coloration légère + copier), liens, **images** ![](url), **[[wikilinks]]**, **#tags**, et
 * **callouts** façon Obsidian `> [!tip] Titre`. Réutilisé par le chat IA et les notes Brain OS.
 */

export interface MarkdownProps {
  content: string
  className?: string
  /** Titres à la taille du texte, pour un rendu dans une petite carte (un commentaire). */
  compact?: boolean
  /**
   * Le texte d'un agent, lu à côté d'une décision : rien de ce qu'il écrit ne prend l'allure de TaskForce. Ses titres sont du
   * texte courant en gras ; un lien montre son adresse entière, et c'est elle qui se clique ; un encadré se lit comme une
   * citation, une image comme un lien, une étiquette comme du texte.
   */
  quoted?: boolean
  onWikiLink?: (title: string) => void
  onTag?: (tag: string) => void
  /**
   * Rend les cases à cocher `- [ ]` / `- [x]` **interactives**. Reçoit l'index de la
   * tâche (ordre d'apparition dans le document, 0-based) et son nouvel état.
   * Utiliser {@link toggleTaskInMarkdown} pour reconstruire le markdown côté appelant.
   */
  onToggleTask?: (taskIndex: number, checked: boolean) => void
  /**
   * Rend le texte courant (hors code et liens) : la conversation y fait des liens de ce qu'il nomme, une issue ou un
   * projet, qui ouvrent leur volet (R120). Sans elle, le texte reste tel quel.
   */
  renderText?: (text: string, key: string) => ReactNode
}

// Détection d'un item de checklist markdown : `- [ ] …`, `* [x] …`, `+ [X] …`.
const TASK_RE = /^(\s*[-*+]\s+)\[([ xX])\]\s+(.*)$/

/**
 * Bascule la Nième case à cocher (0-based, ordre du document) d'une chaîne markdown,
 * en ignorant les blocs de code délimités par ```. Renvoie le markdown mis à jour.
 * Miroir exact de l'ordre de comptage du parseur → l'index reste cohérent avec le rendu.
 */
export function toggleTaskInMarkdown(md: string, taskIndex: number): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n")
  let counter = 0
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    if (/^```/.test(lines[i].trim())) { inFence = !inFence; continue }
    if (inFence) continue
    const m = TASK_RE.exec(lines[i])
    if (!m) continue
    if (counter === taskIndex) {
      const checked = m[2] !== " "
      lines[i] = `${m[1]}[${checked ? " " : "x"}] ${m[3]}`
      break
    }
    counter++
  }
  return lines.join("\n")
}

// code | image | [[wiki]] | ==hl== | **b** | *i* | _i_ | [txt](url) | #tag
const INLINE_RE =
  /(`[^`]+`)|(!\[[^\]]*\]\([^)]+\))|(\[\[[^\]]+\]\])|(==[^=]+==)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(_[^_\n]+_)|(\[[^\]]+\]\([^)]+\))|(#[\p{L}_][\p{L}0-9_/-]{0,39})/gu

// Neutralise les schémas d'URL dangereux (`javascript:`, `data:text/html`, `vbscript:`…) dans
// le contenu écrit par l'utilisateur (notes Brain, messages du chat). React n'échappe PAS un
// `href="javascript:…"` → sans ce filtre, un lien markdown malveillant exécuterait du JS au clic.
function safeLinkUrl(url: string): string | null {
  const u = url.trim()
  if (/^(https?:|mailto:|tel:)/i.test(u)) return u   // schémas explicites autorisés
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return null    // tout autre schéma explicite → rejeté
  return u                                            // relatif, ancre (#…), //host : sûr
}
function safeImageUrl(url: string): string | null {
  const u = url.trim()
  if (/^https?:/i.test(u)) return u
  if (/^data:image\//i.test(u)) return u             // data: uniquement pour les images
  if (/^blob:/i.test(u)) return u
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return null    // tout autre schéma → rejeté
  return u                                            // relatif : sûr
}

/** Un lien dans le texte d'un agent : ce qu'il en dit, puis l'adresse entière, ses caractères invisibles et ses sosies marqués. */
function QuotedLink({ label, href }: Readonly<{ label: string; href: string }>) {
  return (
    <>
      {label && label !== href && `${label} `}
      <a href={href} target="_blank" rel="noopener noreferrer"
        className="wrap-anywhere font-mono text-[0.9em] text-foreground underline decoration-dotted underline-offset-4 hover:decoration-solid">
        {webParts(href).map((part) => part.kind === "text"
          ? <Fragment key={part.at}>{part.text}</Fragment>
          : <span key={part.at} className={UNSEEN_CHIP}>{part.code}</span>)}
      </a>
    </>
  )
}

function renderInline(text: string, keyPrefix: string, opts: MarkdownProps): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  const plain = (s: string, k: string): ReactNode => (opts.renderText ? opts.renderText(s, k) : s)
  INLINE_RE.lastIndex = 0
  while ((m = INLINE_RE.exec(text)) !== null) {
    if (m.index > last) out.push(plain(text.slice(last, m.index), `${keyPrefix}-t${i}`))
    const token = m[0]
    const key = `${keyPrefix}-${i++}`
    if (token.startsWith("`")) {
      out.push(<code key={key} className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]">{token.slice(1, -1)}</code>)
    } else if (token.startsWith("![")) {
      const mm = /!\[([^\]]*)\]\(([^)]+)\)/.exec(token)
      const src = mm ? safeImageUrl(mm[2]) : null
      const address = mm && opts.quoted ? safeLinkUrl(mm[2]) : null
      if (mm && opts.quoted) out.push(address ? <QuotedLink key={key} label={mm[1]} href={address} /> : mm[1])
      else out.push(mm && src
        // eslint-disable-next-line @next/next/no-img-element
        ? <img key={key} src={src} alt={mm[1]} className="my-2 max-h-96 rounded-lg border object-contain" />
        : (mm ? mm[1] : token))
    } else if (token.startsWith("[[")) {
      const title = token.slice(2, -2).trim()
      out.push(
        // Sans geste à faire, le lien ne se présente pas comme cliquable.
        opts.onWikiLink ? (
          <button key={key} type="button" onClick={() => opts.onWikiLink!(title)}
            className="rounded-sm px-0.5 text-foreground underline decoration-dotted underline-offset-4 hover:bg-soft">
            {title}
          </button>
        ) : <span key={key} className="font-medium text-foreground">{title}</span>,
      )
    } else if (token.startsWith("==")) {
      out.push(<mark key={key} className="rounded-sm bg-shape-yellow/30 px-0.5">{token.slice(2, -2)}</mark>)
    } else if (token.startsWith("**")) {
      out.push(<strong key={key}>{plain(token.slice(2, -2), `${key}-b`)}</strong>)
    } else if (token.startsWith("*") || token.startsWith("_")) {
      out.push(<em key={key}>{token.slice(1, -1)}</em>)
    } else if (token.startsWith("#")) {
      const tag = token.slice(1)
      out.push(
        opts.quoted ? token : opts.onTag ? (
          <button key={key} type="button" onClick={() => opts.onTag!(tag)}
            className="inline-flex items-center rounded-full bg-soft px-2 text-xs font-medium text-foreground hover:bg-soft-hover">
            #{tag}
          </button>
        ) : <span key={key} className="inline-flex items-center rounded-full bg-soft px-2 text-xs font-medium text-foreground">#{tag}</span>,
      )
    } else {
      const mm = /\[([^\]]+)\]\(([^)]+)\)/.exec(token)
      const href = mm ? safeLinkUrl(mm[2]) : null
      out.push(mm && href && opts.quoted ? <QuotedLink key={key} label={mm[1]} href={href} /> : mm && href
        ? <a key={key} href={href} target="_blank" rel="noopener noreferrer"
             className={LINK}>{mm[1]}</a>
        : (mm ? mm[1] : token))
    }
    last = m.index + token.length
  }
  if (last < text.length) out.push(plain(text.slice(last), `${keyPrefix}-t${i}`))
  return out
}

// ─── Callouts (façon Obsidian) ────────────────────────────────────────────────

const CALLOUTS: Record<string, { icon: typeof Info; cls: string; accent: string; label: string }> = {
  note:    { icon: Info, cls: "border-transparent bg-tint-blue", accent: "text-ink-blue", label: "Note" },
  info:    { icon: Info, cls: "border-transparent bg-tint-blue", accent: "text-ink-blue", label: "Info" },
  tip:     { icon: Lightbulb, cls: "border-shape-green/30 bg-shape-green/5", accent: "text-ink-green", label: "Tip" },
  success: { icon: CheckCircle2, cls: "border-shape-green/30 bg-shape-green/5", accent: "text-ink-green", label: "Success" },
  warning: { icon: AlertTriangle, cls: "border-shape-yellow/30 bg-shape-yellow/5", accent: "text-ink-yellow", label: "Warning" },
  danger:  { icon: XCircle, cls: "border-destructive/30 bg-destructive/5", accent: "text-destructive", label: "Danger" },
  error:   { icon: XCircle, cls: "border-destructive/30 bg-destructive/5", accent: "text-destructive", label: "Error" },
  question:{ icon: AlertCircle, cls: "border-shape-pink/30 bg-shape-pink/5", accent: "text-ink-pink", label: "Question" },
}

// ─── Coloration légère et générique ───────────────────────────────────────────

const KEYWORDS = new Set([
  "const","let","var","function","return","if","else","for","while","class","extends","import","export",
  "from","default","new","await","async","public","private","protected","static","void","int","boolean",
  "String","interface","type","enum","def","self","None","True","False","null","true","false","select",
  "where","join","insert","update","delete","and","or","not","package","try","catch","finally","throw","throws",
])
const TOKEN_RE = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\/\/[^\n]*|#[^\n]*)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)/g

function highlightCode(code: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0, i = 0
  let m: RegExpExecArray | null
  TOKEN_RE.lastIndex = 0
  while ((m = TOKEN_RE.exec(code)) !== null) {
    if (m.index > last) out.push(code.slice(last, m.index))
    const key = `t${i++}`
    if (m[1]) out.push(<span key={key} className="text-ink-green">{m[1]}</span>)
    else if (m[2]) out.push(<span key={key} className="text-muted-foreground italic">{m[2]}</span>)
    else if (m[3]) out.push(<span key={key} className="text-ink-yellow">{m[3]}</span>)
    else if (m[4]) out.push(KEYWORDS.has(m[4]) ? <span key={key} className="font-medium text-ink-pink">{m[4]}</span> : m[4])
    last = m.index + m[0].length
  }
  if (last < code.length) out.push(code.slice(last))
  return out
}

function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })
  return (
    <div className="group relative my-2 overflow-hidden rounded-md bg-block-soft">
      <div className="flex items-center justify-between px-3 pt-1.5">
        <span className="text-xs font-medium text-muted-foreground">{lang || "code"}</span>
        <button type="button" onClick={copy} className="text-muted-foreground hover:text-foreground" aria-label="Copy">
          {copied ? <Check className="size-3.5 text-ink-green" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2 text-sm leading-relaxed"><code className="font-mono">{highlightCode(code)}</code></pre>
    </div>
  )
}

// ─── Parsing en blocs ─────────────────────────────────────────────────────────

type TaskItem = { checked: boolean; text: string; index: number }

type Block =
  | { type: "code"; lang?: string; code: string }
  | { type: "callout"; kind: string; title: string; lines: string[] }
  | { type: "quote"; lines: string[] }
  | { type: "h"; level: number; text: string }
  | { type: "tasks"; items: TaskItem[] }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "p"; lines: string[] }

function parseBlocks(content: string): Block[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n")
  const blocks: Block[] = []
  let para: string[] = []
  let taskCounter = 0 // index global des cases à cocher (ordre du document)
  const flushPara = () => { if (para.length) { blocks.push({ type: "p", lines: para }); para = [] } }

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx]
    const fence = /^```(\w*)\s*$/.exec(raw.trim())
    if (fence) {
      flushPara()
      const lang = fence[1] || undefined
      const code: string[] = []
      idx++
      while (idx < lines.length && !/^```\s*$/.test(lines[idx].trim())) { code.push(lines[idx]); idx++ }
      blocks.push({ type: "code", lang, code: code.join("\n") })
      continue
    }
    // Citations / callouts : lignes consécutives commençant par >
    if (/^>\s?/.test(raw)) {
      flushPara()
      const quoted: string[] = []
      while (idx < lines.length && /^>\s?/.test(lines[idx])) { quoted.push(lines[idx].replace(/^>\s?/, "")); idx++ }
      idx--
      const head = /^\[!(\w+)\]\s*(.*)$/.exec(quoted[0] ?? "")
      if (head) {
        blocks.push({ type: "callout", kind: head[1].toLowerCase(), title: head[2].trim(), lines: quoted.slice(1) })
      } else {
        blocks.push({ type: "quote", lines: quoted })
      }
      continue
    }
    const line = raw.trimEnd()
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    const task = TASK_RE.exec(line)
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (heading) { flushPara(); blocks.push({ type: "h", level: heading[1].length, text: heading[2] }) }
    else if (task) {
      flushPara()
      const item: TaskItem = { checked: task[2] !== " ", text: task[3], index: taskCounter++ }
      const prev = blocks[blocks.length - 1]
      if (prev && prev.type === "tasks") prev.items.push(item); else blocks.push({ type: "tasks", items: [item] })
    }
    else if (bullet) {
      flushPara()
      const prev = blocks[blocks.length - 1]
      if (prev && prev.type === "ul") prev.items.push(bullet[1]); else blocks.push({ type: "ul", items: [bullet[1]] })
    } else if (ordered) {
      flushPara()
      const prev = blocks[blocks.length - 1]
      if (prev && prev.type === "ol") prev.items.push(ordered[1]); else blocks.push({ type: "ol", items: [ordered[1]] })
    } else if (line.trim() === "") { flushPara() }
    else para.push(line)
  }
  flushPara()
  return blocks
}

const H_CLS = ["text-xl font-bold", "text-lg font-semibold", "text-base font-semibold", "text-sm font-semibold"]
const H_CLS_COMPACT = ["font-semibold text-foreground", "font-semibold text-foreground", "font-medium text-foreground", "font-medium text-foreground"]

export function Markdown(props: MarkdownProps) {
  const { content, className } = props
  const headings = props.compact ? H_CLS_COMPACT : H_CLS
  const blocks = parseBlocks(content)
  const inl = (s: string, k: string) => renderInline(s, k, props)
  return (
    // `data-markdown` : le texte rédigé, que la conversation de Cortex agrandit pour sa dernière réponse (globals.css).
    <div data-markdown="" className={className ?? "space-y-2 text-sm leading-relaxed"}>
      {blocks.map((b, i) => {
        if (b.type === "code") return <CodeBlock key={i} code={b.code} lang={b.lang} />
        if (b.type === "callout" && !props.quoted) {
          const c = CALLOUTS[b.kind] ?? CALLOUTS.note
          const Icon = c.icon
          return (
            <div key={i} className={`my-2 rounded-lg border-l-2 px-3 py-2 ${c.cls}`}>
              <div className={`mb-1 flex items-center gap-1.5 text-xs font-semibold ${c.accent}`}>
                <Icon className="size-3.5" /> {b.title || c.label}
              </div>
              <div className="space-y-1 text-foreground">
                {b.lines.map((ln, j) => <p key={j}>{inl(ln, `c${i}-${j}`)}</p>)}
              </div>
            </div>
          )
        }
        if (b.type === "quote" || b.type === "callout") {
          return (
            <blockquote key={i} className="my-2 flex gap-2 border-l-2 border-border pl-3 text-muted-foreground">
              <Quote className="mt-0.5 size-3.5 shrink-0 opacity-50" />
              <div className="space-y-1">
                {b.type === "callout" && <p><strong>{b.title || (CALLOUTS[b.kind] ?? CALLOUTS.note).label}</strong></p>}
                {b.lines.map((ln, j) => <p key={j}>{inl(ln, `q${i}-${j}`)}</p>)}
              </div>
            </blockquote>
          )
        }
        if (b.type === "h" && props.quoted) return <p key={i}><strong>{inl(b.text, `h${i}`)}</strong></p>
        if (b.type === "h") return <p key={i} className={headings[Math.min(b.level, 4) - 1]}>{inl(b.text, `h${i}`)}</p>
        if (b.type === "tasks") {
          const boxCls = (checked: boolean) =>
            `mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${checked ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"}`
          return (
            <ul key={i} className="space-y-1">
              {b.items.map((it) => (
                <li key={it.index} className="flex items-start gap-2">
                  {props.onToggleTask ? (
                    <button
                      type="button"
                      onClick={() => props.onToggleTask!(it.index, !it.checked)}
                      aria-label={it.checked ? "Uncheck" : "Check"}
                      className={`${boxCls(it.checked)} cursor-pointer hover:brightness-110`}
                    >
                      {it.checked && <Check className="size-3" />}
                    </button>
                  ) : (
                    <span className={boxCls(it.checked)}>{it.checked && <Check className="size-3" />}</span>
                  )}
                  <span className={it.checked ? "text-muted-foreground line-through" : ""}>{inl(it.text, `tk${i}-${it.index}`)}</span>
                </li>
              ))}
            </ul>
          )
        }
        if (b.type === "ul") return <ul key={i} className="list-disc space-y-0.5 pl-5">{b.items.map((it, j) => <li key={j}>{inl(it, `ul${i}-${j}`)}</li>)}</ul>
        if (b.type === "ol") return <ol key={i} className="list-decimal space-y-0.5 pl-5">{b.items.map((it, j) => <li key={j}>{inl(it, `ol${i}-${j}`)}</li>)}</ol>
        return (
          <p key={i}>
            {b.lines.map((ln, j) => (
              <Fragment key={j}>{inl(ln, `p${i}-${j}`)}{j < b.lines.length - 1 && <br />}</Fragment>
            ))}
          </p>
        )
      })}
    </div>
  )
}
