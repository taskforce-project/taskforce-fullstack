// ---------------------------------------------------------------------------
// La commande d'une demande d'accord, telle que la personne la lit avant de décider (R133 : le brut à deux clics, rien
// de supprimé) : en entier, repliée après quelques lignes, et chaque caractère qui ne se voit pas à l'écran montré par
// son code, pour que le texte lu soit celui qui part.
// ---------------------------------------------------------------------------

import { encodePunycode, hostWritten, LABEL_DOT, labelsOf, READ_AS_DOT, unicodeHost } from "../utils/site-name"

/** Ce qui se lit avant « Show all » : quelques lignes, et au plus ce nombre de caractères. */
export const FOLD_LINES = 4
export const FOLD_CHARS = 240

/** Un morceau de la commande, à sa place (`at`, en caractères) : du texte tel quel, ou un caractère par son code. */
export type CommandPart =
  | { readonly kind: "text"; readonly at: number; readonly text: string }
  | { readonly kind: "unseen"; readonly at: number; readonly code: string }

/**
 * Les caractères qui ne se voient pas, ou pas pour ce qu'ils sont : les contrôles (sauf le saut de ligne et la
 * tabulation), ceux de mise en forme (sens d'écriture, largeur nulle, étiquettes), les séparateurs autres que l'espace,
 * les remplissages et les sélecteurs de variante.
 */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}͏ᅟᅠ⠀ㅤ︀-️ﾠ\u{E0100}-\u{E01EF}]/u

/**
 * Les lettres d'autres écritures qui se lisent comme des lettres latines (les sosies d'UTS #39) : « gіthub.com » avec un і
 * cyrillique se lit « github.com » (R159 de #567, M2). Écrites par leur code, pour que ce fichier ne trompe personne.
 */
const LOOKALIKES: ReadonlySet<number> = new Set([
  // Cyrillique
  0x0405, 0x0406, 0x0408, 0x0410, 0x0412, 0x0415, 0x041a, 0x041c, 0x041d, 0x041e, 0x0420, 0x0421, 0x0422, 0x0425, 0x04ae,
  0x0430, 0x0433, 0x0435, 0x043e, 0x0440, 0x0441, 0x0443, 0x0445, 0x0455, 0x0456, 0x0458, 0x04af, 0x04bb, 0x04cf, 0x0501,
  0x051b, 0x051d,
  // Cyrillique, aussi net que sa lettre latine, que Chromium tient pour un sosie (R159 de #598, M1)
  0x0461, 0x0475, 0x04bd, 0x050d, 0x0517,
  // Grec
  0x0391, 0x0392, 0x0395, 0x0396, 0x0397, 0x0399, 0x039a, 0x039c, 0x039d, 0x039f, 0x03a1, 0x03a4, 0x03a5, 0x03a7, 0x03b1,
  0x03b3, 0x03b9, 0x03bd, 0x03bf, 0x03c1, 0x03c5, 0x03f2, 0x03f3,
  // Arménien
  0x054d, 0x0555, 0x0566, 0x0570, 0x0578, 0x057d, 0x0581, 0x0585,
  // Latin hors ASCII que NFKC ne ramène pas : i sans point, alpha et g latins, petites capitales
  0x0131, 0x01c0, 0x0251, 0x0261, 0x0269, 0x1d04, 0x1d0f, 0x1d1c, 0x1d20, 0x1d21, 0x1d22, 0xa731,
])

/** Une lettre de la liste des sosies : d'une autre écriture, ou latine hors ASCII, elle se lit comme une lettre ASCII. */
function twin(char: string): boolean {
  return LOOKALIKES.has(char.codePointAt(0) ?? 0)
}

/**
 * La liste large, par écriture : les lettres dont un mot entier se lit comme un nom latin, celles de Chromium
 * (`kWholeScriptConfusables`, components/url_formatter/spoof_checks/idn_spoof_checker.cc), et les domaines de premier
 * niveau où l'écriture est chez elle, ceux de Chromium et ceux de son pays. Un domaine qui s'écrit dans l'écriture est
 * aussi chez elle (`xn--p1ai` pour la Russie, `xn--qxam` pour la Grèce), comme dans Chromium (R159 de #598, M1).
 */
