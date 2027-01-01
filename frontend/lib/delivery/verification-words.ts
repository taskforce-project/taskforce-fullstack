import type { CONSTANTS_EN } from "@/lib/constants_en"
import { namedPlainly, webCodes } from "@/lib/delivery/approval-command"
import { fillText } from "@/lib/delivery/result-card"
import {
  CHANGES_UNREAD, MAX_FACT, TEST_SETTING, witnessCause as causeOf, type DossierCheck, type HeadAt, type OutsideText,
} from "@/lib/evidence/verifier/dossier"
import type { TreeCheck, TreeFault } from "@/lib/evidence/verifier/tree"
import { parseServerDate } from "@/lib/utils/server-date"
import { asciiHostOf } from "@/lib/utils/site-name"

import {
  EMAIL, PROJECT_TESTS, TASKFORCE_TOOLS, TOO_LONG_TO_SHOW, type DossierText, type NotChecked, type PageClass, type PageDecision, type PageFileRead, type PageRead, type PageRefusal,
  type PageRule, type PageRuleUse, type VerificationPage, type Who,
} from "./verification"

/** Ce qu'une demande d'accord montre de l'action, en caractères (`MAX_APPROVAL_TEXT` du runner, `RunnerApprovalRequest.summary`). */
const SHOWN_WHOLE = 4000

/**
 * Les mots de la page de vérification (R212), tirés de son modèle ({@link VerificationPage}) : d'abord ce que la page a
 * vérifié, où et quand, puis une phrase (qui a demandé quoi, ce qui a changé, ce qui a été vérifié, qui a tranché), puis
 * les rubriques, chacune une suite de lignes dont la première dit l'essentiel et les autres le détail (R133). L'écran et
 * la page exportée les montrent tels quels. Aucun mot n'est de l'agent, sauf son résumé, marqué `agent` ; ses autres mots
 * (des noms de fichiers, une commande, une erreur) sont cités entre guillemets, et dits comme les siens.
 */
type Texts = typeof CONSTANTS_EN.verification

export type SectionId = "request" | "read" | "changed" | "classification" | "checks" | "notChecked" | "decisions" | "model" | "record"

/** Un morceau d'une ligne du résumé de l'agent : du texte, ou du code cité. */
export interface Part {
  readonly code: boolean
  readonly text: string
}

/** Un bloc du résumé de l'agent : un titre, un paragraphe, un point d'une liste. Jamais un lien ni une image. */
export interface Block {
  readonly kind: "heading" | "paragraph" | "item"
  readonly parts: readonly Part[]
}

export interface Line {
  readonly text: string
  /** `agent` : les mots de l'agent ; `warn` : ce que le dossier ne prouve pas ; `ok` : ce que la page a vérifié ; `muted` : un détail. */
  readonly tone?: "agent" | "warn" | "muted" | "ok"
  /** Un long texte du dossier, montré à part : la description, le brief. */
  readonly body?: string
  /** Ce qui déplie ce long texte, qui le nomme : « Show the description », « Show the brief » (R161 N9 du second tour de #552). */
  readonly bodyLabel?: string
  /** Le résumé de l'agent, en blocs simples, sans lien ni image (R161 M2). */
  readonly blocks?: readonly Block[]
  /** Une adresse que la ligne nomme : un lien seulement vers GitHub (R159 P7). */
  readonly link?: string
  /**
   * L'adresse ou la requête d'une lecture du web que la ligne nomme, et son long texte : chaque caractère qui ne se voit pas,
   * ou passe pour une lettre latine, s'y montre par son code, comme sur la carte d'une demande et dans la liste des sources.
   * Un sosie d'un site ne s'y lit plus pour lui (R161 de #595, F2).
   */
  readonly marked?: string
  /**
   * Les mots de TaskForce sur un texte de l'agent montré seul (un nom de fichier, une action refusée) : après lui, à part,
   * jamais mêlés à ses caractères.
   */
  readonly note?: string
  /**
   * Une longue liste (les fichiers), repliée au-delà de `fold` lignes (R161 M1), et le bouton qui la déplie (`show`), qui
   * compte les seules lignes de la liste (R161 N7 du second tour de #552), puis la replie (`hide`, « Hide the files » sinon).
   */
  readonly list?: { readonly lines: readonly Line[]; readonly fold: number; readonly show: string; readonly hide?: string }
  /**
   * Le dossier a changé après coup : la chaîne casse, l'en-tête, le sceau ou le témoin ne tiennent pas. Ces lignes du verdict
   * vont dans une alerte à part, distincte des réserves que porte tout dossier sain (R161 N1, R159 V1 de #552).
   */
  readonly alert?: boolean
  /**
   * Une alerte qui dit seulement qu'une règle n'a pas été suivie (une action sans la marque qu'elle devait porter, une pull
   * request ouverte hors de son accord) : le dossier peut être entier, et l'alerte ne dit pas qu'il a changé (m9 de #614).
   */
  readonly rule?: boolean
  /** Une alerte qui dit seulement que l'arbre du travail se contredit : personne n'est accusé d'avoir changé le dossier. */
  readonly tree?: boolean
  /** Une consigne qui ne vaut qu'à l'écran (le bouton de téléchargement) : la page exportée a la sienne (R161 N5, v-e). */
  readonly screenOnly?: boolean
}

export interface Section {
  readonly id: SectionId
  readonly title: string
  /** La première ligne dit l'essentiel ; les suivantes, le détail, se déplient. */
  readonly lines: readonly Line[]
}

/** Ce que la page sait de là où elle s'affiche : la mission de l'adresse, et l'app de bureau. */
export interface WordsContext {
  readonly runId: number
  readonly desktop: boolean
}

/**
 * La clé du sceau face à celle que le dossier dit que le commentaire de la pull request nomme (R159 de #552, troisième tour,
 * X1). La liste des clés d'une instance vient de sa base ; seul le commentaire, daté par GitHub, ancre une clé, et la page
 * ne le lit pas : la clé qu'elle compare est celle de la note du témoin, dans le dossier, que seul le sceau couvre. Elle ne
 * dit donc jamais que les clés s'accordent comme une garantie : elle dit ce que dit le dossier, et demande d'ouvrir le
 * commentaire (quatrième tour, Y1). `agree` : un témoin tient et sa note nomme la clé du sceau ; `differ` : elle en nomme
 * une autre ; `none` : aucun sceau ne tient, ou aucun témoin qui tient ne nomme de clé.
 */
export type KeyAnchor =
  | { readonly kind: "agree"; readonly key: string }
  | { readonly kind: "differ"; readonly seal: string; readonly comment: string; readonly seq: number | null }
  | { readonly kind: "none" }

export function keyAnchor(details: DossierCheck | null | undefined): KeyAnchor {
  const seal = details?.seal
  if (!seal || (seal.state !== "trusted" && seal.state !== "self") || !seal.keyId) return { kind: "none" }
  // Sous l'alerte d'une note de trop (c-a), aucune note ne dit la clé du commentaire : ni accord, ni autre clé (R159 de #552,
  // relecture du septième tour, remarque).
  if (details.witnessOrder !== null) return { kind: "none" }
  const witness = [...(details?.witnesses ?? [])].reverse().find((w) => w.written && w.holds && w.key)
  if (!witness?.key) return { kind: "none" }
  // Ce qui vient après la plus petite tête que nomment les notes du témoin : le commentaire peut montrer celle-là (relecture du
  // neuvième tour, C).
  const heads = details.witnesses.flatMap((w) => (w.at !== null ? [w.at] : []))
  return witness.key === seal.keyId ? { kind: "agree", key: witness.key }
    : { kind: "differ", seal: seal.keyId, comment: witness.key, seq: heads.length > 0 ? Math.min(...heads) : witness.at }
}

/**
 * La consigne de vérification, une seule, à l'écran comme dans la page exportée (R159 de #552, cinquième tour). Le seul chemin
 * vers l'ancre est la pull request que nomme la fin de la mission sous la tête du témoin, et le lecteur confirme que c'est
 * celle qu'il connaît : qui réécrirait aussi la tête changerait cette pull request. Le commentaire de TaskForce doit y montrer
 * l'empreinte que la chaîne donne à l'événement que le témoin ancre ; sa clé, seule la note du témoin la dit, après la tête :
 * ce que dit le dossier. `--key` n'est jamais prérempli : ni la clé du dossier, ni celle de la base, que qui les réécrit
 * réécrit aussi (X1, Y1, Y2), et rien sous une alerte. Sans pull request, rien hors de cette TaskForce n'ancre le dossier : la
 * rubrique le dit, et la consigne ne demande que la clé que l'exploitant publie, s'il le peut. `where` : l'écran, dont le
 * bouton télécharge le dossier, ou la page exportée, qui le porte (R161 N5, v-e).
 */
function verifySteps(page: VerificationPage, t: Texts, context: WordsContext, where: "screen" | "export"): Line[] {
  const rec = t.record
  const id = page.mission.id ?? context.runId
  const run = (key: string): Line => ({ text: fillText(where === "screen" ? rec.verifyRun : t.export.verifyRun, { id, key }) })
  const intro: Line = { text: rec.verifyIntro }
  const openSsl: Line = { text: rec.verifyOpenSsl, tone: "muted" }
  const details = page.check?.details
  if (!details || alertLines(verdictLines(page, t, context)).length > 0) return [intro, run(""), openSsl]
  const seal = details.seal
  const sealHolds = (seal.state === "trusted" || seal.state === "self") && seal.seq !== null
  // La clé que l'exploitant publie hors de cette app, s'il le peut : jamais celle d'un sceau que seul le fichier porte (X1), ni
  // dans l'app de bureau, où la clé est sur le poste de l'agent (R161 M6).
  const published = seal.state === "trusted" && seal.kept !== false && !context.desktop && seal.keyId !== null
  const withoutKey = (key: boolean): Line[] => (key || !sealHolds ? [] : [{ text: rec.verifyNoKeyMeans, tone: "muted" }])
  const pr = page.record.anchor
  if (!pr) return [intro, run(published ? rec.verifyKeyPublished : ""), ...withoutKey(published), openSsl]
  const open: Line = { text: fillText(rec.verifyOpen, { pr }), link: pr }
  // Ce que la preuve vaut, après la consigne : qui tient la connexion GitHub de l'espace peut poster sous ce compte (R159 de
  // #552, relecture du sixième tour, A1 ; une limite connue).
  const holdsAgainst: Line = { text: rec.verifyHolds }
  const w = page.record.witness
  // Le commentaire de TaskForce se reconnaît à ce que seul GitHub montre, et que le dossier ne peut pas dire : son auteur, le
  // compte GitHub que l'équipe a connecté (celui du jeton de l'espace), et l'absence de la marque « edited ». Une pull request
  // peut en porter plusieurs (une reprise y pousse, chaque dossier écrit le sien) : le lecteur cherche, parmi ceux de ce
  // compte, celui qui montre cette empreinte ; jamais « le premier » (A1).
  // Le commentaire montre l'une des têtes que nomment les notes du témoin, reprises comprises : la ligne 2 les donne toutes, et
  // la ligne 4 en tient compte ; avec une seule, les mots ne changent pas (R159 de #552, relecture du neuvième tour, C).
  const expected = page.record.expected
  const heads = expected.length > 0 ? headsText(expected, t) : "?"
  if (w?.written && w.holds === true && w.linkOk) {
    const many = expected.length > 1
    if (w.key) {
      return [intro, open, { text: fillText(rec.verifyFind, { heads, key: w.key }) }, run(rec.verifyKeyComment),
        { text: many ? rec.verifyChangedHeads : rec.verifyChanged }, openSsl, holdsAgainst]
    }
    // Une note sans clé ne fait pas oublier la clé que montre le commentaire : la ligne 2 en demande une, et la commande la
    // prend (R159 de #552, relecture du sixième tour, B2). Seuls des dossiers de `dev`, écrits du 22 au 24/11/2026, entre le
    // témoin et sa clé, portent une telle note ; si leur commentaire ne montre pas de clé, c'est celle que l'exploitant publie.
    return [intro, open, { text: fillText(rec.verifyFindDigest, { heads }) }, run(rec.verifyKeyComment),
      { text: many ? rec.verifyChangedHeadsDigest : rec.verifyChangedDigest }, openSsl, holdsAgainst]
  }
  // Pendant les sept jours où TaskForce reprend un témoin que GitHub a empêché, le commentaire peut encore venir : s'il est là,
  // avec les critères de la ligne 2, il doit montrer l'empreinte d'un événement que nomme une note de reprise (elle porte sa
  // tête), et la commande prend la clé qu'il montre (R159 de #552, relecture du sixième tour, B1).
  const yet = w?.retrying === true && !retryPast(page)
  if (yet && w?.chainRoot) {
    return [intro, open, { text: fillText(rec.verifyLookYet, { heads }) }, run(rec.verifyKeyComment),
      { text: expected.length > 1 ? rec.verifyYetChangedHeads : rec.verifyYetChanged }, openSsl, holdsAgainst]
  }
  // Aucun témoin écrit, hors de la fenêtre d'une reprise : le dossier ne nomme aucun commentaire, et rien dans la pull request
  // ne l'ancre ({@link unanchored}). Ni ligne 4, ni ce que vaut le contrôle : il n'y en a pas ; la commande vérifie le sceau,
  // avec la clé que l'exploitant publie (R159 de #552, relecture du dixième tour). Une reprise sans tête lève l'alerte
  // (B1-bis) : jamais ici.
  return [intro, open, { text: rec.verifyNoComment }, run(published ? rec.verifyKeyPublished : ""), ...withoutKey(published), openSsl]
}

/**
 * Passé le septième jour sans note d'abandon (un serveur arrêté entre-temps), une reprise se dit au passé : le dossier n'en dit
 * pas plus (R159 de #552, troisième tour, remarque). « Maintenant », c'est quand la page a vérifié.
 */
function retryPast(page: VerificationPage): boolean {
  const until = page.record.witness?.until ?? null
  const checkedAt = page.check ? parseServerDate(page.check.at).getTime() : Number.NaN
  return until !== null && parseServerDate(until).getTime() < checkedAt
}

/**
 * Le dossier nomme une pull request, mais aucun commentaire écrit, hors de la fenêtre d'une reprise : pas de note, un abandon,
 * une note non écrite, une reprise passée. Rien hors de cette TaskForce ne l'ancre, et aucun contrôle n'est honnête : le
 * commentaire de TaskForce ne nomme pas sa mission, et c'est voulu. Sa présence accuserait à tort la mission d'une reprise sur
 * la même pull request, et une empreinte que le dossier se donne rassurerait à tort qui tient la clé et ôte la note. La page
 * ne conclut pas, et le dit (R159 de #552, relecture du dixième tour, le bloquant ; la décision du coordinateur).
 */
function unanchored(page: VerificationPage): boolean {
  const w = page.record.witness
  if (!page.record.anchor) return false
  if (w?.written && w.holds === true && w.linkOk) return false
  return !(w?.retrying === true && !retryPast(page) && w.chainRoot)
}

