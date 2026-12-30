import { webParts } from "./approval-command"
import { linkable, NOTE_APART, type Block, type Line, type Section } from "./verification-words"

/**
 * La page de vérification exportée avec son dossier (R212 : « elle s'exporte avec le dossier ») : un fichier HTML seul,
 * qui se lit sans TaskForce ni réseau, avec les mêmes rubriques et les mêmes mots que l'écran, et le dossier lui-même à
 * l'intérieur, tel qu'exporté, pour qu'un vérificateur le relise. Le fichier ne porte aucun code (sa politique de sécurité
 * n'en admet pas, R159 P6) : il dit ce que la page a trouvé quand elle l'a exporté, par quelle instance et quand, et qu'il
 * ne prouve rien tant qu'on n'a pas vérifié le dossier qu'il porte. Un fichier qui se vérifierait lui-même ne prouverait
 * rien non plus : qui réécrit le dossier réécrit aussi le script et son empreinte.
 */

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c)
}

/** Le dossier dans un bloc de données : rien de ce qu'il porte ne peut fermer le bloc ni devenir du code. */
export function embedJson(json: string): string {
  return json.replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

/** Aucun code, aucune ressource : les styles du fichier seulement (R159 P6). */
export const CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'"

const STYLE = [
  "body{font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;color:#1a1a1a;background:#fff;max-width:46rem;margin:2rem auto;padding:0 1rem}",
  "h1{font-size:1.3rem;margin:0 0 .25rem}h2{display:inline;font-size:1rem;margin:0}",
  "details.section{margin:1.25rem 0 .5rem;border-top:1px solid #ddd;padding-top:.5rem}details.section>summary{cursor:pointer;font-weight:600}",
  "p,li,summary{margin:.2rem 0;overflow-wrap:anywhere}.muted{color:#555;font-size:.9em}.warn{color:#8a4b00}.ok{color:#14532d}",
  ".agent{border-left:3px solid #999;padding-left:.6rem}.agent h3{font-size:.95em;margin:.5rem 0 .2rem}code{font-size:.9em}",
  // La puce d'un caractère marqué, comme à l'écran : elle ne se coupe pas (R161 de #595, F2 et F5).
  ".mark{background:#fef3c7;color:#854d0e;padding:0 .15em;margin:0 1px;border-radius:2px;white-space:nowrap}",
  "pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f6f6f6;padding:.6rem;font-size:.85em;border:1px solid #e5e5e5}",
  "header p{color:#444}a{color:#0b57d0;overflow-wrap:anywhere}ul{padding-left:1.2rem}",
  ".alert{border-left:4px solid #b91c1c;background:#fef2f2;padding:.5rem .75rem;margin:.5rem 0}header .alert p{color:#7f1d1d}.says{font-weight:600}",
  // Un dépliant se lit replié à l'écran ; à l'impression, sa copie ouverte le remplace (R161 O3 du troisième tour de #552).
  ".print{display:none}@media print{.print{display:block}details.fold{display:none}}",
  // Ce que seul un lecteur d'écran lit : hors de la vue, jamais caché à l'accessibilité.
  ".sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}",
  "@media (prefers-color-scheme:dark){body{background:#141414;color:#eee}.mark{background:#422006;color:#fde68a}.muted{color:#aaa}.warn{color:#f0b35a}.ok{color:#86efac}pre{background:#1f1f1f;border-color:#333}details.section{border-color:#333}header p{color:#bbb}a{color:#8ab4f8}.alert{background:#2a0f0f;border-color:#ef4444}header .alert p{color:#fca5a5}}",
].join("")

/** L'en-tête du fichier : ce qui a été vérifié à l'export, par qui et quand, la phrase, et à qui la page s'adresse. */
export interface ExportHead {
  readonly title: string
  readonly assembled: string
  readonly verdict: readonly Line[]
  /**
   * Un dossier changé après coup : l'alerte, son titre et ses lignes, puis les mots qui précèdent ce que dit le dossier
   * changé (R161 N1, R159 V1 de #552). Nulle pour un dossier qui tient.
   */
  readonly alert?: { readonly title: string; readonly lines: readonly Line[]; readonly says: string } | null
  readonly proves: string
  readonly sentence: string
  readonly notes: readonly string[]
  /** La consigne de l'écran, mot pour mot, sauf la façon de sortir le dossier du fichier (R159 de #552, cinquième tour). */
  readonly howTo: readonly Line[]
}

/** Un texte lu, chaque caractère marqué par son code, comme à l'écran (R161 de #595, F2) ; le reste échappé. */
function markedHtml(text: string): string {
  return webParts(text).map((part) => (part.kind === "text" ? escapeHtml(part.text) : `<span class="mark">${part.code}</span>`)).join("")
}

function lineText(line: Line): string {
  const at = line.marked ? line.text.indexOf(line.marked) : -1
  if (line.marked && at >= 0) {
    return escapeHtml(line.text.slice(0, at)) + markedHtml(line.marked) + escapeHtml(line.text.slice(at + line.marked.length))
  }
  const text = escapeHtml(line.text)
  if (!line.link || !linkable(line.link)) return text
  const link = escapeHtml(line.link)
  return text.replace(link, () => `<a href="${link}">${link}</a>`)
}

function blocksHtml(blocks: readonly Block[]): string {
  const inline = (block: Block) => block.parts.map((part) => (part.code ? `<code>${escapeHtml(part.text)}</code>` : escapeHtml(part.text))).join("")
  const out: string[] = []
  let items: string[] = []
  const flush = () => {
    if (items.length > 0) out.push(`<ul>${items.join("")}</ul>`)
    items = []
  }
  for (const block of blocks) {
    if (block.kind === "item") {
      items.push(`<li>${inline(block)}</li>`)
      continue
    }
    flush()
    out.push(block.kind === "heading" ? `<h3>${inline(block)}</h3>` : `<p>${inline(block)}</p>`)
  }
  flush()
  return out.join("")
}

/**
 * Un dépliant : replié à l'écran, le détail à un clic comme dans l'app (R133) ; à l'impression, une copie ouverte, réservée à
 * `@media print`, pour que la copie qu'un auditeur classe garde tout (R161 N4 du second tour de #552). Ni script ni
 * attribut : la politique de sécurité du fichier ne change pas (R161 O3 du troisième tour, R159 P6).
 */
function folded(summary: string, content: string, printed: string): string {
  return `<details class="fold">${summary}${content}</details><div class="print">${printed}</div>`
}

function lineHtml(line: Line): string {
  // Un texte de l'agent seul sur sa ligne (un nom de fichier, une action refusée) : marqué comme le sien, isolé, les mots de
  // TaskForce après lui, à part.
  if (line.tone === "agent" && line.note) {
    // Un séparateur que seul un lecteur d'écran lit : les mots de l'agent et la note de TaskForce ne se lisent pas d'un trait.
    return `<p><span class="agent" data-agent="true"><bdi>${lineText(line)}</bdi></span><span class="sr">${escapeHtml(NOTE_APART)}</span> <span class="muted">${escapeHtml(line.note)}</span></p>`
  }
  const cls = line.tone === "agent" ? ` class="agent" data-agent="true"` : line.tone ? ` class="${line.tone}"` : ""
  // Un long texte du dossier (la description, le brief) se replie sous sa ligne.
  if (line.body) {
    const body = `<pre>${line.marked ? markedHtml(line.body) : escapeHtml(line.body)}</pre>`
    return folded(`<summary${cls}>${lineText(line)}</summary>`, body, `<p${cls}>${lineText(line)}</p>${body}`)
  }
  const parts = [`<p${cls}>${lineText(line)}</p>`]
  if (line.blocks) parts.push(`<div class="agent" data-agent="true">${blocksHtml(line.blocks)}</div>`)
  if (line.list) {
    parts.push(line.list.lines.slice(0, line.list.fold).map((l) => lineHtml(l)).join(""))
    const rest = line.list.lines.slice(line.list.fold).map((l) => lineHtml(l)).join("")
    // Le libellé de l'écran, qui ne compte que les fichiers listés (R161 N7 du second tour de #552) ; imprimée, la liste suit.
    if (rest) parts.push(folded(`<summary class="muted">${escapeHtml(line.list.show)}</summary>`, rest, rest))
  }
  return parts.join("")
}

/**
 * Le fichier HTML de la page, son dossier à l'intérieur ; sans lui (`null`) pour une chaîne d'avant la 1.18, qui nomme les
 * personnes par leur courriel : seul un responsable de l'espace l'exporte (R159, second tour, N4).
 */
export function verificationHtml(head: ExportHead, sections: readonly Section[], dossierJson: string | null): string {
  const body = sections.map((section) => [
    `<details class="section" id="${section.id}" open><summary><h2>${escapeHtml(section.title)}</h2></summary>`,
    // Pas les consignes de l'écran, qui parlent de son bouton : la page exportée a la sienne, à la fin (R161 N5, v-e).
    section.lines.filter((line) => !line.screenOnly).map((line) => lineHtml(line)).join("\n"),
    "</details>",
  ].join("\n")).join("\n")
  const verdict = head.verdict.map((line) => lineHtml(line)).join("")
  const notes = head.notes.map((note) => `<p>${escapeHtml(note)}</p>`).join("")
  const alert = !head.alert ? ""
    : `<div class="alert" role="alert"><p><strong>${escapeHtml(head.alert.title)}</strong></p>`
      + `${head.alert.lines.map((line) => `<p>${escapeHtml(line.text)}</p>`).join("")}</div>`
  const says = !head.alert ? "" : `<p class="says">${escapeHtml(head.alert.says)}</p>`
  return [
    "<!doctype html>",
    "<html lang=\"en\"><head><meta charset=\"utf-8\">",
    `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">`,
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
    `<title>${escapeHtml(head.title)}</title><style>${STYLE}</style></head><body>`,
    `<header><h1>${escapeHtml(head.title)}</h1><p class="muted">${escapeHtml(head.assembled)}</p>${alert}${verdict}`
      + `<p class="warn">${escapeHtml(head.proves)}</p>${says}<p>${escapeHtml(head.sentence)}</p>${notes}</header>`,
    "<main>",
    body,
    `<section id="verify">${head.howTo.map((line) => lineHtml(line)).join("")}</section>`,
    "</main>",
    ...(dossierJson === null ? [] : [`<script type="application/json" id="taskforce-evidence">${embedJson(dossierJson)}</script>`]),
    "</body></html>",
  ].join("\n")
}