const WHOLE_SCRIPT: readonly { readonly script: RegExp; readonly letters: ReadonlySet<number>; readonly home: readonly string[] }[] = [
  {
    script: /\p{Script=Cyrillic}/u,
    letters: new Set([0x0430, 0x0433, 0x0435, 0x043a, 0x043c, 0x043e, 0x043f, 0x0440, 0x0441, 0x0442, 0x0443, 0x0445, 0x044a,
      0x044b, 0x044c, 0x044e, 0x0455, 0x0456, 0x0458, 0x045f, 0x0461, 0x0475, 0x04bb, 0x04bd, 0x04cf, 0x0501, 0x050d, 0x0517,
      0x051b, 0x051d]),
    home: ["bg", "by", "kz", "mk", "rs", "ru", "su", "ua", "uz"],
  },
  {
    script: /\p{Script=Greek}/u,
    letters: new Set([0x03b1, 0x03b7, 0x03b9, 0x03ba, 0x03bd, 0x03bf, 0x03c1, 0x03c4, 0x03c5, 0x03c9]),
    home: ["cy", "gr"],
  },
  {
    script: /\p{Script=Armenian}/u,
    letters: new Set([0x0559, 0x0561, 0x0563, 0x0566, 0x0567, 0x056c, 0x0570, 0x0575, 0x0578, 0x057d, 0x0582, 0x0585]),
    home: ["am"],
  },
]

/** Une lettre de la liste large : un sosie, ou une lettre qui, avec d'autres de son écriture, écrit un nom latin. */
function wideTwin(char: string): boolean {
  const code = char.toLowerCase().codePointAt(0) ?? 0
  return twin(char) || WHOLE_SCRIPT.some((entry) => entry.letters.has(code))
}

/**
 * Une forme de compatibilité (pleine chasse, lettre mathématique, `ℓ`) que NFKC ramène à une lettre ou un chiffre ASCII :
 * aucune langue ne s'écrit ainsi.
 */
function compatible(char: string): boolean {
  return (char.codePointAt(0) ?? 0) > 0x7f && /^[A-Za-z0-9]+$/.test(char.normalize("NFKC"))
}

/**
 * Les écritures que l'UAX #31 recommande pour des identifiants (table 5), avec les signes communs et hérités. Une lettre
 * d'une autre écriture, d'usage limité ou exclue (cherokee, lisu, syllabaires canadiens, tifinagh, osage, copte…), n'a
 * guère sa place dans une commande, et bien des lettres de ces écritures passent pour latines : elle est marquée, sans
 * qu'il faille nommer chaque sosie (R159 de #567, M2, second tour).
 */
const RECOMMENDED = new RegExp(`[${["Common", "Inherited", "Arabic", "Armenian", "Bengali", "Bopomofo", "Cyrillic",
  "Devanagari", "Ethiopic", "Georgian", "Greek", "Gujarati", "Gurmukhi", "Han", "Hangul", "Hebrew", "Hiragana", "Kannada",
  "Katakana", "Khmer", "Lao", "Latin", "Malayalam", "Myanmar", "Oriya", "Sinhala", "Tamil", "Telugu", "Thaana", "Thai",
  "Tibetan"].map((script) => `\\p{Script_Extensions=${script}}`).join("")}]`, "u")
const LETTER = /\p{L}/u
const WORD = /[\p{L}\p{M}\p{N}]/u
const LATIN = /\p{Script_Extensions=Latin}/u
const ASCII_LETTER = /[A-Za-z]/

/** Une lettre d'une écriture que l'UAX #31 ne recommande pas. */
function apart(char: string): boolean {
  return LETTER.test(char) && !RECOMMENDED.test(char)
}

/**
 * Un caractère que l'écran ne montre pas pour ce qu'il est : invisible, forme de compatibilité, lettre d'une écriture à
 * part ; sauf sur le web (voir {@link markedAt}), sosie d'une lettre latine ; et sur le web, un point que le navigateur lit
 * comme un point ({@link READ_AS_DOT}), que personne ne distingue du point à la lecture.
 */
function unseen(char: string, web: boolean): boolean {
  return char !== "\n" && char !== "\t" && char !== " "
    && (UNSEEN.test(char) || compatible(char) || apart(char) || (web ? READ_AS_DOT.test(char) : twin(char)))
}