/**
 * Les têtes que nomment les notes du témoin, comme la consigne les donne : « D23 of event 23 or D25 of event 25 », chacune avec
 * l'empreinte que la chaîne lui donne (R159 de #552, relecture du neuvième tour, C). Le vérificateur dit les mêmes mots.
 */
function headsText(heads: readonly HeadAt[], t: Texts): string {
  return heads.map((h) => fillText(t.record.headAt, { digest: h.digest, seq: h.seq })).join(t.record.headsOr)
}

/** Au-delà, une liste se replie : la page se lit en deux à cinq minutes, même à 345 fichiers (R161 M1). */
export const FOLD = 10

/** Au-delà, une commande refusée se cite par son début (R161 O5 du troisième tour de #552). */
const QUOTE = 120

/** Les classes d'un changement, de la plus légère à la plus lourde (R210). */
const CLASS_ORDER: readonly string[] = ["read", "sandbox-write", "reversible-exit", "irreversible"]

/** Une date du dossier, dite pour une personne, en UTC pour qu'un auditeur la relise telle quelle. */
export function when(at: string | null): string {
  if (!at) return "?"
  const date = parseServerDate(at)
  if (Number.isNaN(date.getTime())) return at
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`
}

/** Une empreinte, courte à l'écran, sans points de suspension (R161 F4) ; le dossier la garde entière. */
export function short(digest: string | null): string {
  if (!digest) return "?"
  const [algorithm, hex] = digest.includes(":") ? digest.split(":", 2) : ["", digest]
  return algorithm ? `${algorithm}:${(hex ?? "").slice(0, 12)}` : digest.slice(0, 12)
}

/** Une adresse dont on fait un lien : GitHub seul, jamais `javascript:` ni rien d'autre (R159 P7). */
export function linkable(url: string | null | undefined): url is string {
  return typeof url === "string" && /^https:\/\/github\.com\/[^\s"'<>]+$/.test(url)
}

/**
 * Une personne telle que le dossier la nomme ; effacée, son numéro dans le dossier, et quand quand il le sait (R210), entre
 * parenthèses : la date d'une décision qui suit ne s'y mêle pas (R161 N6). Changée, son numéro aussi, et jamais l'autre
 * texte à sa place (R159 x-a du troisième tour de #552).
 */
export function whoWords(who: Who | null | undefined, t: Texts): string {
  if (!who || who.kind === "unnamed") return t.people.unnamed
  if (who.kind === "hidden") return t.people.hidden
  if (who.kind === "erased") {
    return who.on ? fillText(t.people.erasedOn, { n: who.n, date: when(who.on) }) : fillText(t.people.erased, { n: who.n })
  }
  if (who.kind === "changed") return fillText(t.people.changed, { n: who.n })
  // Un rôle, jamais lu comme un nom (R159 x-b du troisième tour de #552).
  if (who.kind === "workspaceOwner") return t.people.workspaceOwner
  return who.name
}

/** Une phrase qui commence par une personne que le dossier ne nomme pas (« a person (email hidden) ») prend sa majuscule. */
function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * Chaque courriel d'un texte, masqué comme l'export Markdown le masque (R159, second tour, N4) ; puis chacune de ces adresses,
 * celles par lesquelles une chaîne d'avant la 1.18 nomme ses personnes, même sans point dans leur domaine, que le motif des
 * courriels ne remplit pas (R159 de #552, relecture du neuvième tour, A). Une adresse ne se masque pas au milieu d'une autre.
 */
export function hideEmails(text: string, t: Texts, addresses: readonly string[] = []): string {
  const hidden = addresses.reduce((out, address) => out.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}._%+-])${escapeRegExp(address)}`
    + "(?![\\p{L}\\p{M}\\p{N}-]|\\.[\\p{L}\\p{M}\\p{N}])", "gu"), () => t.emailHidden), text)
  return hidden.replace(new RegExp(EMAIL.source, "gu"), () => t.emailHidden)
}

/** Un texte lu tel quel dans une expression régulière. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`)
}

/** Les lignes d'un dossier d'avant la 1.18 : aucun courriel, où qu'il soit, le résumé de l'agent et les listes compris. */
function hiddenLines(lines: readonly Line[], t: Texts, addresses: readonly string[]): Line[] {
  const hide = (text: string): string => hideEmails(text, t, addresses)
  return lines.map((line) => ({
    ...line,
    text: hide(line.text),
    ...(line.body !== undefined ? { body: hide(line.body) } : {}),
    ...(line.blocks ? { blocks: line.blocks.map((block) => ({ ...block, parts: block.parts.map((part) => ({ ...part, text: hide(part.text) })) })) } : {}),
    ...(line.list ? { list: { ...line.list, lines: hiddenLines(line.list.lines, t, addresses) } } : {}),
  }))
}