/**
 * Une lettre qui passe pour une lettre latine : ASCII, sosie, forme de compatibilité, ou d'une écriture à part. `wide` : avec la
 * liste large.
 */
function passesForLatin(char: string, wide: boolean): boolean {
  return !LETTER.test(char) || ASCII_LETTER.test(char) || (wide ? wideTwin(char) : twin(char)) || compatible(char) || apart(char)
}

/** Les points de la fin d'un nom (`exemple.com.`), quels qu'ils soient ({@link LABEL_DOT}). */
const FINAL_DOTS = /[.\u3002\uFF0E\uFF61]+$/u

/**
 * Le domaine de premier niveau d'une adresse, ou d'un nom de site écrit seul, lisible et en minuscules (`xn--p1ai`
 * décodé) ; null pour une recherche, qui n'en a pas. Le nom se coupe sur les points d'un navigateur ({@link labelsOf}).
 */
function tldOf(text: string): string | null {
  const trimmed = text.trim()
  const bare = new RegExp(`^[^\\s/?#@]+${LABEL_DOT.source}[^\\s/?#@]+$`, "u")
  const host = hostWritten(trimmed) ?? (bare.test(trimmed) ? trimmed.replace(/:[0-9]*$/, "") : null)
  const label = host === null ? undefined : labelsOf(host.replace(FINAL_DOTS, "")).at(-1)
  return label ? unicodeHost(label).toLowerCase() : null
}

/**
 * Les domaines de premier niveau qui font d'un mot d'une recherche un nom de site ({@link siteIn}) : les génériques
 * courants, ceux des pays, et ceux que des pays écrivent dans leur écriture (Russie, Bulgarie, Serbie, Ukraine, Biélorussie,
 * Kazakhstan, Macédoine du Nord, Mongolie, Grèce, Union européenne en grec, Arménie), en ASCII.
 */
const KNOWN_TLDS: ReadonlySet<string> = new Set([
  ..."com net org info biz edu gov mil int app dev page blog shop store online site website tech cloud xyz top club live news pro name mobi asia tel travel jobs museum aero coop cat post".split(" "),
  ...("ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ca cc cd cf cg "
    + "ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga gd ge gf gg gh gi "
    + "gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw "
    + "ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng "
    + "ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk sl sm sn "
    + "so sr ss st su sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws "
    + "ye yt za zm zw").split(" "),
  "xn--p1ai", "xn--90ae", "xn--90a3ac", "xn--j1amh", "xn--90ais", "xn--80ao21a", "xn--d1alf", "xn--l1acc", "xn--qxam",
  "xn--qxa6a", "xn--y9a3aq",
])

/** Un domaine de premier niveau de {@link KNOWN_TLDS}, écrit lisible ou en ASCII. */
function knownTld(tld: string): boolean {
  return KNOWN_TLDS.has(/^[\x00-\x7f]*$/.test(tld) ? tld : `xn--${encodePunycode(tld)}`)
}

/**
 * Comment se juge un mot du web : comme un nom de site, avec son domaine (null : il n'en a pas), ou comme un mot cherché.
 * `search` : le mot est dans une recherche, pas dans un texte qui est tout entier une adresse ou un nom de site.
 */
type Scope =
  | { readonly site: true; readonly tld: string | null; readonly search: boolean }
  | { readonly site: false; readonly search: true }
const SEARCHED: Scope = { site: false, search: true }

/**
 * Un mot d'une recherche qui a la forme d'un nom de site : `site:` puis un nom, ou un nom suivi d'un domaine connu
 * (`exemple.com`, `exemple.ru/page`, une adresse entière). Il se juge comme un nom de site, avec son domaine ; null pour un
 * autre mot.
 */