/** Le résumé de l'agent, en blocs simples : les titres, les listes et le code cité de son Markdown, sans ses signes. */
export function summaryBlocks(text: string): Block[] {
  const blocks: Block[] = []
  let paragraph: string[] = []
  let fenced = false
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", parts: inlineParts(paragraph.join(" ")) })
    paragraph = []
  }
  // Toute fin de ligne, U+2028 et U+2029 comprises : un titre qui en porte une reste un titre (R159 de #552, second tour, v-i).
  for (const raw of text.split(/\r\n|[\n\r\u2028\u2029]/)) {
    const line = raw.trimEnd()
    if (/^\s*```/.test(line)) {
      flush()
      fenced = !fenced
      continue
    }
    if (fenced) {
      if (line.trim()) blocks.push({ kind: "paragraph", parts: [{ code: true, text: line }] })
      continue
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line)
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (heading) {
      flush()
      blocks.push({ kind: "heading", parts: inlineParts(heading[1] ?? "") })
    } else if (item) {
      flush()
      blocks.push({ kind: "item", parts: inlineParts(item[1] ?? "") })
    } else if (!line.trim()) {
      flush()
    } else {
      paragraph.push(line.trim())
    }
  }
  flush()
  return blocks
}

/** Une ligne de Markdown en morceaux : le code entre accents graves à part ; liens et images réduits à leur texte. */
export function inlineParts(text: string): Part[] {
  // Une adresse peut porter ses parenthèses, un niveau : rien n'en reste après le texte du lien (v-i).
  const plain = text
    .replace(/!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
  const parts: Part[] = []
  const re = /`([^`]+)`/g
  let at = 0
  for (let m = re.exec(plain); m; m = re.exec(plain)) {
    if (m.index > at) parts.push({ code: false, text: plain.slice(at, m.index) })
    parts.push({ code: true, text: m[1] ?? "" })
    at = m.index + m[0].length
  }
  if (at < plain.length) parts.push({ code: false, text: plain.slice(at) })
  return parts
}

/** Quel texte : le titre de la demande, le brief... */
function kindWords(kind: string | null, t: Texts): string {
  const kinds = t.textKinds as Record<string, string>
  return (kind && kinds[kind]) || t.textKinds.other
}

/** Un texte qui n'est pas là : changé depuis, effacé (par qui, quand), ou absent de ce fichier. */
function textLine(text: DossierText, kind: string, t: Texts): Line | null {
  if (text.state === "changed") return { text: fillText(t.changedText, { what: kindWords(kind, t) }), tone: "warn" }
  if (text.state === "erased") {
    const e = text.erasure
    return { text: e ? fillText(t.erasedText, { what: kindWords(e.what ?? kind, t), who: whoWords(e.who, t), date: when(e.at) })
      : fillText(t.erasedPerson, { what: kindWords(kind, t) }), tone: "warn" }
  }
  if (text.state === "missing") return { text: t.missing, tone: "warn" }
  return null
}

/**
 * Les premières lignes : ce que la page a vérifié du dossier, dans cette app, et quand (R161 B1, R159 P5). `desktop` : la
 * page s'affiche dans l'app de bureau, où la clé est sur le poste de l'agent ; ailleurs, elle peut l'être (R161 N8).
 */
export function verdictLines(page: VerificationPage, t: Texts, context: { readonly desktop: boolean } = { desktop: false }): Line[] {
  const lines = verdictOf(page, t, context.desktop)
  return page.legacy ? hiddenLines(lines, t, page.addresses) : lines
}

/** Combien de fautes de l'arbre se disent une à une ; les autres se comptent. */
const TREE_LINES = 5

/**
 * Ce qui se contredit dans l'arbre du travail et les notes (tree.ts) : le vérificateur échoue dessus, la page le met dans
 * l'alerte. Ce qui a pu se perdre (un trou, une mission sans fin) est une réserve, pas une alerte.
 */
function treeWords(tree: TreeCheck, v: Texts["verdict"]): Line[] {
  const say = (template: string, faults: readonly TreeFault[], alert: boolean): Line[] => {
    const more = faults.length - TREE_LINES
    return [
      ...faults.slice(0, TREE_LINES).map((f) => fillText(template, { seq: f.seq,
        what: fillText(v.treeFaults[f.why], { agent: f.agent ?? "?", other: f.other ?? "?" }) })),
      ...(more > 0 ? [more === 1 ? v.treeMoreOne : fillText(v.treeMore, { count: more })] : []),
    ].map((text): Line => ({ text, tone: "warn", ...(alert ? { alert: true, tree: true } : {}) }))
  }
  const unplaced: Line[] = tree.unplaced.length === 0 ? [] : [{ text: tree.unplaced.length === 1
    ? fillText(v.treeUnplacedOne, { seq: tree.unplaced[0] ?? "?" }) : fillText(v.treeUnplaced, { count: tree.unplaced.length }), tone: "warn" }]
  return [...say(v.treeFault, tree.faults, true), ...say(v.treeMissing, tree.missing, false), ...unplaced]
}

function verdictOf(page: VerificationPage, t: Texts, desktop: boolean): Line[] {
  const c = page.check
  if (!c) return [{ text: t.checking, tone: "muted" }]
  const v = t.verdict
  const date = when(c.at)
  // Ce qui dit un dossier changé après coup va dans une alerte à part (R161 N1, R159 V1 de #552).
  if (c.chain === "link") return [{ text: fillText(v.link, { date, event: c.brokenAt ?? "?" }), tone: "warn", alert: true }]
  if (c.chain === "root") return [{ text: fillText(v.root, { date }), tone: "warn", alert: true }]
  // Un dossier d'un format plus récent : la page ne le lit pas, et le dit, sans rien en accuser (ADR-032).
  if (c.chain === "newer") return [{ text: fillText(v.newer, { date }), tone: "warn" }]
  if (c.chain !== "holds" || !c.details) return [{ text: fillText(v.unreadable, { date }), tone: "warn", alert: true }]
  const d = c.details
  const changed = d.texts.changed.length
  const lines: Line[] = []
  const headerHolds = d.header.covered.length > 0 && d.header.differs.length === 0 && d.header.missing.length === 0
  const textsHold = d.texts.referenced > 0 && changed === 0
  const clean = headerHolds && changed === 0 && d.texts.unnamed.length === 0
  // La première ligne ne dit que ce qui a été vérifié : l'en-tête tiré de la chaîne seulement quand il l'est (R159 de #552,
  // second tour, V3).
  // Un seul texte se dit au singulier, comme « 1 text » plus bas (R161 N11 du second tour de #552).
  const one = d.texts.matches.length === 1
  let first: string = headerHolds ? v.holdsNoTexts : v.holdsChainOnly
  if (textsHold) first = headerHolds ? (one ? v.holdsOne : v.holds) : (one ? v.holdsTextsOnlyOne : v.holdsTextsOnly)
  if (page.older) lines.push({ text: fillText(v.holdsOlder, { date, events: page.record.events }), tone: "ok" })
  else lines.push({ text: fillText(first, { date, events: page.record.events, texts: d.texts.matches.length }), tone: clean ? "ok" : undefined })
  // Une chaîne d'avant la 1.18 nomme les personnes par leur courriel : la page le dit avant d'en masquer un (N4).
  if (page.legacy) lines.push({ text: v.legacy, tone: "muted" })
  if (d.header.differs.length > 0 || d.header.missing.length > 0) {
    lines.push({ text: fillText(v.header, { fields: [...d.header.differs, ...d.header.missing].join(", ") }), tone: "warn", alert: true })
  }
  // Un texte changé ou ajouté à côté de la chaîne, un paquet de règles changé, des décisions que les règles ne rendent plus :
  // le vérificateur du runner échoue sur eux, la page ne les dit pas plus doucement, dans l'alerte (R159 de #552, troisième
  // tour). Un texte effacé n'est pas un texte changé : il reste hors de l'alerte.
  if (changed > 0) lines.push({ text: changed === 1 ? v.textsOne : fillText(v.texts, { count: changed }), tone: "warn", alert: true })
  if (d.texts.unnamed.length > 0) lines.push({ text: v.unnamed, tone: "warn", alert: true })
  if (d.texts.absent.length > 0) {
    // Au singulier pour un seul texte (R161 N11 du second tour de #552).
    lines.push({ text: d.texts.absent.length === 1 ? v.erasedOne : fillText(v.erased, { count: d.texts.absent.length }), tone: "muted" })
  }
  if (d.rules.present && !d.rules.digestHolds) lines.push({ text: v.rules, tone: "warn", alert: true })
  if (d.rules.differ.length > 0) lines.push({ text: v.rulesDiffer, tone: "warn", alert: true })
  lines.push(...treeWords(d.tree, v))
  // La lecture du web (ADR-032) : le format et le socle vont ensemble ; une page dit le site et la provenance que donnent son
  // adresse et les sources de la mission ; après une lecture, chaque action de l'agent la porte. Le vérificateur échoue sur
  // eux, la page les met dans l'alerte. Un socle plus récent ne se rejuge pas ici : une réserve, pas une alerte.
  const web = d.web
  if (web.formatMismatch) lines.push({ text: fillText(v.webFormat, web.formatMismatch), tone: "warn", alert: true })
  if (web.newerFloor !== null) lines.push({ text: fillText(v.webNewerFloor, { floor: web.newerFloor }), tone: "warn" })
  for (const differ of web.differ) {
    const sources = v.webSources as Record<string, string>
    lines.push({ text: differ.fact === "host"
      ? fillText(v.webHost, { seq: differ.seq, recorded: differ.recorded, expected: differ.expected })
      : fillText(v.webSource, { seq: differ.seq, recorded: sources[differ.recorded] ?? differ.recorded, expected: sources[differ.expected] ?? differ.expected }),
      tone: "warn", alert: true })
  }
  // Une tâche importée d'un outil de l'entreprise : le contenu du dehors est là dès le début (R159 de #570, B2).
  if (web.untrusted.length > 0 && web.importedFrom !== null) {
    lines.push({ text: web.untrusted.length === 1
      ? fillText(v.webUntrustedImportedOne, { tool: web.importedFrom, seq: web.untrusted[0] ?? "?" })
      : fillText(v.webUntrustedImported, { tool: web.importedFrom, count: web.untrusted.length, seqs: web.untrusted.join(", ") }),
      tone: "warn", alert: true, rule: true })
  } else if (web.untrusted.length > 0 && web.writtenByAgent) {
    // Une tâche dont un agent a écrit le texte par TaskForce : un contenu du dehors dès le début aussi (ADR-032).
    lines.push({ text: web.untrusted.length === 1
      ? fillText(v.webUntrustedAgentOne, { seq: web.untrusted[0] ?? "?" })
      : fillText(v.webUntrustedAgent, { count: web.untrusted.length, seqs: web.untrusted.join(", ") }),
      tone: "warn", alert: true, rule: true })
  } else if (web.untrusted.length > 0 && web.commentByAgent) {
    // Un commentaire de la tâche qu'un agent a écrit par TaskForce : la mission lit le fil avec elle (ADR-032).
    lines.push({ text: web.untrusted.length === 1
      ? fillText(v.webUntrustedCommentOne, { seq: web.untrusted[0] ?? "?" })
      : fillText(v.webUntrustedComment, { count: web.untrusted.length, seqs: web.untrusted.join(", ") }),
      tone: "warn", alert: true, rule: true })
  } else if (web.untrusted.length > 0 && web.followUp !== null) {
    // Une reprise qui continue un contenu du dehors : la conversation qu'elle reprend, ce que sa chaîne a lu du web (B3).
    const reasons = v.webOutside as Record<string, string>
    const mission = web.followUp.of === null ? v.webFollowUpEarlier : fillText(v.webFollowUpMission, { run: web.followUp.of })
    // Une raison d'un serveur plus récent se lit telle quelle, même un nom que tout objet porte (« constructor »).
    const outside = web.followUp.outside.map((reason) => Object.hasOwn(reasons, reason) ? reasons[reason] : reason).join(v.webOutsideAnd)
    lines.push({ text: web.untrusted.length === 1
      ? fillText(v.webUntrustedFollowUpOne, { mission, outside, seq: web.untrusted[0] ?? "?" })
      : fillText(v.webUntrustedFollowUp, { mission, outside, count: web.untrusted.length, seqs: web.untrusted.join(", ") }),
      tone: "warn", alert: true, rule: true })
  } else if (web.untrusted.length > 0 && web.firstCommand !== null && (web.firstRead === null || web.firstCommand < web.firstRead)) {
    // Le résultat d'une commande sortie de la copie : ce qu'elle rapporte est un contenu du dehors dès que l'agent le reçoit.
    lines.push({ text: web.untrusted.length === 1 ? fillText(v.webUntrustedCommandOne, { first: web.firstCommand, seq: web.untrusted[0] ?? "?" })
      : fillText(v.webUntrustedCommand, { first: web.firstCommand, count: web.untrusted.length, seqs: web.untrusted.join(", ") }),
      tone: "warn", alert: true, rule: true })
  } else if (web.untrusted.length > 0) {
    lines.push({ text: web.untrusted.length === 1 ? fillText(v.webUntrustedOne, { first: web.firstRead ?? "?", seq: web.untrusted[0] ?? "?" })
      : fillText(v.webUntrusted, { first: web.firstRead ?? "?", count: web.untrusted.length, seqs: web.untrusted.join(", ") }), tone: "warn", alert: true, rule: true })
  }
  // Partie dans l'état léger, chaque action de l'agent porte `titles` : sans, le socle n'aurait rien demandé avant une page que
  // personne n'a donnée (V142). Le vérificateur échoue, la page le met dans l'alerte.
  const origin = d.origin
  if (origin.titles.length > 0) {
    const why = origin.light.includes("textFromTitles") ? v.lightDrafted : v.lightProject
    lines.push({ text: origin.titles.length === 1 ? fillText(v.lightOne, { why, seq: origin.titles[0] ?? "?" })
      : fillText(v.light, { why, count: origin.titles.length, seqs: origin.titles.join(", ") }), tone: "warn", alert: true, rule: true })
  }
  // Une pull request ouverte sous l'accord de sa poussée, rejugée sur ce que la personne a accordé, à la visibilité qu'elle a
  // vue (B2) : ce qui ne tient pas va dans l'alerte, comme le vérificateur échoue.
  const coverWhy = v.coverWhy as Record<string, string>
  const visibilities = v.visibility as Record<string, string>
  for (const cover of d.covers) {
    lines.push(cover.why === null
      ? { text: fillText(v.covered, { seq: cover.seq, decision: cover.decision ?? "?",
        visibility: cover.visibility !== null && Object.hasOwn(visibilities, cover.visibility) ? visibilities[cover.visibility] : "?" }) }
      : { text: fillText(v.coverFails, { seq: cover.seq, why: coverWhy[cover.why] ?? cover.why }), tone: "warn", alert: true, rule: true })
  }
  if (web.commands > 0 && web.untrusted.length === 0) {
    lines.push({ text: web.commands === 1 ? v.commandsOne : fillText(v.commands, { count: web.commands }), tone: "muted" })
  }
  // Une commande qu'une règle de l'espace garde dans la copie, pour un programme dont TaskForce ne sait pas où il va : il s'en
  // remet à la règle, et la page dit ce qu'il en coûte si elle se trompe.
  if (web.trusted.seqs.length > 0) {
    const rules = web.trusted.rules.join(", ")
    const one = web.trusted.seqs.length === 1
    const words = web.trusted.rules.length === 1 ? (one ? v.keptByRuleOne : v.keptByRule) : (one ? v.keptByRulesOne : v.keptByRules)
    lines.push({ text: fillText(words, { seq: web.trusted.seqs[0] ?? "?", seqs: web.trusted.seqs.join(", "), rules }), tone: "muted" })
  }
  // npx, npm exec, npm x : TaskForce sait qu'ils peuvent aller chercher un paquet qui manque, et s'en remet à la règle de l'espace.
  if (web.fetches.seqs.length > 0) {
    const rules = web.fetches.rules.join(", ")
    const one = web.fetches.seqs.length === 1
    const words = web.fetches.rules.length === 1 ? (one ? v.fetchesOne : v.fetches) : (one ? v.fetchesRulesOne : v.fetchesRules)
    lines.push({ text: fillText(words, { seq: web.fetches.seqs[0] ?? "?", seqs: web.fetches.seqs.join(", "), rules }), tone: "muted" })
  }
  // Ce que le vérificateur ne présume pas : un dossier d'avant la règle, un trou, un accord sans résultat.
  if (web.before) lines.push({ text: v.madeBefore, tone: "muted" })
  if (web.unchecked) lines.push({ text: v.commandsUnchecked, tone: "warn" })
  if (web.approvedUnseen.length > 0) {
    lines.push({ text: web.approvedUnseen.length === 1 ? fillText(v.approvedUnseenOne, { seq: web.approvedUnseen[0] ?? "?" })
      : fillText(v.approvedUnseen, { seqs: web.approvedUnseen.join(", ") }), tone: "warn" })
  }
  if (web.unjudged.length > 0) {
    lines.push({ text: web.unjudged.length === 1 ? fillText(v.webUnjudgedOne, { seq: web.unjudged[0] ?? "?" })
      : fillText(v.webUnjudged, { count: web.unjudged.length, seqs: web.unjudged.join(", ") }), tone: "muted" })
  }
  // Les décisions que la page n'a pas pu rejuger : prises sur un fait que le dossier n'a gardé qu'en partie (second tour de
  // #551, N2), ou sans leurs faits (troisième tour, c-b) ; celles que le runner prend lui-même, qu'aucune règle du paquet ne
  // juge (quatrième tour, d-f) ; et les accords pour la mission, que le runner écrit sans faits (relecture de #555, e-c). La
  // première ligne du vérificateur les compte, la page aussi.
  const notJudged = d.rules.cut + d.rules.noFacts + d.rules.runner + d.rules.allowedForMission
  if (notJudged > 0) {
    const max = MAX_FACT.toLocaleString("en-US")
    const parts = [
      d.rules.cut > 0 ? fillText(d.rules.cut === 1 ? v.notJudgedCutOne : v.notJudgedCut, { count: d.rules.cut, max }) : null,
      d.rules.noFacts > 0 ? fillText(d.rules.noFacts === 1 ? v.notJudgedNoFactsOne : v.notJudgedNoFacts, { count: d.rules.noFacts }) : null,
      d.rules.runner > 0 ? fillText(d.rules.runner === 1 ? v.notJudgedRunnerOne : v.notJudgedRunner, { count: d.rules.runner }) : null,
      d.rules.allowedForMission > 0
        ? fillText(d.rules.allowedForMission === 1 ? v.notJudgedMissionOne : v.notJudgedMission, { count: d.rules.allowedForMission }) : null,
    ].filter((part): part is string => part !== null).join(", ")
    lines.push({ text: fillText(notJudged === 1 ? v.notJudgedOne : v.notJudged, { count: notJudged, parts }), tone: "muted" })
  }
  // La réserve d'abord, avant tout mot sur le sceau, en une ligne : une clé que l'agent pouvait lire ne prouve rien du
  // dossier (R198, R161 M5) ; hors de l'app de bureau, la garde `same-machine` ne dit que « peut-être » (R161 N8, v-b).
  const sameMachine = d.seal.custody !== "separate-machine"
  // La clé du sceau face à celle que la note du témoin prête au commentaire, comparées avant d'en rien dire (R159 de #552,
  // troisième tour, X1). Jamais de vert sur la seule foi de la note, que qui réécrit le dossier réécrit aussi : la ligne d'une
  // clé listée reste neutre, et dit d'ouvrir le commentaire (quatrième tour, Y1).
  const anchor = keyAnchor(d)
  // Un témoin qui ne tient pas, ou dont le lien mène hors de la pull request de la mission : le dossier a changé, l'alerte le
  // dit, et sa note ne dit rien du commentaire qui vaille d'être redit ; la ligne du sceau ne dit que d'où vient la liste des
  // clés, ni « names no comment », ni un renvoi à une consigne que l'alerte réduit à la commande (R159 de #552, cinquième tour).
  // Chaque note écrite, pas seulement la dernière : des notes qui s'accordent ne lèvent rien, mais chacune doit tenir
  // (R159 de #552, relecture du neuvième tour, B). Et toute note qui porte une tête, écrite ou non, la confronte à la chaîne
  // (relecture du dixième tour, faible 3).
  const witnessAlert = d.witnesses.some((w) => !w.holds || !w.ended || (w.written && !w.leads) || w.headless) || d.witnessOrder !== null
  switch (d.seal.state) {
    case "trusted":
      if (sameMachine) lines.push({ text: desktop ? v.trustedSameMachine : v.trustedMaybeSameMachine, tone: "warn" })
      else if (witnessAlert) lines.push({ text: v.trustedListed })
      else if (anchor.kind === "agree") lines.push({ text: v.trusted })
      else if (anchor.kind === "none") lines.push({ text: v.trustedNoAnchor })
      break
    case "self": lines.push({ text: c.keysKnown ? v.self : v.selfNoKeys, tone: "warn" }); break
    // « Fini avant que TaskForce ne scelle » ne vaut que pour un dossier d'avant ce format : un dossier d'aujourd'hui sans
    // sceau dit qu'il n'en a pas, et ce que cela veut dire (R159 de #552, second tour, v-a). Mais un témoin qui tient dit la
    // tête scellée : le dossier dit lui-même qu'un sceau a existé, et il a été ôté (quatrième tour, y-b).
    case "none":
      if (d.witnesses.some((w) => w.written && w.holds)) lines.push({ text: v.sealRemoved, tone: "warn", alert: true })
      else lines.push({ text: page.running ? v.notSealedRunning : page.legacy ? v.notSealedEnded : v.notSealed, tone: "warn" })
      break
    case "broken": lines.push({ text: v.broken, tone: "warn", alert: true }); break
    case "unchecked": lines.push({ text: v.unchecked, tone: "warn" }); break
  }
  // Le commentaire nomme une autre clé que celle du sceau : une réserve, pas une alerte, car une clé non gardée se tire à
  // chaque démarrage du serveur ; mais rien hors de cette instance n'ancre le sceau, ni ce qui suit la tête du témoin (X1).
  if (anchor.kind === "differ") lines.push({ text: fillText(v.otherKey, { seq: anchor.seq ?? "?" }), tone: "warn" })
  // Un sceau tardif tient, mais ne prouve rien d'avant sa date (R159, second tour de #551, N5).
  if (d.seal.late && (d.seal.state === "trusted" || d.seal.state === "self")) {
    lines.push({ text: fillText(v.late, { date: when(d.seal.sealedAt) }), tone: "warn" })
  }
  // Le témoin est la seule ancre contre qui tient la clé : un témoin qui ne tient pas dit le dossier réécrit, quel que soit
  // le sceau (R159 de #552, second tour, V1).
  // Toute note qui porte une tête, écrite ou non : le serveur écrit la tête d'un événement réel de la fin avec chacune
  // (relecture du dixième tour, faible 3).
  for (const witness of d.witnesses) {
    if (!witness.holds) {
      lines.push({ text: fillText(v.witnessBroken, { seq: witness.at ?? "?", root: short(witness.root) }), tone: "warn", alert: true })
    }
  }
  // Le lien du témoin, que seule sa note donne, ne mène pas à la pull request que nomme la fin de la mission sous sa tête :
  // qui a réécrit le dossier l'a dirigé ailleurs (R159 de #552, cinquième tour, Z1).
  // Sa tête est d'avant la fin de la mission : c'est la cause, pas un lien ailleurs (huitième tour, G3). Pour chaque note qui
  // tient, une ligne par cause (relecture du neuvième tour, B) ; une note d'avant la fin, écrite ou non (dixième tour, faible 3).
  const causes = new Set([
    ...d.witnesses.filter((w) => w.holds && !w.ended).map((w) => fillText(v.witnessBeforeEnd, { seq: w.at ?? "?" })),
    ...d.witnesses.filter((w) => w.written && w.holds && w.ended && !w.leads).map(() => v.witnessElsewhere),
  ])
  for (const text of causes) lines.push({ text, tone: "warn", alert: true })
  // Une note sur une pull request sans sa tête : le serveur l'écrit avant tout essai, depuis le premier témoin (R159 de #552,
  // relecture du septième tour, B1-bis). Ni fenêtre de reprise, ni consigne qui ne conclut pas.
  if (d.witnesses.some((w) => w.headless)) lines.push({ text: v.witnessHeadless, tone: "warn", alert: true })
  // Une note de témoin de trop : plus d'une note écrite, une note après la note écrite, ou une note après le dernier sceau. Le
  // serveur n'en écrit pas, et scelle chacune en l'écrivant ; le vérificateur échoue de même (R159 de #552, relecture du sixième
  // tour, c-a).
  if (d.witnessOrder !== null) {
    const order = { twoWritten: v.witnessTwoWritten, afterWritten: v.witnessAfterWritten, afterSeal: v.witnessAfterSeal }
    lines.push({ text: order[d.witnessOrder], tone: "warn", alert: true })
  }
  // Une décision sur le résultat sans la fin de la mission (relecture du sixième tour, c-d). Le serveur écrit la fin avant toute
  // décision : sa perte, dans un dossier qui commence par la mission, est une alerte. Un dossier ouvert à la décision, pour une
  // mission que TaskForce n'a pas suivie, se dit tel quel, sans alerte. Le vérificateur dit les mêmes mots.
  // Le sceau de la fin, le seul qui ne soit pas tardif, sans la fin ; et un dossier scellé sans son début, qui n'est pas ouvert à
  // la décision : ce que le serveur écrit toujours manque (relecture du septième tour, c-d-bis).
  if (d.endMissing === "removed") lines.push({ text: v.endRemoved, tone: "warn", alert: true })
  else if (d.endMissing === "sealedWithoutEnd") lines.push({ text: v.sealedWithoutEnd, tone: "warn", alert: true })
  else if (d.endMissing === "openedAtDecision") lines.push({ text: v.openedAtDecision })
  if (d.startMissing) lines.push({ text: v.startMissing, tone: "warn", alert: true })
  // Ce que le serveur écrit toujours dans le début et la fin, et qui manque à un dossier scellé (l'audit du neuvième tour).
  if (d.required.length > 0) {
    const parts = v.missingParts as Record<string, string>
    const what = d.required.map((gap) => fillText(parts[gap.field] ?? gap.field, { seq: gap.seq })).join(", ")
    lines.push({ text: fillText(v.missing, { what }), tone: "warn", alert: true })
  }
  if (d.runnerFacts) lines.push({ text: v.runnerFacts, tone: "warn" })
  // Sans note écrite, hors de la fenêtre d'une reprise : rien hors de cette TaskForce n'ancre le dossier, et la page ne conclut
  // pas, et le dit (R159 de #552, relecture du dixième tour, le bloquant).
  if (!lines.some((line) => line.alert) && unanchored(page)) lines.push({ text: v.unanchored, tone: "warn" })
  // Sous une alerte, aucun vert : la chaîne d'un dossier changé peut se tenir, et sa ligne le dit, mais renvoie aussi à
  // l'alerte ; le lecteur ne reçoit pas deux signaux contraires (R161 O1 du troisième tour).
  if (!lines.some((line) => line.alert)) return lines
  // Une alerte qui ne dit qu'une règle non suivie n'accuse personne d'avoir changé le dossier (m9 de #614).
  const onlyRules = lines.every((line) => !line.alert || line.rule === true)
  const but = onlyRules ? v.butRule : contradicts(alertLines(lines)) ? v.butContradicts : v.butChanged
  return lines.map((line, i) => {
    // Les mots du titre de l'alerte : un sceau abîmé, un texte ajouté, un paquet changé n'ont rien réécrit (y-a du quatrième tour).
    const text = i === 0 ? fillText(but, { line: line.text.replace(/\.$/, "") }) : line.text
    return line.tone === "ok" ? { ...line, text, tone: undefined } : { ...line, text }
  })
}

/** Les lignes de l'alerte d'un dossier changé après coup, à part du reste du verdict ; vide pour un dossier qui tient. */
export function alertLines(verdict: readonly Line[]): Line[] {
  return verdict.filter((line) => line.alert === true)
}

/** L'alerte ne dit que l'arbre du travail qui se contredit, avec ou sans règle non suivie : personne n'a changé le dossier. */
function contradicts(alert: readonly Line[]): boolean {
  return alert.some((line) => line.tree === true) && alert.every((line) => line.tree === true || line.rule === true)
}

/**
 * Le titre de l'alerte et ce qui précède la phrase de la mission : un dossier changé après coup, un dossier dont l'arbre du
 * travail se contredit, ou, quand chaque ligne de l'alerte ne dit qu'une règle non suivie, un dossier qui le montre (m9 de #614).
 */
export function alertTitle(alert: readonly Line[], t: Texts): { readonly title: string; readonly says: string } {
  if (contradicts(alert)) return t.contradictsItself
  return alert.length > 0 && alert.every((line) => line.rule === true) ? t.ruleNotFollowed : t.changedRecord
}

/**
 * Pas de décision de fin : ce que le dossier en dit vraiment (R161 N3 du second tour de #552). Avant la 1.18, TaskForce ne
 * gardait pas ces décisions ; une mission qui n'a pas fini n'avait pas de résultat à trancher ; sinon, il attend.
 */
function noDecision(page: VerificationPage, t: Texts): string {
  if (page.older) return t.decisions.undecidedOlder
  if (page.changes.status && page.changes.status !== "DONE") return t.decisions.noResult
  return t.summary.undecided
}

/** La phrase d'abord (R161 M1) : qui a demandé quoi, ce qui a changé, ce qui a été vérifié, qui a tranché. */
export function summarySentence(page: VerificationPage, t: Texts): string {
  const s = t.summary
  const r = page.request
  const who = whoWords(r.delegatedBy, t)
  const parts: string[] = []
  if (r.title.state === "text") parts.push(fillText(s.asked, { who, title: r.title.text }))
  else if (r.issue && r.delegatedBy) parts.push(fillText(s.askedIssue, { who, issue: r.issue }))
  else parts.push(s.askedUnknown)
  const c = page.changes
  const count = c.files.length + c.more
  if (page.running) parts.push(s.working)
  else if (c.status && c.status !== "DONE") parts.push(page.record.cap?.stopped ? s.capped : s.notFinished)
  else if (c.known && count === 0) parts.push(s.noFiles)
  else if (c.known) {
    parts.push(c.pullRequest ? (count === 1 ? s.changedPrOne : fillText(s.changedPr, { count })) : (count === 1 ? s.changedOne : fillText(s.changed, { count })))
  }
  const tests = page.checks.find((check) => check.what === "tests")
  if (tests?.result === "passed") {
    const counts = tests.passedCount !== null && tests.total !== null ? fillText(s.counts, { passed: tests.passedCount, total: tests.total }) : ""
    parts.push(fillText(s.testsPassed, { counts }))
  } else if (tests) parts.push(s.testsFailed)
  else if (page.notChecked.some((n) => n.kind === "testsOwnDefinition")) {
    const own = page.notChecked.find((n) => n.kind === "testsOwnDefinition")
    const paths = own?.kind === "testsOwnDefinition" ? own.paths : []
    parts.push(paths.includes(CHANGES_UNREAD) ? s.testsUnread : paths.every((path) => path === TEST_SETTING) ? s.testsSetting : s.testsOwn)
  }
  else if (page.notChecked.some((n) => n.kind === "noTests")) parts.push(s.noTests)
  else if (!page.running && page.notChecked.some((n) => n.kind === "noTestRecord")) parts.push(s.testsUnknown)
  if (page.end) parts.push(fillText(s.decided, { decision: decisionWords(page.end, t), date: when(page.end.at) }))
  else if (!page.running) parts.push(noDecision(page, t))
  const sentence = parts.map(upperFirst).join(" ")
  return page.legacy ? hideEmails(sentence, t, page.addresses) : sentence
}

function request(page: VerificationPage, t: Texts): Line[] {
  const r = page.request
  if (!r.known) {
    const lines: Line[] = [{ text: page.older ? t.older : t.unknown, tone: "warn" }]
    if (r.issue) lines.unshift({ text: fillText(t.request.issue, { issue: r.issue }) })
    if (r.delegatedBy) lines.push({ text: fillText(t.request.delegatedBy, { who: whoWords(r.delegatedBy, t), date: when(r.delegatedAt) }) })
    return lines
  }
  const lines: Line[] = []
  lines.push(r.title.state === "text" ? { text: fillText(t.request.title, { title: r.title.text }) } : textLine(r.title, "title", t) ?? { text: t.unknown })
  if (r.issue) lines.push({ text: fillText(t.request.issue, { issue: r.issue }), tone: "muted" })
  if (r.description.state === "text") lines.push({ text: t.request.description, body: r.description.text, bodyLabel: t.showDescription })
  else lines.push(textLine(r.description, "description", t) ?? { text: t.request.noDescription, tone: "muted" })
  // Un agent a écrit le texte de la tâche, en tout ou en partie : une seule ligne dit qui a écrit quoi, le compte au nom
  // duquel la tâche s'est ouverte et l'agent qui en a écrit le texte. Deux lignes l'attribuaient à la personne puis à un agent
  // (R161 de #595, M1).
  if (r.writtenByAgent) {
    lines.push({ text: r.writtenBy ? fillText(t.request.writtenByAgentFor, { who: whoWords(r.writtenBy, t), date: when(r.writtenAt) })
      : t.request.writtenByAgent })
  } else if (r.writtenBy) lines.push({ text: fillText(t.request.writtenBy, { who: whoWords(r.writtenBy, t), date: when(r.writtenAt) }) })
  if (r.importedFrom) lines.push({ text: fillText(t.request.imported, { source: r.importedFrom }) })
  if (r.commentByAgent) lines.push({ text: t.request.commentByAgent })
  if (r.delegatedBy) lines.push({ text: fillText(t.request.delegatedBy, { who: whoWords(r.delegatedBy, t), date: when(r.delegatedAt) }) })
  const origins = t.request.origin as Record<string, string>
  if (r.origin && origins[r.origin]) lines.push({ text: fillText(origins[r.origin], { run: r.originRun ?? "?" }) })
  if (r.accountable) lines.push({ text: fillText(t.request.accountable, { who: whoWords(r.accountable, t) }) })
  if (r.brief) {
    lines.push({
      text: fillText(t.request.brief, { chars: r.brief.chars ?? "?", digest: short(r.brief.sha256) }),
      tone: "muted",
      ...(r.brief.text.state === "text" ? { body: r.brief.text.text, bodyLabel: t.showBrief } : {}),
    })
    const missing = textLine(r.brief.text, "brief", t)
    if (missing) lines.push(missing)
  }
  return lines
}

/** Au-delà, une adresse ou une requête se montre par son début, et entière à un clic. */
const READ_SHOWN = 300

/** Un texte de TaskForce venu du poste de l'agent, coupé comme un texte de l'agent. */
function cutText(text: string): string {
  const chars = Array.from(text)
  return chars.length > READ_SHOWN ? `${chars.slice(0, READ_SHOWN).join("")}...` : text
}

/** Un texte que le runner a retenu parce qu'il portait un secret (taskforce-runner, facts.ts). */
const WITHHELD_TEXT = "[TaskForce withheld this text: it carries a secret]"

/**
 * Un texte de l'agent (un nom de fichier, une action refusée), seul sur sa ligne et marqué comme le sien : aucun mot de
 * TaskForce autour, pour qu'aucun de ses caractères ne se lise comme les siens, et chaque caractère qui ne se voit pas par son
 * code. Coupé s'il est long, et la coupe dite ; les mots de TaskForce viennent après lui, à part (`note`).
 */
function agentText(text: string, t: Texts, note?: string): Line {
  const chars = Array.from(text)
  if (chars.length <= READ_SHOWN) return { text, tone: "agent", marked: text, ...(note ? { note } : {}) }
  const shown = `${chars.slice(0, READ_SHOWN).join("")}...`
  const cut = fillText(t.cutAt, { max: READ_SHOWN })
  return { text: shown, tone: "agent", marked: shown, note: note ? `${note}; ${cut}` : cut }
}

/** La ligne qui dit les codes des caractères marqués dans les textes de l'agent d'une liste, quand il y en a. */
function codesLine(lines: readonly Line[], t: Texts): Line[] {
  const codes = [...new Set(lines.flatMap((line) => (line.tone === "agent" && line.marked ? webCodes(line.marked) : [])))]
  return codes.length > 0 ? [{ text: fillText(t.read.marked, { codes: codes.join(", ") }), tone: "muted" }] : []
}

/** Une taille en octets, pour une personne. */
function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * La phrase d'une règle du socle de TaskForce, ou null : la page la nomme par ses mots, jamais par son identifiant. Le paquet
 * des règles n'a pas le socle, et une page trouvée est désormais demandée par lui (R161 de #570, F5).
 */
function floorWords(id: string | null | undefined, t: Texts): string | null {
  const floor: Record<string, string> = t.decisions.floor
  return id && Object.prototype.hasOwnProperty.call(floor, id) ? floor[id] : null
}

/** Ce qui est parti, tel que le dossier le garde : jamais un lien, entier à un clic quand il est long. */
function readWhat(r: PageRead, t: Texts): { shown: string; whole: string | null } {
  if (r.withheld) return { shown: r.action === "web.search" ? t.read.withheldQuery : t.read.withheldAddress, whole: null }
  const chars = Array.from(r.what)
  const shown = chars.length > READ_SHOWN ? `${chars.slice(0, READ_SHOWN).join("")}...` : r.what
  return { shown: r.action === "web.search" ? `“${shown}”` : shown, whole: chars.length > READ_SHOWN ? r.what : null }
}

/**
 * D'où vient la page d'une lecture partie, et qui l'a accordée quand elle a été demandée. Une adresse de la tâche dont le nom
 * n'est pas en ASCII dit aussi la forme que le web lit : « given in the task » ne couvre pas un sosie (R161 de #570, second
 * tour).
 */
function provenance(r: PageRead, t: Texts): Line[] {
  const w = t.read
  const lines: Line[] = []
  if (r.source) {
    lines.push({ text: r.source.kind === "task" ? w.givenInTask : r.source.kind === "workspace"
      ? fillText(w.givenInWorkspace, { who: whoWords(r.source.by, t) }) : w.found, tone: r.source.kind === "found" ? undefined : "muted" })
    const ascii = r.source.kind === "task" ? asciiHostOf(r.what) : null
    if (ascii !== null) lines.push({ text: fillText(w.givenInTaskAscii, { host: ascii }), tone: "muted" })
  }
  if (r.decision?.kind === "asked") lines.push({ text: fillText(w.askedAllowed, { who: whoWords(r.decision.who, t) }) })
  return lines
}

/**
 * Ce qu'il est advenu d'une lecture, comme ses lignes le disent : refusée par les règles, ou demandée sans être accordée
 * (refusée par une personne, ou faute de réponse à temps, ou sans réponse au dossier) ; sinon rendue, ou partie en échec.
 */
function outcomeOf(r: PageRead): "done" | "failed" | "refused" | "unanswered" {
  const d = r.decision
  if (d?.kind === "refused") return "refused"
  if (d?.kind === "asked" && d.answer !== "ALLOWED") return d.answer === "DENIED" || d.answer === "EXPIRED" ? "refused" : "unanswered"
  return r.ok ? "done" : "failed"
}

/**
 * La ligne de ce qui est parti, son adresse ou sa requête marquée comme sur la carte d'une demande, puis ce que disent ses
 * marques, quand il y en a (R161 de #595, F2). Un texte retenu pour un secret ne se montre pas : rien n'y est marqué.
 */
function marked(line: Line, r: PageRead, shown: string, t: Texts): Line[] {
  if (r.withheld) return [line]
  const codes = webCodes(r.what)
  const said: Line[] = codes.length > 0 ? [{ text: fillText(t.read.marked, { codes: codes.join(", ") }), tone: "muted" }] : []
  return [{ ...line, marked: shown }, ...said]
}

/** Les lignes d'une lecture : ce qui est parti, quand, d'où vient la page, ce que l'agent a reçu, et ce qui l'a jugée. */
function readLines(r: PageRead, t: Texts): Line[] {
  const w = t.read
  const { shown, whole } = readWhat(r, t)
  const search = r.action === "web.search"
  const label = search ? w.showWholeQuery : w.showWhole
  const date = when(r.at)
  const lines: Line[] = []
  const d = r.decision
  const max = MAX_FACT.toLocaleString("en-US")
  if (d?.kind === "refused") {
    const reason = d.why === "secret" ? (search ? w.notSearchedSecret : w.notReadSecret)
      : d.why === "tooLong" ? fillText(search ? w.notSearchedTooLong : w.notReadTooLong, { max })
      : fillText(search ? w.notSearchedRule : w.notReadRule,
        { reason: (d.rule?.reason ?? floorWords(d.ruleId, t) ?? fillText(w.ruleId, { id: d.ruleId ?? "?" })).replace(/\.$/, "") })
    lines.push(...marked({ text: fillText(search ? w.searchRefused : w.pageRefused, { what: shown, date, reason }), tone: "warn",
      ...(whole ? { body: whole, bodyLabel: label } : {}) }, r, shown, t))
    return lines
  }
  if (d?.kind === "asked" && d.answer !== "ALLOWED") {
    const words = d.answer === "DENIED" ? fillText(w.askedRefused, { who: whoWords(d.who, t) }) : d.answer === "EXPIRED" ? w.askedExpired : w.askedUnanswered
    lines.push(...marked({ text: fillText(search ? w.askedSearch : w.askedPage, { what: shown, date, answer: words }), tone: "warn",
      ...(whole ? { body: whole, bodyLabel: label } : {}) }, r, shown, t))
    return lines
  }
  if (!r.ok) {
    // Le code se dit dans la phrase ; les mots qui l'accompagnent sont ceux du site, cités sur leur ligne, jamais dans la voix
    // de TaskForce (R159 de #570, F5). Partie quand même, la lecture garde d'où vient la page et qui l'a accordée (R161 de
    // #570, F6).
    const status = !search && r.status !== null ? String(r.status) : null
    lines.push(...marked({ text: fillText(search ? w.searchFailed : status ? w.pageFailedStatus : w.pageFailed, { what: shown, date, code: status ?? "" }),
      tone: "warn", ...(whole ? { body: whole, bodyLabel: label } : {}) }, r, shown, t))
    if (status && r.statusText) lines.push({ text: fillText(w.siteWords, { text: r.statusText }), tone: "muted" })
    lines.push(...provenance(r, t))
    return lines
  }
  const results = r.results === null ? "" : r.results === 1 ? w.resultOne : fillText(w.results, { count: r.results })
  const size = r.bytes !== null ? fillText(w.size, { size: sizeWords(r.bytes) }) : ""
  lines.push(...marked({ text: search ? fillText(w.searched, { what: shown, results, date }) : fillText(w.read, { what: shown, size, date }),
    ...(whole ? { body: whole, bodyLabel: label } : {}) }, r, shown, t))
  lines.push(...provenance(r, t))
  if (r.received) {
    lines.push({ text: fillText(w.received, { chars: r.received.chars === null ? "?" : r.received.chars.toLocaleString("en-US"),
      digest: short(r.received.sha256) }), tone: "muted" })
  }
  return lines
}

/** 2. Ce que l'agent a lu sur le web (ADR-032) : combien, d'où, puis chaque lecture ; jamais un lien. */
/** Au-delà, les textes du dehors d'un outil se comptent. */
const OUTSIDE_SHOWN = 10

/**
 * Des textes du dehors, par leur clé et leur origine ; une origine qu'un serveur plus récent nomme, que cette app ne sait
 * pas dire, se dit comme telle, jamais par son nom brut (m5 de #614).
 */
function outsideList(texts: readonly OutsideText[], more: number, t: Texts): string {
  const w = t.read
  const from = w.from as Record<string, string>
  const named = texts.slice(0, OUTSIDE_SHOWN).map((text) => {
    const where = Object.hasOwn(from, text.from) ? from[text.from] : w.fromNew
    return text.key === null ? where : fillText(w.outsideText, { key: text.key, from: where })
  }).join(", ")
  const rest = texts.length - Math.min(texts.length, OUTSIDE_SHOWN) + more
  return rest > 0 ? fillText(w.outsideMore, { texts: named, count: rest }) : named
}

/**
 * Ce que la mission a eu du dehors par le serveur MCP de TaskForce, d'après la note du serveur à la fin (V142) : chaque
 * texte lu en entier, ou vu par son titre seul. Un serveur qui ne disait pas d'où viennent ses textes le dit d'une ligne.
 */
function throughTaskForce(page: VerificationPage, t: Texts): Line[] {
  const w = t.read
  const r = page.reading
  const lines: Line[] = []
  // Une ligne par niveau, tous outils ensemble, sans leur nom : le lecteur lit ce qui a été lu, pas par quel outil (M1 de #614).
  const outside = outsideOf(page)
  if (outside.whole.length + outside.moreWhole > 0) lines.push({ text: fillText(w.taskforceRead, { texts: outsideList(outside.whole, outside.moreWhole, t) }) })
  if (outside.titles.length + outside.moreTitles > 0) lines.push({ text: fillText(w.taskforceTitles, { texts: outsideList(outside.titles, outside.moreTitles, t) }) })
  if (r.taskforce !== null && lines.length === 0) lines.push({ text: w.taskforceNone, tone: "muted" })
  if (r.unsaid) lines.push({ text: w.unsaid, tone: "muted" })
  return lines
}

/**
 * Les textes du dehors que la mission a eus par TaskForce, chacun une fois, tous outils ensemble : lus en entier, puis vus
 * par leur titre seul quand ils n'ont pas aussi été lus. Ce qu'une note ne nomme pas se compte avec le dernier niveau
 * qu'elle montre.
 */
function outsideOf(page: VerificationPage): { whole: OutsideText[]; titles: OutsideText[]; moreWhole: number; moreTitles: number } {
  const whole: OutsideText[] = []
  const titles: OutsideText[] = []
  const seen = new Set<string>()
  let moreWhole = 0
  let moreTitles = 0
  const add = (list: OutsideText[], text: OutsideText) => {
    const key = text.key === null ? null : `${text.key}\u0000${text.from}`
    if (key !== null && seen.has(key)) return
    if (key !== null) seen.add(key)
    list.push(text)
  }
  const reads = page.reading.taskforce ?? []
  for (const read of reads) for (const text of read.outside) if (text.level === "text") add(whole, text)
  for (const read of reads) for (const text of read.outside) if (text.level === "titles") add(titles, text)
  for (const read of reads) {
    if (read.outside.some((text) => text.level === "titles")) moreTitles += read.more
    else moreWhole += read.more
  }
  return { whole, titles, moreWhole, moreTitles }
}

/**
 * La phrase de tête de ce que l'agent a lu, quand il a eu par TaskForce des textes écrits hors de l'équipe : combien, sans
 * nom d'outil, avant le web (M1 de #614). Null sinon.
 */
function outsideHead(page: VerificationPage, agent: string, t: Texts): string | null {
  const w = t.read
  const o = outsideOf(page)
  const read = o.whole.length + o.moreWhole
  const seen = o.titles.length + o.moreTitles
  const texts = (count: number) => count === 1 ? w.textOne : fillText(w.texts, { count: count.toLocaleString("en-US") })
  if (read > 0 && seen > 0) return fillText(w.outsideHeadSeen, { agent, texts: texts(read), count: seen.toLocaleString("en-US") })
  if (read > 0) return fillText(w.outsideHead, { agent, texts: texts(read) })
  if (seen > 0) return fillText(w.outsideHeadSeenOnly, { agent, texts: texts(seen) })
  return null
}

function agentOf(page: VerificationPage, t: Texts): string {
  const agents = t.agents as Record<string, string>
  return page.model.agent ? (agents[page.model.agent] ?? page.model.agent) : t.read.theAgent
}

function reading(page: VerificationPage, t: Texts): Line[] {
  const outside = outsideHead(page, agentOf(page, t), t)
  if (outside === null) return [...webReading(page, t), ...commandLines(page, t), ...fileLines(page, t), ...throughTaskForce(page, t)]
  // La phrase de tête dit d'abord les textes du dehors, puis le web, sous le même sujet (« It read nothing from the web »).
  const [first, ...rest] = webReading(page, t, t.read.it)
  const head: Line[] = first && first.tone === undefined && !first.list ? [{ ...first, text: `${outside} ${first.text}` }]
    : [{ text: outside }, ...(first ? [first] : [])]
  return [...head, ...rest, ...commandLines(page, t), ...fileLines(page, t), ...throughTaskForce(page, t)]
}

/** Un nom de fichier que l'agent a écrit ({@link agentText}) ; un nom retenu pour un secret ne se montre pas. */
function fileName(file: PageFileRead, t: Texts): Line {
  return file.path === WITHHELD_TEXT ? { text: t.read.fileWithheld, tone: "muted" } : agentText(file.path, t)
}

/** Ce qu'une personne a répondu à une lecture de fichier demandée, quand ce n'est pas un oui. */
function fileAnswer(file: PageFileRead, t: Texts): string {
  const w = t.read
  const d = file.decision
  if (d.kind !== "asked") return ""
  return d.answer === "DENIED" ? fillText(w.askedRefused, { who: whoWords(d.who, t) }) : d.answer === "EXPIRED" ? w.askedExpired : w.askedUnanswered
}

/**
 * 2. Les fichiers de sa copie que l'agent a ouverts avec son outil de lecture, d'après les décisions du dossier : combien, leurs
 * noms dans une liste repliée, chaque nom retenu pour un secret compté ; chaque refus, chaque lecture en attente d'une
 * personne, chaque fichier que TaskForce n'a pas pu situer dans la copie, à part, nommé.
 */
function fileLines(page: VerificationPage, t: Texts): Line[] {
  const w = t.read
  const files = page.reading.files
  // Un dossier d'avant le format 2 dit déjà qu'il ne garde pas ce que l'agent a lu.
  if (!page.reading.kept || files.length === 0) return []
  const read = (file: PageFileRead) => file.decision.kind === "allowed" || (file.decision.kind === "asked" && file.decision.answer === "ALLOWED")
  const opened = files.filter((file) => read(file) && !file.outside)
  // Chaque nom retenu pour un secret compte : le dossier ne dit pas lesquels sont le même fichier.
  const withheld = opened.filter((file) => file.path === WITHHELD_TEXT).length
  const named = [...new Set(opened.filter((file) => file.path !== WITHHELD_TEXT).map((file) => file.path))]
  const lines: Line[] = []
  const agent = agentOf(page, t)
  const andWithheld = withheld === 0 ? "" : withheld === 1 ? w.andWithheldOne : fillText(w.andWithheld, { count: withheld })
  if (named.length > 0) {
    lines.push({ text: named.length === 1 ? fillText(w.filesReadOne, { agent, withheld: andWithheld })
      : fillText(w.filesRead, { agent, count: named.length, withheld: andWithheld }),
    list: { lines: named.map((path) => agentText(path, t)), fold: 0,
      show: named.length === 1 ? w.showFileRead : fillText(w.showFilesRead, { count: named.length }) } })
  } else if (withheld > 0) {
    lines.push({ text: withheld === 1 ? fillText(w.filesWithheldOnlyOne, { agent }) : fillText(w.filesWithheldOnly, { agent, count: withheld }) })
  }
  const max = MAX_FACT.toLocaleString("en-US")
  for (const file of files) {
    const d = file.decision
    // Un nom refusé parce qu'il portait un secret : le dossier ne le garde pas, la ligne le dit seule.
    if (d.kind === "refused" && (d.why === "secret" || file.path === WITHHELD_TEXT)) {
      lines.push({ text: fillText(w.fileRefusedSecret, { seq: file.seq }), tone: "warn" })
      continue
    }
    let text: string | null = null
    if (d.kind === "refused") {
      const reason = d.why === "tooLong" ? fillText(w.fileRefusedTooLong, { max })
        : (d.rule?.reason ?? floorWords(d.ruleId, t) ?? fillText(w.ruleId, { id: d.ruleId ?? "?" })).replace(/\.$/, "")
      text = fillText(w.fileRefused, { seq: file.seq, reason })
    } else if (d.kind === "asked" && d.answer !== "ALLOWED") {
      text = fillText(w.fileAsked, { seq: file.seq, answer: upperFirst(fileAnswer(file, t)) })
    } else if (file.outside) {
      text = fillText(w.fileOutside, { seq: file.seq })
    }
    if (text !== null) lines.push({ text, tone: "warn", list: { lines: [fileName(file, t)], fold: 1, show: "" } })
  }
  return [...lines, ...codesLine(lines.flatMap((line) => line.list?.lines ?? []), t)]
}

/**
 * Les commandes sorties de la copie, celles que le verdict compte : chacune par son événement et son texte, cité comme celui
 * de l'agent, coupé s'il est long, chaque caractère qui ne se voit pas montré par son code ; comptée sans nom quand le dossier
 * ne garde pas la décision qui la jugeait. Sans web, la phrase de tête les dit déjà.
 */
function commandLines(page: VerificationPage, t: Texts): Line[] {
  const w = t.read
  const r = page.reading
  if (r.commands.length === 0) return []
  const lines: Line[] = r.reads.length === 0 && r.decidedOnly === 0 ? []
    : [{ text: r.commands.length === 1 ? w.commandsLeftOne : fillText(w.commandsLeft, { count: r.commands.length }) }]
  for (const command of r.commands) {
    if (command.text === null) {
      lines.push({ text: fillText(w.commandUnnamed, { seq: command.seq }), tone: "muted" })
      continue
    }
    const chars = Array.from(command.text)
    const shown = chars.length > READ_SHOWN ? `${chars.slice(0, READ_SHOWN).join("")}...` : command.text
    const codes = webCodes(command.text)
    lines.push({ text: fillText(w.command, { seq: command.seq, what: shown }), tone: "muted", marked: shown,
      ...(chars.length > READ_SHOWN ? { body: command.text, bodyLabel: w.showWholeCommand } : {}) })
    if (codes.length > 0) lines.push({ text: fillText(w.marked, { codes: codes.join(", ") }), tone: "muted" })
  }
  return lines
}

function webReading(page: VerificationPage, t: Texts, subject?: string): Line[] {
  const w = t.read
  const r = page.reading
  const agent = subject ?? agentOf(page, t)
  if (!r.kept) return [{ text: w.older, tone: "muted" }]
  if (r.reads.length === 0) {
    return [r.decidedOnly > 0
      ? { text: r.decidedOnly === 1 ? w.decidedOnlyOne : fillText(w.decidedOnly, { count: r.decidedOnly }), tone: "warn" }
      : r.commands.length > 0
        ? { text: r.commands.length === 1 ? fillText(w.nothingButCommandOne, { agent })
          : fillText(w.nothingButCommands, { agent, count: r.commands.length }) }
        : { text: fillText(w.nothing, { agent }) }]
  }
  const done = r.reads.filter((x) => outcomeOf(x) === "done")
  // Ce qu'il a essayé sans le lire se compte aussi : une lecture en échec est partie, une refusée non (R161 de #570, F6).
  const tried = ([["failed", w.triedFailed], ["refused", w.triedRefused], ["unanswered", w.triedUnanswered]] as const)
    .map(([outcome, words]) => ({ count: r.reads.filter((x) => outcomeOf(x) === outcome).length, words }))
    .filter(({ count }) => count > 0).map(({ count, words }) => fillText(words, { count })).join(", ")
  const searches = done.filter((x) => x.action === "web.search").length
  const pages = done.filter((x) => x.action === "web.fetch")
  const parts = [
    searches === 0 ? null : searches === 1 ? w.searchedOnce : fillText(w.searchedTimes, { count: searches }),
    pages.length === 0 ? null : pages.length === 1 ? w.readOne : fillText(w.readMany, { count: pages.length }),
  ].filter((part): part is string => part !== null)
  const provided = pages.filter((p) => p.source && p.source.kind !== "found").length
  const found = pages.filter((p) => p.source?.kind === "found").length
  const from = pages.length > 0 && pages.every((p) => p.source !== null)
    ? [provided > 0 ? fillText(w.fromGiven, { count: provided }) : null, found > 0 ? fillText(w.fromFound, { count: found }) : null]
      .filter((part): part is string => part !== null).join(", ")
    : null
  const more = r.reads.length - done.length
  const head = parts.length === 0 ? fillText(w.nothingDone, { agent, tried })
    : fillText(from ? w.headFrom : w.head, { agent, what: parts.join(w.and), from: from ?? "" })
      + (more > 0 ? ` ${fillText(w.triedMore, { count: more, tried })}` : "")
  const lines: Line[] = [{ text: head }]
  for (const read of r.reads) lines.push(...readLines(read, t))
  lines.push({ text: w.about, tone: "muted" })
  return lines
}

function changed(page: VerificationPage, t: Texts): Line[] {
  const c = page.changes
  const lines: Line[] = []
  const count = c.files.length + c.more
  if (page.running) lines.push({ text: t.changed.noFilesYet, tone: "warn" })
  else if (!c.known) lines.push({ text: page.older ? t.changed.notTrackedOlder : t.changed.notTracked, tone: "warn" })
  else if (count === 0) lines.push({ text: t.changed.noFiles })
  else {
    // Chaque nom seul, marqué comme celui de l'agent, comme en rubrique 2 ; ce que TaskForce en dit vient après lui.
    const files = c.files.map((file): Line => {
      const size = file.added === null ? file.status : `${file.status}, +${file.added} −${file.removed ?? 0}`
      const written = file.writtenAt === null ? "" : `; ${fillText(t.changed.writtenAt, { seq: file.writtenAt })}`
      return agentText(file.path, t, `${size}${written}`)
    })
    // Le dossier compte des fichiers sans les nommer : la première ligne le dit, à côté du total juste, et le bouton ne compte
    // que les fichiers listés (R161 N7 du second tour de #552).
    const listed = files.length
    let intro: string = count === 1 ? t.changed.oneFile : t.changed.files
    if (c.more > 0) intro = c.more === 1 ? t.changed.filesUnlistedOne : t.changed.filesUnlisted
    lines.push({ text: fillText(intro, { count, added: c.added, removed: c.removed, listed, more: c.more }),
      list: { lines: files, fold: FOLD, show: fillText(c.more > 0 ? t.showListedFiles : t.showAllFiles, { count: listed }) } })
    lines.push(...codesLine(files, t))
  }
  // Au plafond du dossier, TaskForce arrête la mission : la page le dit dans ses mots, comme la vue du travail (N2).
  const cap = page.record.cap
  if (c.status === "DONE") lines.push({ text: t.changed.finished, tone: "muted" })
  else if (cap?.stopped) lines.push({ text: fillText(t.changed.capped, { max: cap.max.toLocaleString("en-US") }), tone: "warn" })
  else if (c.status) lines.push({ text: fillText(t.changed.failed, { error: c.error ?? c.status }), tone: "warn" })
  if (c.summary.state === "text") lines.push({ text: t.changed.summary, tone: "agent", blocks: summaryBlocks(c.summary.text) })
  else {
    const missing = textLine(c.summary, "summary", t)
    if (missing) lines.push(missing)
  }
  if (c.branch) {
    lines.push({
      text: fillText(c.commits === 1 ? t.changed.branchOneCommit : t.changed.branch, { branch: c.branch, commits: c.commits ?? 0, head: short(c.head) }),
      tone: "muted",
    })
  }
  if (c.pullRequest) lines.push({ text: fillText(t.changed.pullRequest, { url: c.pullRequest }), link: c.pullRequest })
  // Une fin écrite après la tête du témoin, qui nomme une autre pull request : ce que dit le dossier, sans lien ni alerte ;
  // la seule que couvre le témoin est celle de la ligne d'avant, et de la consigne (R159 de #552, sixième tour).
  if (c.laterPullRequest) {
    lines.push({ text: c.pullRequest ? fillText(t.changed.laterPullRequest, { other: c.laterPullRequest, pr: c.pullRequest })
      : fillText(t.changed.laterPullRequestNone, { other: c.laterPullRequest }) })
  }
  // De même pour une fin d'avant celle que couvre la tête du témoin (R159 de #552, relecture du septième tour, d-b).
  for (const earlier of c.earlierPullRequests) {
    lines.push({ text: c.pullRequest ? fillText(t.changed.earlierPullRequest, { other: earlier.pr, seq: earlier.seq, pr: c.pullRequest })
      : fillText(t.changed.earlierPullRequestNone, { other: earlier.pr, seq: earlier.seq }) })
  }
  return lines
}

/** Qui a écrit une règle, et dans quelle couche. */
function authorWords(rule: PageRule, t: Texts): string {
  const a = t.classification.author
  if (rule.author === "taskforce") return a.taskforce
  if (!rule.layer) return a.unknown
  return fillText(a.layer, { who: rule.author ? whoWords(rule.author, t) : a.unknown, layer: rule.layer })
}

/**
 * La première ligne de la rubrique 4 quand rien n'est sorti sous une règle que le dossier nomme : ce que le dossier porte, rien
 * d'autre. Une sortie partie sans règle qu'il porte ; sinon qui a refusé la dernière sortie (une règle, une personne, TaskForce
 * lui-même), que la liste du dessous nomme ; et, sans aucune tentative, aucune cause.
 */
function noExitLine(k: PageClass, t: Texts): Line {
  const c = t.classification
  const tools = c.exitTools as Record<string, string>
  if (k.unruledExits.length > 0) {
    const actions = [...new Set(k.unruledExits.map((exit) => (exit.tool && tools[exit.tool]) || fillText(c.exitOther, { tool: exit.tool ?? "?" })))]
    return { text: fillText(c.exitsUnruled, {
      actions: actions.map((action, i) => (i === 0 ? action : action.charAt(0).toLowerCase() + action.slice(1))).join(" and ") }) }
  }
  const refused = k.refusals.filter((r) => r.what === null && (r.tool === "git push" || r.tool === "gh pr create")).at(-1)
  if (!refused) return { text: c.noExitNone }
  return { text: refused.by === "rule" ? c.noExit : refused.by === "person" ? c.noExitPerson : c.noExitTaskForce }
}

function classification(page: VerificationPage, t: Texts): Line[] {
  const k = page.classOf
  const c = t.classification
  // Sous quelle règle, dès la première ligne : celles qui ont jugé la sortie du changement, puis l'avertissement de R210
  // (R161 N2 du second tour de #552).
  const exitRules = [...new Map(k.exits.map((exit) => [exit.rule.id, exit.rule])).values()]
  const heaviestExit = exitRules.reduce<string | null>((top, rule) => (rule.class && (!top || CLASS_ORDER.indexOf(rule.class) > CLASS_ORDER.indexOf(top)) ? rule.class : top), null)
  const quotedRules = exitRules.map((rule) => `“${rule.reason ?? rule.id}”`)
  const ruleList = quotedRules.length <= 1 ? quotedRules.join("") : `${quotedRules.slice(0, -1).join(", ")} and ${quotedRules.at(-1) ?? ""}`
  // La ligne dit déjà que le changement est sorti de la copie : sa classe ne le redit pas (R161 O4 du troisième tour).
  const floor = exitRules.length === 0 ? k.floorExits : []
  const tools = c.exitTools as Record<string, string>
  // Les sorties qu'une même règle du socle a demandées, et qu'une personne a accordées : sur une ligne, la règle par sa phrase,
  // citée une fois, sans classe.
  const byFloorRule = new Map<string, string[]>()
  for (const exit of floor) {
    const action = (exit.tool && tools[exit.tool]) || fillText(c.exitOther, { tool: exit.tool ?? "?" })
    const actions = byFloorRule.get(exit.ruleId) ?? []
    if (!actions.includes(action)) byFloorRule.set(exit.ruleId, [...actions, action])
  }
  const [firstFloor, ...moreFloor] = [...byFloorRule].map(([ruleId, actions]): Line => ({ text: fillText(c.floorExits, {
    actions: actions.map((action, i) => (i === 0 ? action : action.charAt(0).toLowerCase() + action.slice(1))).join(" and "),
    reason: (floorWords(ruleId, t) ?? ruleId).replace(/\.$/, "") }) }))
  const lines: Line[] = [exitRules.length === 0 ? (firstFloor ?? noExitLine(k, t))
    : { text: fillText(exitRules.length === 1 ? c.exitsFirstOne : c.exitsFirst, { rules: ruleList,
      class: heaviestExit ? c.exitClasses[heaviestExit as keyof typeof c.exitClasses] : "?" }) }, { text: c.notComputed, tone: "muted" },
    ...moreFloor]
  for (const exit of k.exits) {
    const action = (exit.tool && tools[exit.tool]) || fillText(c.exitOther, { tool: exit.tool ?? "?" })
    lines.push({ text: fillText(c.exit, { action, reason: exit.rule.reason ?? exit.rule.id,
      class: exit.rule.class ? c.classes[exit.rule.class] : "?" }) })
    lines.push({ text: fillText(c.exitWho, { id: exit.rule.id, version: exit.rule.version ?? "?", author: authorWords(exit.rule, t) }), tone: "muted" })
  }
  // Une sortie accordée sous une règle du socle, sans classe, pèse plus qu'une action restée dans la copie.
  const exitFloor = k.floorExits[0]
  if (exitFloor && (!k.heaviest || CLASS_ORDER.indexOf(k.heaviest.class) < CLASS_ORDER.indexOf("reversible-exit"))) {
    lines.push({ text: fillText(c.heaviestFloor, { action: ruleUseWords({ tool: exitFloor.tool, what: null, seq: exitFloor.seq, by: "taskforce" }, t) }) })
  } else if (k.heaviest) {
    const h = k.heaviest
    // Les mots des décisions, jamais « WebSearch » (R161 N10), et l'objet cité comme celui de l'agent (v-f) ; une action de
    // TaskForce lui-même, par ce qu'elle est.
    const action = ruleUseWords(h, t)
    lines.push({ text: fillText(c.heaviest, { action, reason: h.rule.reason ?? h.rule.id, id: h.rule.id, class: c.classes[h.class] }) })
    if (h.rule.owner) lines.push({ text: fillText(c.owner, { owner: whoWords(h.rule.owner, t) }), tone: "muted" })
  }
  if (k.judged > 0) lines.push({ text: fillText(k.judged === 1 ? c.countsOne : c.counts, { judged: k.judged, asked: k.asked, refused: k.refused }) })
  else lines.push({ text: c.noDecision, tone: "warn" })
  // Les refus d'une personne, comptés à part : la liste qui suit nomme ceux des règles et les siens (relecture des écrans).
  if (k.refusedByPerson > 0) {
    lines.push({ text: k.refusedByPerson === 1 ? c.refusedByPeopleOne : fillText(c.refusedByPeople, { count: k.refusedByPerson }) })
  }
  lines.push(...refusalLines(page, t))
  if (k.version !== null || k.digest) lines.push({ text: fillText(c.bundle, { version: k.version ?? "?", digest: short(k.digest) }), tone: "muted" })
  if (!k.rulesKnown) lines.push({ text: c.noRules, tone: "warn" })
  lines.push({ text: c.final, tone: "muted" })
  return lines
}

/**
 * 4. Chaque action refusée, seule sur sa ligne : ce que l'agent voulait faire, dans ses mots et marqué comme tel, puis ce
 * qui l'a refusée, dans les mots de TaskForce. Une action de TaskForce lui-même se dit par ce qu'elle est. Au-delà de
 * {@link REFUSALS_SHOWN}, la liste se replie, avec son nombre.
 */
function refusalLines(page: VerificationPage, t: Texts): Line[] {
  const c = t.classification
  const refusals = page.classOf.refusals
  if (refusals.length === 0) return []
  const item = (r: PageRefusal): Line => {
    const note = r.by === "person" ? fillText(c.refusedByPerson, { seq: r.seq, who: r.who ? whoWords(r.who, t) : c.aPerson })
      : r.by === "tooLong" ? fillText(c.refusedTooLong, { seq: r.seq })
      : r.by === "gitSettings" ? fillText(c.refusedGitSettings, { seq: r.seq })
      : r.by === "taskforce" ? (r.why === null ? fillText(c.refusedByTaskForceNoWhy, { seq: r.seq })
        : fillText(c.refusedByTaskForce, { seq: r.seq, why: namedPlainly(cutText(r.why)).replace(/\.$/, "") }))
      : fillText(c.refusedByRule, { seq: r.seq, reason: (r.rule?.reason ?? floorWords(r.ruleId, t) ?? r.ruleId ?? "?").replace(/\.$/, "") })
    if (r.what === WITHHELD_TEXT) return { text: `${c.refusedWithheld}: ${note}.`, tone: "muted" }
    if (r.what === null) {
      const action = r.tool !== null && TASKFORCE_TOOLS.has(r.tool)
        ? ruleUseWords({ tool: r.tool, what: null, seq: r.seq, by: "taskforce" }, t) : t.decisions.actions.unknown
      return { text: `${upperFirst(action)}: ${note}.`, tone: "muted" }
    }
    return agentText(r.what, t, note)
  }
  const listOf = (items: readonly Line[]): NonNullable<Line["list"]> => items.length > REFUSALS_SHOWN
    ? { lines: items, fold: 0, show: fillText(c.showRefusals, { count: items.length }), hide: c.hideRefusals }
    : { lines: items, fold: items.length, show: "" }
  // Une action de TaskForce lui-même (la poussée, la pull request) n'est pas dans les mots de l'agent : elle se nomme à part.
  const ours = refusals.filter((r) => r.what === null && r.tool !== null && TASKFORCE_TOOLS.has(r.tool)).map(item)
  const theirs = refusals.filter((r) => !(r.what === null && r.tool !== null && TASKFORCE_TOOLS.has(r.tool))).map(item)
  return [
    ...(theirs.length > 0 ? [{ text: c.refusals, list: listOf(theirs) }, ...codesLine(theirs, t)] : []),
    ...(ours.length > 0 ? [{ text: c.refusalsOurs, list: listOf(ours) }] : []),
  ]
}

/**
 * Entre les mots de l'agent et la note de TaskForce sur eux, ce qu'un lecteur d'écran seul lit (à l'écran et dans la page
 * téléchargée) : une pause, pour qu'ils ne se lisent pas d'un trait. De la ponctuation, aucun mot.
 */
export const NOTE_APART = ". "

/** Les actions refusées qu'une rubrique montre sans les replier. */
const REFUSALS_SHOWN = 5

function checks(page: VerificationPage, t: Texts): Line[] {
  // Des tests qui ne comptent pas comme une vérification : la rubrique dit quand même s'ils sont passés.
  const u = page.uncountedTests
  const uncounted: Line[] = u ? [{ text: fillText(t.checks.uncounted, { command: u.label, result: u.result === "passed" ? t.checks.passed : t.checks.failed }),
    tone: u.result === "passed" ? undefined : "warn" }] : []
  // Les tests ont tourné sur le travail de l'agent, puis la branche a bougé : la page le dit, sans dire la copie testée.
  const moved: Line[] = page.testedBeforeMove === null ? [] : [{ text: fillText(t.checks.beforeMove, { seq: page.testedBeforeMove }), tone: "warn" }]
  if (page.checks.length === 0) return [...uncounted, ...moved, { text: page.running ? t.checks.noneYet : t.checks.none, tone: "warn" }]
  const lines: Line[] = [...uncounted]
  for (const check of page.checks) {
    if (check.what === "tests") {
      lines.push({ text: fillText(t.checks.tests, { command: check.label, result: check.result === "passed" ? t.checks.passed : t.checks.failed }),
        tone: check.result === "passed" ? undefined : "warn" })
      if (check.passedCount !== null && check.total !== null) {
        lines.push({ text: fillText(t.checks.counts, { passed: check.passedCount, total: check.total }), tone: "muted" })
      }
      lines.push({ text: t.checks.byRunner, tone: "muted" })
      if (check.proof) lines.push({ text: fillText(t.checks.proof, { digest: short(check.proof) }), tone: "muted" })
      // Ce que TaskForce a regardé : une liste, jamais « les tests sont les mêmes » (second tour de #551, L-b). Chaque nom seul,
      // marqué comme ceux de la branche, comme en rubrique 2.
      if (check.definitions.length > 0) lines.push(...namesLines(t.checks.definitions, "muted", check.definitions, t))
      lines.push(...moved)
    } else {
      lines.push({ text: check.total === 1 ? t.checks.rulesOne : fillText(t.checks.rules, { total: check.total ?? 0 }) })
      lines.push({ text: t.checks.byRules, tone: "muted" })
    }
  }
  return lines
}

/** Une phrase de TaskForce, puis les noms qu'elle désigne, chacun seul ({@link agentText}), et les codes de leurs caractères. */
function namesLines(text: string, tone: Line["tone"], names: readonly string[], t: Texts): Line[] {
  const lines = names.map((name) => agentText(name, t))
  return [{ text, ...(tone ? { tone } : {}), list: { lines, fold: FOLD, show: fillText(t.showAllFiles, { count: lines.length }) } }, ...codesLine(lines, t)]
}

function quoted(items: readonly string[]): string {
  return items.map((item) => `“${item}”`).join("; ")
}

function notCheckedLines(item: NotChecked, t: Texts): Line[] {
  // La branche a changé ce qui définit ses tests : la phrase, puis les noms, chacun seul (rubrique 2).
  if (item.kind === "testsOwnDefinition" && !item.paths.includes(CHANGES_UNREAD)) {
    const files = item.paths.filter((path) => path !== TEST_SETTING)
    if (files.length > 0) {
      const n = t.notChecked
      return namesLines(files.length < item.paths.length ? n.testsOwnDefinitionAndCommand : n.testsOwnDefinition, "warn", files, t)
    }
  }
  return [notCheckedLine(item, t)]
}

function notCheckedLine(item: NotChecked, t: Texts): Line {
  const n = t.notChecked
  switch (item.kind) {
    case "noTests": return { text: n.noTests, tone: "warn" }
    // La raison, telle que le runner l'a rapportée, citée comme la sienne (v-f).
    case "testsNotRun": return { text: item.why ? fillText(n.testsNotRun, { why: item.why }) : n.testsNotRunNoWhy, tone: "warn" }
    case "testsFailed": return { text: n.testsFailed, tone: "warn" }
    case "testsOwnDefinition": {
      // La commande de test du projet, dans TaskForce, n'est pas un fichier de la branche (second tour de #551, L-b).
      // Le runner n'a pas pu lire ce que la branche change : il ne dit pas que rien n'a changé.
      if (item.paths.includes(CHANGES_UNREAD)) {
        return { text: item.paths.includes(TEST_SETTING) ? n.testsChangesUnreadAndCommand : n.testsChangesUnread, tone: "warn" }
      }
      // Les noms, quand il y en a, viennent seuls ({@link notCheckedLines}) : ici, la commande de test seule a changé.
      return { text: n.testCommandChanged, tone: "warn" }
    }
    case "noCode": return { text: n.noCode }
    case "noTestRecord": return { text: n.noTestRecord, tone: "warn" }
    case "noTestYet": return { text: n.noTestYet, tone: "warn" }
    case "testsStale": return { text: n.testsStale, tone: "warn" }
    case "declaredByAgent": return { text: fillText(n.declaredByAgent, { items: quoted(item.items) }), tone: "warn" }
    case "doneUnattributed": return { text: fillText(n.doneUnattributed, { items: quoted(item.items) }), tone: "warn" }
    case "openItems": return { text: fillText(n.openItems, { items: quoted(item.items) }), tone: "warn" }
    case "summary": return { text: n.summary }
    case "noReviewer": return { text: n.noReviewer }
    case "ciNotRead": return { text: n.ciNotRead }
    case "webContent": return { text: n.webContent }
    case "nothingChecked": return { text: n.nothingChecked, tone: "warn" }
  }
}

/** Ce qu'un accord a accordé, avec son objet d'abord (R161 F3) : la recherche, la commande telle que l'agent l'a écrite. */
function actionWords(d: PageDecision, t: Texts): string {
  // Une demande de TaskForce lui-même (les tests, la poussée) : ses mots sont ceux du runner, jamais ceux de l'agent.
  if (d.askedBy === "runner") return d.action ? fillText(t.decisions.actions.taskforce, { what: d.action }) : t.decisions.actions.taskforceUnknown
  return actionOf(d.tool, d.action, t)
}

/** Une action que TaskForce fait lui-même, par le runner : la poussée, la pull request, le départ de la mission. */
function ruleUseWords(use: Omit<PageRuleUse, "rule">, t: Texts): string {
  if (use.by === "agent") return actionOf(use.tool, use.what, t)
  const ours = t.classification.taskforceActions as Record<string, string>
  return (use.tool && ours[use.tool]) || t.classification.taskforceOther
}

/**
 * Une action en mots, jamais par le nom d'un outil (R161 N10), et l'objet qu'en dit l'agent toujours cité comme le sien :
 * la recherche, la page lue, le fichier écrit ou changé, la commande (R159 de #552, second tour, v-f).
 */
function actionOf(rawTool: string | null, what: string | null, t: Texts): string {
  const a = t.decisions.actions as Record<string, string>
  if (!what) return t.decisions.actions.unknown
  const tool = rawTool === "MultiEdit" ? "Edit" : rawTool
  return fillText((tool && a[tool]) || a.other, { what })
}

function decisionWords(d: PageDecision, t: Texts): string {
  const who = whoWords(d.who, t)
  if (d.kind === "expired") return fillText(t.decisions.expired, { action: actionWords(d, t) })
  if (d.kind === "tooLong") {
    // Par son début, avec ce que le dossier en garde : la phrase qui compte, refusée sans que personne ne soit sollicité, ne
    // se perd pas dans la citation (R161 O5 du troisième tour de #552).
    // Un de ses faits dépassait ce que le dossier garde, ou l'action entière ce qu'une demande montre (cap:approval-length).
    const whole = d.ruleId === TOO_LONG_TO_SHOW
    const kept = Array.from(d.action ?? "")
    const max = (whole ? SHOWN_WHOLE : MAX_FACT).toLocaleString("en-US")
    if (kept.length <= QUOTE) return fillText(whole ? t.decisions.tooLongWhole : t.decisions.tooLong, { action: actionWords(d, t), max })
    return fillText(whole ? t.decisions.tooLongWholeCut : t.decisions.tooLongCut,
      { action: actionWords({ ...d, action: kept.slice(0, QUOTE).join("") }, t), kept: kept.length, max })
  }
  if (d.kind === "gitSettings") return fillText(t.decisions.gitSettings, { action: actionWords(d, t) })
  if (d.kind === "erased") return fillText(t.decisions.erased, { what: kindWords(d.erased, t), who })
  if (d.kind === "gesture") {
    const gestures = t.decisions.gestures as Record<string, string>
    return fillText(gestures[d.decision] ?? d.decision, { who: d.decision === "MERGE" && d.who?.kind !== "named" ? t.people.github : who })
  }
  const approvals = t.decisions.approval as Record<string, string>
  return fillText(approvals[d.decision] ?? d.decision, { who, action: actionWords(d, t) })
}

function decisions(page: VerificationPage, t: Texts): Line[] {
  const lines: Line[] = []
  const where = t.decisions.where as Record<string, string>
  for (const d of page.decisions) {
    lines.push({ text: fillText(t.decisions.at, { what: upperFirst(decisionWords(d, t)), date: when(d.at), where: where[d.where] ?? "" }) })
    if (d.kind === "approval" || d.kind === "signature" || d.kind === "expired") {
      const floor = floorWords(d.ruleId, t)
      if (d.rule?.reason) lines.push({ text: fillText(t.decisions.rule, { reason: d.rule.reason, id: d.rule.id }), tone: "muted" })
      else if (floor) lines.push({ text: fillText(t.decisions.ruleFloor, { reason: floor }), tone: "muted" })
      else if (d.ruleId) lines.push({ text: fillText(t.decisions.ruleId, { id: d.ruleId }), tone: "muted" })
      if (d.input) lines.push({ text: fillText(t.decisions.exact, { input: short(d.input) }), tone: "muted" })
      if (d.written) lines.push({ text: fillText(t.decisions.written, { written: short(d.written) }), tone: "muted" })
      const scopes = t.decisions.scope as Record<string, string>
      // Un oui aux tests du projet : ce que le runner en a fait sur le poste, quand le dossier le dit ; jamais « pour cette
      // action seulement », que la carte ne promettait pas.
      if (d.askedBy === "runner" && d.tool === PROJECT_TESTS) {
        const yes = page.testsYes
        if (yes && yes.decisionSeq === d.seq && yes.kept !== null) {
          lines.push({ text: yes.kept ? t.decisions.testsKept : t.decisions.testsNotKept, tone: yes.kept ? "muted" : "warn" })
        }
      } else if (d.choice === "PUSH_AND_OPEN") {
        // La personne a accordé la poussée et la pull request qu'elle ouvre, telles que la carte les montrait.
        lines.push({ text: t.decisions.pushAndOpen, tone: "muted" })
      } else if (d.scope && scopes[d.scope]) lines.push({ text: scopes[d.scope], tone: "muted" })
    }
    // Un refus du runner dit lui-même pourquoi ; une demande échue n'a pas de raison.
    if (d.kind !== "expired" && d.kind !== "tooLong" && d.kind !== "gitSettings") {
      lines.push(d.reason ? { text: fillText(t.decisions.reason, { reason: d.reason }), tone: "muted" } : { text: t.decisions.noReason, tone: "muted" })
    }
  }
  const none = noDecision(page, t)
  lines.unshift(page.end ? { text: fillText(t.decisions.final, { decision: decisionWords(page.end, t) }) }
    : page.running || none === t.summary.undecided ? { text: t.decisions.undecided, tone: page.running ? "muted" : "warn" }
    : { text: none, tone: "muted" })
  if (page.decisions.every((d) => d.kind !== "approval" && d.kind !== "signature" && d.kind !== "expired")) {
    lines.splice(1, 0, { text: t.decisions.none, tone: "muted" })
  }
  const yes = page.testsYes
  if (yes?.earlier) {
    lines.push({ text: earlierWords(yes.earlier, t), tone: "muted" })
    // Le dossier contredit ce oui plus ancien : la page le dit, sans trancher.
    if (yes.disagrees) {
      lines.push({ text: yes.disagrees.asked !== null ? fillText(t.decisions.earlierAsked, { seq: yes.disagrees.asked }) : t.decisions.earlierSame,
        tone: "warn" })
    }
  }
  return lines
}

/**
 * Les tests ont tourné sous un oui gardé plus tôt sur le poste de l'agent : d'où il vient, tel que TaskForce le rapporte (la
 * clé de la tâche, la mission, la date), et que le dossier de cette mission dit qui l'a donné ; ou qu'il ne le sait pas, pour
 * un oui gardé avant qu'il ne le note.
 */
function earlierWords(earlier: NonNullable<NonNullable<VerificationPage["testsYes"]>["earlier"]>, t: Texts): string {
  const w = t.decisions
  const parts = [
    earlier.run !== null && earlier.issue !== null ? fillText(w.earlierRunOf, { run: earlier.run, issue: earlier.issue })
      : earlier.run !== null ? fillText(w.earlierRun, { run: earlier.run })
      : earlier.issue !== null ? fillText(w.earlierIssue, { issue: earlier.issue }) : null,
    earlier.at !== null ? fillText(w.earlierAt, { date: when(earlier.at) }) : null,
  ].filter((part): part is string => part !== null)
  if (parts.length === 0) return w.testsEarlierUnknown
  const origin = fillText(w.testsEarlier, { origin: parts.join(", ") })
  return earlier.run !== null ? `${origin} ${w.earlierWho}` : origin
}

function model(page: VerificationPage, t: Texts): Line[] {
  const m = page.model
  const lines: Line[] = []
  const agents = t.agents as Record<string, string>
  const agent = m.agent ? (agents[m.agent] ?? m.agent) : null
  if (!m.known || !m.model) lines.push({ text: page.older ? t.older : t.model.unknown, tone: "warn" })
  else lines.push({ text: fillText(t.model.ran, { model: m.model }) })
  if (!agent) lines.push({ text: t.model.agentUnknown, tone: "warn" })
  else lines.push({ text: m.agentVersion ? fillText(t.model.agent, { agent, version: m.agentVersion }) : fillText(t.model.agentNoVersion, { agent }) })
  if (m.chosen) lines.push({ text: fillText(t.model.chosen, { model: m.chosen }), tone: "muted" })
  if (m.configured) lines.push({ text: fillText(t.model.configured, { model: m.configured }), tone: "muted" })
  if (m.served.length > 0) lines.push({ text: fillText(t.model.served, { models: m.served.join(", ") }), tone: "muted" })
  if (m.known && m.model) {
    const providers = t.providers as Record<string, string>
    const provider = m.provider ? providers[m.provider] : undefined
    lines.push({ text: provider ? fillText(t.model.provider, { provider }) : m.provider === "another-endpoint" ? t.model.providerOther : t.model.providerUnknown })
    // D'où le runner tient le fournisseur : ce que l'agent a chargé au lancement (second tour de #551, L-c).
    if (m.provider && m.providerFrom === "launch-configuration") lines.push({ text: t.model.providerFrom, tone: "muted" })
    lines.push({ text: m.fingerprint ? fillText(t.model.fingerprint, { fingerprint: m.fingerprint }) : t.model.noFingerprint, tone: "muted" })
  }
  if (m.session) lines.push({ text: fillText(t.model.session, { digest: short(m.session.sha256) }), tone: "muted" })
  return lines
}

/**
 * Pourquoi un témoin manque, en mots pour qui lit la page. La raison que le serveur écrit au dossier est le message qu'il
 * donnait à qui agissait dans l'app, consigne comprise (« Try again in a moment », « reconnect GitHub in Settings ») : la
 * page n'en garde que la cause, un mot pour celles qu'elle connaît, sinon la première proposition (R161 O2 du troisième tour
 * de #552).
 */
function witnessCause(reason: string | null, t: Texts): string {
  // La cause que lit aussi le vérificateur ; « no reason given » quand il n'en reste rien, jamais « {pr}: . » (G8).
  const cause = causeOf(reason)
  return cause.kind === "said" ? cause.text : t.record.witnessCauses[cause.kind]
}

function record(page: VerificationPage, t: Texts, context: WordsContext): Line[] {
  const r = page.record
  const rec = t.record
  const lines: Line[] = [{ text: fillText(rec.head, { events: r.events, root: short(r.root) }) }]
  for (const gap of r.gaps) {
    lines.push({ text: gap.to === null ? fillText(rec.gapLost, { from: gap.from, noted: gap.noted })
      : fillText(gap.from === gap.to ? rec.gapOne : rec.gap, { from: gap.from, to: gap.to, noted: gap.noted }), tone: "warn" })
  }
  // Le plafond : ce que le dossier n'a plus gardé ensuite (N2).
  if (r.cap) lines.push({ text: fillText(rec.cap, { seq: r.cap.seq, max: r.cap.max.toLocaleString("en-US") }), tone: "warn" })
  // Ce que le runner rapporte, en détail : le verdict n'en garde qu'une ligne (R161 N8).
  if (r.runnerFacts) lines.push({ text: rec.runnerFacts, tone: "warn" })
  // La purge d'un compte qu'une chaîne d'avant la 1.18 nomme par son courriel : ce qui reste, et pourquoi (N4).
  for (const erasure of r.legacyErasures) {
    lines.push({ text: fillText(rec.legacyErased, { date: when(erasure.at), events: erasure.events.join(", ") || "?" }), tone: "muted" })
  }
  // Le sceau tel que la page l'a vérifié, jamais l'enveloppe telle qu'elle se lit (R159 de #552, second tour, V2).
  const s = page.check?.details?.seal ?? null
  const sealHolds = s !== null && (s.state === "trusted" || s.state === "self") && s.seq !== null
  if (r.seal && !page.check?.details) {
    lines.push({ text: rec.sealUnchecked, tone: "warn" })
  } else if (s && s.state === "broken") {
    lines.push({ text: rec.sealBroken, tone: "warn" })
  } else if (s && sealHolds) {
    const custody = s.custody === "separate-machine" ? "separate-machine" : "same-machine"
    // La garde de la clé d'abord : « scellé » n'est pas une garantie quand l'agent pouvait lire la clé (R161 M5). Le détail
    // ici, une ligne au verdict ; hors de l'app de bureau, « peut-être » (R161 N8).
    lines.push({ text: custody === "same-machine" && !context.desktop ? rec.custodyMaybe : rec.custody[custody],
      tone: custody === "same-machine" ? "warn" : "muted" })
    lines.push({ text: fillText(s.late ? rec.sealedLate : rec.sealedAt, { seq: s.seq ?? "?", date: when(s.sealedAt), key: short(s.keyId) }),
      tone: s.late ? "warn" : "muted" })
    if (s.kept === false) lines.push({ text: rec.notKept, tone: "warn" })
  }
  // Les événements d'après le dernier sceau, que la page n'utilise pas : seule cette réserve les nomme, sans alerte (R159 de
  // #552, huitième tour, U2). Jamais « 26 à 24 » d'un sceau qui nomme un événement disparu : la page n'a rien coupé alors.
  if (r.unused) lines.push({ text: fillText(rec.notAll, { from: r.unused.from, to: r.unused.to }), tone: "warn" })
  // La première note qui ne tient pas, qui nomme un événement d'avant la fin, ou, écrite, dont le lien mène ailleurs, quelle
  // qu'elle soit : des notes écrites qui s'accordent ne lèvent rien, mais chacune doit tenir (R159 de #552, relecture du
  // neuvième tour, B) ; toute note qui porte une tête la confronte à la chaîne (dixième tour, faible 3).
  const failing = page.check?.details?.witnesses.find((w) => !w.holds || !w.ended || (w.written && !w.leads))
  if (r.witness?.written && r.witness.holds === null) {
    // La page n'a pas pu le comparer : jamais montré comme s'il tenait (R159 de #552, second tour, V1).
    lines.push({ text: fillText(rec.witnessUnchecked, { seq: r.witness.seq ?? "?", root: short(r.witness.root) }), tone: "warn" })
  } else if (failing && !failing.holds) {
    // Il ne tient pas : jamais montré comme s'il tenait (V1).
    lines.push({ text: fillText(rec.witnessBroken, { seq: failing.at ?? "?", root: short(failing.root) }), tone: "warn" })
  } else if (failing) {
    // Son lien mène hors de la pull request de la mission : la page ne le montre ni ne le lie (R159 de #552, cinquième
    // tour, Z1) ; l'alerte le dit en tête. Une tête d'avant la fin de la mission le dit, sa vraie cause (huitième tour, G3).
    lines.push({ text: failing.ended ? rec.witnessElsewhere : fillText(rec.witnessBeforeEnd, { seq: failing.at ?? "?" }), tone: "warn" })
  } else if (r.witness?.written) {
    // Chaque tête que nomment les notes du témoin, reprises comprises : le commentaire montre l'une d'elles ; avec une seule, les
    // mots ne changent pas (R159 de #552, relecture du neuvième tour, C).
    const seq = r.expected.length > 0 ? r.expected.map((h) => h.seq).join(rec.headsOr) : "?"
    // La pull request de la ligne 1, jamais l'adresse du commentaire que donne la note : elle peut viser n'importe quel
    // commentaire de la pull request, un sosie qu'y poste n'importe quel compte (R159 de #552, relecture du sixième tour, A1).
    // Le lien de la note mène à cette pull request (linkOk), qui est donc là.
    const pr = r.anchor ?? ""
    lines.push({ text: fillText(rec.witness, { seq, pr }), ...(linkable(pr) ? { link: pr } : {}) })
    // Ce que le dossier dit du commentaire, jamais ce que le commentaire dit : la page ne le lit pas, et la note du témoin est
    // dans le dossier, que qui le réécrit réécrit aussi (R159 de #552, quatrième tour, Y1). L'empreinte que la chaîne donne
    // à cet événement, jamais celle de la note, et la clé, entières : la consigne, plus bas, dit de les comparer caractère
    // par caractère à celles que montre le commentaire (N6), et rien d'autre ne le dit (cinquième tour).
    const heads = r.expected.length > 0 ? headsText(r.expected, t) : "?"
    // Sous l'alerte d'une note de trop (c-a), sa clé ne se redit pas (relecture du septième tour, remarque).
    const key = page.check?.details?.witnessOrder == null ? r.witness.key : null
    lines.push({ text: key ? fillText(rec.witnessSays, { key, heads }) : fillText(rec.witnessSaysDigest, { heads }) })
    // Comparée à celle du sceau avant d'en rien dire (X1) : une autre est une réserve.
    const anchor = keyAnchor(page.check?.details)
    if (anchor.kind === "differ") lines.push({ text: fillText(rec.otherKey, { key: anchor.seal, seq: anchor.seq ?? "?" }), tone: "warn" })
    // Ce que le commentaire lie, et pourquoi il ne lie pas cette page (R159 B2 et M1 de #551, R161 B4), comme le dit la note
    // du témoin, après la tête : ce que dit le dossier, jamais un fait du commentaire (R159 de #552, cinquième tour, z-a).
    const leftOut = rec.pageLeftOut as Record<string, string>
    if (r.witness.pageLinked === true) lines.push({ text: rec.pageLinked, tone: "muted" })
    else if (r.witness.pageLinked === false) {
      const why = r.witness.pageLeftOut ?? ""
      lines.push({ text: leftOut[why] ?? (why.endsWith("-repository") ? leftOut.repository : leftOut.other), tone: "muted" })
    }
    // Ce que le témoin couvre : jusqu'à la plus petite de ces têtes, par prudence ; un faussaire qui garderait la chaîne intacte
    // jusqu'à elle ne change rien de ce qu'elle ancre (relecture du neuvième tour, C).
    const first = r.expected[0]?.seq ?? r.witness.seq
    if (first !== null && first < r.events) lines.push({ text: fillText(rec.witnessLater, { seq: first }), tone: "muted" })
  } else if (r.witness?.headless) {
    // Sur une pull request, sans sa tête : l'alerte le dit en tête ; ni fenêtre de reprise, ni cause (neuvième tour, B1-bis).
    lines.push({ text: rec.witnessHeadless, tone: "warn" })
  } else if (r.witness) {
    // Où en est un témoin que GitHub a empêché : repris jusqu'au septième jour après la fin, ou abandonné (troisième tour de
    // #551, c-d). De sa raison, seulement la cause (R161 O2 du troisième tour de #552).
    const reason = witnessCause(r.witness.reason, t)
    const past = retryPast(page)
    // Une note après la tête, que seul le sceau couvre : ce que dit le dossier, jamais un fait de GitHub. Sans conclure : sans
    // note écrite, rien dans la pull request ne l'ancre (R159 de #552, relecture du dixième tour, le bloquant).
    const pr = r.anchor
    if (!pr) lines.push({ text: fillText(rec.noWitness, { reason }), tone: "warn" })
    else {
      lines.push({ text: r.witness.retrying ? fillText(past ? rec.witnessRetryingPast : rec.witnessRetrying, { reason, until: when(r.witness.until), pr })
        : r.witness.abandoned ? fillText(rec.witnessAbandoned, { date: when(r.witness.notedAt), pr })
        : fillText(rec.notWritten, { reason, pr }), link: pr, tone: "warn" })
    }
  } else if (page.running) {
    lines.push({ text: rec.noWitnessYet, tone: "warn" })
  } else {
    // Pas de note : le dossier ne nomme aucun commentaire (le bloquant du dixième tour).
    lines.push(r.anchor ? { text: rec.noWitnessNote, tone: "warn" } : { text: rec.noPullRequest, tone: "warn" })
  }
  // Rien hors de cette TaskForce n'ancre le dossier : la page ne conclut pas, et le dit ici aussi, sauf sous une alerte.
  if (unanchored(page) && page.check?.details && alertLines(verdictLines(page, t, context)).length === 0) {
    lines.push({ text: rec.unanchored, tone: "warn" })
  }
  // La consigne de vérification, la même que dans la page exportée (cinquième tour). Ici, à l'écran seulement : elle parle du
  // bouton du haut, et la page exportée dit comment sortir le dossier du fichier (R161 N5, v-e).
  for (const step of verifySteps(page, t, context, "screen")) lines.push({ ...step, screenOnly: true })
  return lines
}

/** Les rubriques de la page, dans l'ordre de R212, puis ce que vaut le dossier. */
export function verificationSections(page: VerificationPage, t: Texts, context: WordsContext): Section[] {
  const notChecked: Line[] = page.notChecked.length === 0 ? [{ text: t.notChecked.none, tone: "muted" }]
    : page.notChecked.flatMap((item) => notCheckedLines(item, t))
  const sections: Section[] = [
    { id: "request", title: t.sections.request, lines: request(page, t) },
    { id: "read", title: t.sections.read, lines: reading(page, t) },
    { id: "changed", title: t.sections.changed, lines: changed(page, t) },
    { id: "classification", title: t.sections.classification, lines: classification(page, t) },
    { id: "checks", title: t.sections.checks, lines: checks(page, t) },
    { id: "notChecked", title: t.sections.notChecked, lines: notChecked },
    { id: "decisions", title: t.sections.decisions, lines: decisions(page, t) },
    { id: "model", title: t.sections.model, lines: model(page, t) },
    { id: "record", title: t.sections.record, lines: record(page, t, context) },
  ]
  // Une chaîne d'avant la 1.18 : aucun de ses courriels à l'écran ni dans la page exportée (R159, second tour, N4).
  return page.legacy ? sections.map((section) => ({ ...section, lines: hiddenLines(section.lines, t, page.addresses) })) : sections
}

/** Le titre de la page : l'issue et le titre de la demande (R161 F4). */
export function pageTitle(page: VerificationPage, t: Texts): string {
  const issue = page.mission.issue
  if (!issue) return t.title
  const title = page.request.title.state === "text" ? fillText(t.titleOfRequest, { issue, title: page.request.title.text }) : fillText(t.titleOf, { issue })
  return page.legacy ? hideEmails(title, t, page.addresses) : title
}

/**
 * Comment vérifier la page exportée : la consigne de l'écran, mot pour mot, sauf la façon de sortir le dossier du fichier
 * (R159 de #552, cinquième tour). Une chaîne d'avant la 1.18 n'y entre pas, ses courriels avec elle : seul un responsable
 * de l'espace l'exporte en JSON (R159, second tour, N4).
 */
export function exportHowTo(page: VerificationPage, t: Texts, context: WordsContext): Line[] {
  if (page.legacy) return [{ text: fillText(t.export.howToLegacy, { id: page.mission.id ?? context.runId }) }]
  return verifySteps(page, t, context, "export")
}