function siteIn(token: string): Scope | null {
  const bare = token.replace(/^[("'\u00ab[{<]+|[)"'\u00bb\]}>.,;!?]+$/gu, "")
  const named = /^site:/i.test(bare)
  const rest = named ? bare.slice("site:".length) : bare
  const host = (hostWritten(rest) ?? /^[^/?#@]*/u.exec(rest)?.[0] ?? "").replace(/:[0-9]*$/, "").replace(FINAL_DOTS, "")
  const labels = labelsOf(host)
  const last = labels.length > 1 ? labels.at(-1) : undefined
  const tld = last ? unicodeHost(last).toLowerCase() : null
  if (named) return { site: true, tld, search: true }
  return tld !== null && knownTld(tld) ? { site: true, tld, search: true } : null
}

/**
 * Comment se juge chaque caractère d'un texte du web. Un texte qui est tout entier une adresse ou un nom de site se juge
 * avec son domaine, quel qu'il soit : la liste des sources et une page lue n'en donnent pas d'autre. Dans une recherche, un
 * mot qui a la forme d'un nom de site aussi ({@link siteIn}) ; les autres ne prennent que la liste stricte : un mot cherché
 * n'est pas une adresse où l'on se fait tromper, et un vrai mot russe n'y est pas un sosie (décision de main sur #598).
 */
function scopesOf(text: string, chars: readonly string[]): (at: number) => Scope {
  const whole = tldOf(text)
  if (whole !== null) {
    const site: Scope = { site: true, tld: whole, search: false }
    return () => site
  }
  const scopes: Scope[] = []
  let start = 0
  const token = (end: number): void => {
    const scope = siteIn(chars.slice(start, end).join("")) ?? SEARCHED
    for (let i = start; i < end; i++) scopes[i] = scope
  }
  chars.forEach((char, i) => {
    if (!/\s/u.test(char)) return
    token(i)
    scopes[i] = SEARCHED
    start = i + 1
  })
  token(chars.length)
  return (at) => scopes[at] ?? SEARCHED
}

/** Chaque lettre hors ASCII du mot est d'une écriture chez elle sous ce domaine. */
function atHome(word: readonly string[], tld: string | null): boolean {
  if (tld === null) return false
  const foreign = word.filter((char) => LETTER.test(char) && !ASCII_LETTER.test(char))
  return foreign.length > 0 && foreign.every((char) => {
    const entry = WHOLE_SCRIPT.find((candidate) => candidate.script.test(char))
    return entry !== undefined && (entry.home.includes(tld) || Array.from(tld).some((letter) => entry.script.test(letter)))
  })
}

/**
 * Les caractères à marquer, par leur rang : ceux qui ne se voient pas pour ce qu'ils sont, et, dans un mot qui a des
 * lettres latines, chaque lettre d'une autre écriture : « кubectl » mêle un к cyrillique à des lettres latines, et le
 * mélange trompe même quand la lettre n'est sur aucune liste de sosies (UTS #39, détection des écritures mêlées).
 *
 * `web` : ce qui part pour le web, une adresse ou une recherche. Un sosie n'y trompe que dans un mot dont chaque lettre
 * passe pour latine, qui se lit alors comme un nom latin (UTS #39, sosie d'une écriture entière) : un vrai nom russe, bulgare
 * ou grec a presque toujours un sosie, mais aussi une lettre qui n'en a pas, et ne se marque pas (R161 de #595, second tour,
 * M1). Deux listes, comme Chromium (R159 de #598, M1) : un mot tout entier dans la liste stricte se marque partout ; un mot
 * tout entier dans la liste large se marque aussi, dans un nom de site, sauf sous un domaine où son écriture est chez elle
 * (`scope`, voir {@link WHOLE_SCRIPT} et {@link scopesOf}) ; un mot cherché ne prend que la liste stricte. Dans une
 * recherche, un mot d'une seule lettre ne se juge pas ainsi : c'est un mot de la langue (les prépositions russes et bulgares, la conjonction ukrainienne, l'article grec), pas un
 * sosie (R159 de #598, second tour, F1).
 */
function markedAt(chars: readonly string[], web = false, scope: (at: number) => Scope = () => SEARCHED): Set<number> {
  const marked = new Set<number>()
  let word: number[] = []
  const close = (): void => {
    const letters = word.map((i) => chars[i] ?? "")
    if (letters.some((char) => ASCII_LETTER.test(char))) {
      word.forEach((i, k) => { if (LETTER.test(letters[k] ?? "") && !LATIN.test(letters[k] ?? "")) marked.add(i) })
    }
    const judged = word.length > 0 ? scope(word[0] ?? 0) : SEARCHED
    if (web && !(judged.search && word.length === 1)) {
      const strict = letters.every((char) => passesForLatin(char, false))
      const wide = !strict && judged.site && letters.every((char) => passesForLatin(char, true)) && !atHome(letters, judged.tld)
      if (strict || wide) word.forEach((i, k) => { if (wideTwin(letters[k] ?? "")) marked.add(i) })
    }
    word = []
  }
  chars.forEach((char, i) => {
    if (unseen(char, web)) marked.add(i)
    if (WORD.test(char)) word.push(i)
    else close()
  })
  close()
  return marked
}

/**
 * La puce d'un caractère marqué, partout où un texte se montre ainsi (la carte d'une demande, la liste des sources, la page
 * de vérification) : elle ne se coupe jamais sur deux lignes, même dans une adresse qui passe à la ligne n'importe où (R161 de
 * #595, F5).
 */
export const UNSEEN_CHIP = "mx-px whitespace-nowrap rounded-[2px] bg-tint-yellow px-0.5 text-ink-yellow"

/** Le code d'un caractère : `U+202E`. */
export function codeOf(char: string): string {
  return `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`
}

/** La commande en morceaux, caractère par caractère : jamais au milieu d'une paire de substitution. */
export function commandParts(text: string): CommandPart[] {
  return partsOf(text, false)
}

/** Une adresse ou une recherche du web en morceaux, comme une commande, ses sosies jugés mot par mot ({@link markedAt}). */
export function webParts(text: string): CommandPart[] {
  return partsOf(text, true)
}

function partsOf(text: string, web: boolean): CommandPart[] {
  const chars = Array.from(text)
  const marked = markedAt(chars, web, web ? scopesOf(text, chars) : undefined)
  const parts: CommandPart[] = []
  let start = 0
  let run = ""
  chars.forEach((char, at) => {
    if (marked.has(at)) {
      if (run) parts.push({ kind: "text", at: start, text: run })
      parts.push({ kind: "unseen", at, code: codeOf(char) })
      run = ""
      start = at + 1
    } else {
      run += char
    }
  })
  if (run) parts.push({ kind: "text", at: start, text: run })
  return parts
}

/** Les codes des caractères marqués, chacun une fois, dans l'ordre où ils viennent. */
export function unseenCodes(text: string): string[] {
  return codesOf(text, false)
}

/** Les codes des caractères marqués d'une adresse ou d'une recherche du web ({@link webParts}). */
export function webCodes(text: string): string[] {
  return codesOf(text, true)
}

function codesOf(text: string, web: boolean): string[] {
  const chars = Array.from(text)
  const marked = markedAt(chars, web, web ? scopesOf(text, chars) : undefined)
  return [...new Set(chars.filter((_, i) => marked.has(i)).map(codeOf))]
}

export interface FoldedCommand {
  /** Le début qui se lit replié : au plus {@link FOLD_LINES} lignes et {@link FOLD_CHARS} caractères. */
  readonly head: string
  /** Le texte dépasse ce début : « Show all » le déplie. */
  readonly folded: boolean
  readonly lines: number
  /** En caractères, pas en unités UTF-16. */
  readonly characters: number
}

export function foldCommand(text: string, maxLines = FOLD_LINES, maxChars = FOLD_CHARS): FoldedCommand {
  const lines = text.split("\n")
  const head = Array.from(lines.slice(0, maxLines).join("\n")).slice(0, maxChars).join("")
  return { head, folded: head.length < text.length, lines: lines.length, characters: Array.from(text).length }
}

/** Ce qu'une demande dit de son action, pour savoir comment la montrer. */
interface Asked {
  readonly tool: string
  readonly action?: string | null
  readonly summary: string
}

/**
 * Une lecture du web : son adresse ou sa requête est tout ce que la personne a à juger, et se montre toujours entière,
 * dépliée, sur la carte, la carte compacte et le panneau de décision (R159 de #570, M3). Un runner plus ancien ne dit pas
 * l'action : l'outil la dit.
 */
export function readsTheWeb(approval: Omit<Asked, "summary">): boolean {
  return approval.action === "web.fetch" || approval.action === "web.search"
    || approval.tool === "WebFetch" || approval.tool === "WebSearch"
}

/** Une demande qui ne s'accorde qu'une fois sa commande montrée entière : repliée, sauf une lecture du web, jamais repliée. */
export function foldedRequest(approval: Asked): boolean {
  return !readsTheWeb(approval) && foldCommand(approval.summary).folded
}
