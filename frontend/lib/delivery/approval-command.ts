// ---------------------------------------------------------------------------
// La commande d'une demande d'accord, telle que la personne la lit avant de décider (R133 : le brut à deux clics, rien
// de supprimé) : en entier, repliée après quelques lignes, et chaque caractère qui ne se voit pas à l'écran montré par
// son code, pour que le texte lu soit celui qui part.
// ---------------------------------------------------------------------------

import {
  hostWritten, hostWrittenAt, isServingSign, isSign, LABEL_DOT, labelsOf, lettersOf, mixesScripts, READ_AS_DOT, unicodeHost,
} from "../utils/site-name"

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
 * les remplissages (U+16FE4 compris) et les sélecteurs de variante, ce qui se rend en blanc (la tête de note vide U+1D159, le
 * remplaçant d'objet U+FFFC), la zone privée, que chaque police dessine à sa façon, et ce qu'Unicode n'a pas encore attribué. Une seule liste, pour une commande, une adresse,
 * le texte d'une pull request et un nom de fichier.
 */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}͏ᅟᅠ⠀ㅤ︀-️ﾠ\u{E0100}-\u{E01EF}\u{16FE4}\u{1D159}\uFFFC\p{Co}\p{Cn}]/u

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
 * Comment se juge un mot du web : comme un nom de site, avec son domaine (null : il n'en a pas), ou comme un mot cherché.
 * `search` : le mot est dans une recherche, pas dans un texte qui est tout entier une adresse ou un nom de site. `address` :
 * il est dans une adresse écrite avec son schéma (`https://`), qu'un navigateur ouvrirait.
 */
type Scope =
  | { readonly site: true; readonly tld: string | null; readonly search: boolean; readonly address: boolean }
  | { readonly site: false; readonly search: true }
const SEARCHED: Scope = { site: false, search: true }

/**
 * Un nom de site écrit dans un texte, sans port ni point final, et où il commence (en unités UTF-16). `address` : dans une
 * adresse écrite avec son schéma (`https://`), pas un nom écrit seul ni un mot d'une recherche.
 */
interface Named {
  readonly at: number
  readonly host: string
  readonly address: boolean
}

/** Comment se lit un texte du web : chacun de ses caractères ({@link Scope}), et les noms de site qu'il écrit, à leur rang. */
interface Reading {
  readonly scope: (at: number) => Scope
  readonly hosts: readonly Named[]
}
const SEARCH_ONLY: Reading = { scope: () => SEARCHED, hosts: [] }

/** Le nom de site d'une adresse, ou d'un texte qui commence par un nom (`exemple.ru/page`, `exemple.com:8443`). */
function namedIn(text: string): Named {
  const written = hostWrittenAt(text)
  if (written) return { at: written.at, host: written.host.replace(FINAL_DOTS, ""), address: true }
  const at = text.length - text.trimStart().length
  const host = (/^[^\s/?#@]*/u.exec(text.slice(at))?.[0] ?? "").replace(/:[0-9]*$/, "").replace(FINAL_DOTS, "")
  return { at, host, address: false }
}

/** Ce qui ouvre un mot d'une recherche sans en être : parenthèses, crochets, guillemets droits, courbes ou chevrons. */
const OPENING = /^[("'\u00ab\u201c\u2018\u201e\u201a[{<]+/u
/** Ce qui le ferme : les mêmes, la ponctuation, les points de suspension, et un « 's » (`exemple.com's`). */
const CLOSING = /(?:['\u2019]s|[)"'\u00bb\u201d\u2019\]}>.,;:!?\u2026])+$/u
/** Un point d'un navigateur ({@link LABEL_DOT}) entre deux lettres ou chiffres : `exemple.com`, pas `exemple[.]com`. */
const DOT_INSIDE = new RegExp(`[\\p{L}\\p{M}\\p{N}]${LABEL_DOT.source}[\\p{L}\\p{M}\\p{N}]`, "u")

/**
 * Un mot d'une recherche qui a la forme d'un nom de site : `site:` puis un nom, ou un mot qui a un point entre deux lettres
 * ou chiffres, ce qui l'entoure ôté (`exemple.com`, `“exemple.bank”`, `exemple.com's`, `exemple.ru/page`, une adresse
 * entière). Il se juge comme un nom de site, avec son domaine, quel qu'il soit (décision de main sur #598, second tour), et
 * le nom qu'il écrit avec lui ; null pour un autre mot.
 */
function siteIn(token: string): { readonly scope: Scope; readonly named: Named } | null {
  const opening = OPENING.exec(token)?.[0].length ?? 0
  const bare = token.slice(opening).replace(CLOSING, "")
  const named = /^site:/i.test(bare)
  if (!named && !DOT_INSIDE.test(bare)) return null
  const skip = named ? "site:".length : 0
  const rest = bare.slice(skip)
  const host = (hostWritten(rest) ?? /^[^/?#@]*/u.exec(rest)?.[0] ?? "").replace(/:[0-9]*$/, "").replace(FINAL_DOTS, "")
  const labels = labelsOf(host)
  const last = labels.length > 1 ? labels.at(-1) : undefined
  const site = namedIn(rest)
  return {
    scope: { site: true, tld: last ? unicodeHost(last).toLowerCase() : null, search: true, address: site.address },
    named: { ...site, at: opening + skip + site.at },
  }
}

/**
 * Comment se juge chaque caractère d'un texte du web, et les noms de site qu'il écrit. Un texte qui est tout entier une
 * adresse ou un nom de site se juge avec son domaine, quel qu'il soit : la liste des sources et une page lue n'en donnent
 * pas d'autre. Dans une recherche, un mot qui a la forme d'un nom de site aussi ({@link siteIn}) ; les autres ne prennent
 * que la liste stricte : un mot cherché n'est pas une adresse où l'on se fait tromper, et un vrai mot russe n'y est pas un
 * sosie (décision de main sur #598).
 */
function readingOf(text: string, chars: readonly string[]): Reading {
  const rank = (prefix: string): number => Array.from(prefix).length
  const whole = tldOf(text)
  if (whole !== null) {
    const site: Scope = { site: true, tld: whole, search: false, address: hostWritten(text) !== null }
    const named = namedIn(text)
    return { scope: () => site, hosts: [{ ...named, at: rank(text.slice(0, named.at)) }] }
  }
  const scopes: Scope[] = []
  const hosts: Named[] = []
  let start = 0
  const token = (end: number): void => {
    const word = chars.slice(start, end).join("")
    const site = siteIn(word)
    if (site) hosts.push({ ...site.named, at: start + rank(word.slice(0, site.named.at)) })
    for (let i = start; i < end; i++) scopes[i] = site?.scope ?? SEARCHED
  }
  chars.forEach((char, i) => {
    if (!/\s/u.test(char)) return
    token(i)
    scopes[i] = SEARCHED
    start = i + 1
  })
  token(chars.length)
  return { scope: (at) => scopes[at] ?? SEARCHED, hosts }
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

/** Un caractère chinois ou japonais : idéogramme, hiragana, katakana, et leurs signes (le trait d'allongement). */
const CJK = /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]/u

/**
 * Un point d'un navigateur ({@link READ_AS_DOT}) entre deux caractères chinois ou japonais, hors d'une adresse écrite avec son
 * schéma : le point ordinaire de ces langues, qui ne trompe pas sur un nom latin (décision de main sur #598, second tour).
 */
function plainDot(chars: readonly string[], at: number, judged: Scope): boolean {
  return READ_AS_DOT.test(chars[at] ?? "") && CJK.test(chars[at - 1] ?? "") && CJK.test(chars[at + 1] ?? "")
    && !(judged.site && judged.address)
}

/** Ce qui sépare les étiquettes d'un nom ({@link LABEL_DOT}), et ses mots ; gardé par `split`. */
const BETWEEN_LABELS = new RegExp(`(${LABEL_DOT.source})`, "u")
const BETWEEN_WORDS = /([^\p{L}\p{M}\p{N}])/u

/**
 * Les rangs d'un mot que juge la règle du mot entier : tous, sauf un signe de la liste fermée où qu'il soit, et un signe posé
 * au bord ({@link isServingSign}, {@link isSign}). Un tel signe ne change jamais le verdict : `\u0430\u0440\u0440\u04cf\u0435`
 * suivi d'une apostrophe de modification se juge comme sans elle.
 */
function judgedPart(letters: readonly string[]): number[] {
  let first = 0
  let last = letters.length - 1
  while (first <= last && isSign(letters[first] ?? "")) first++
  while (last >= first && isSign(letters[last] ?? "")) last--
  return letters.flatMap((char, k) => (k >= first && k <= last && !isServingSign(char) ? [k] : []))
}

/** Un nom de site dont le domaine s'écrit en ASCII (`com`, `co`), une fois lu : `xn--p1ai`, qui se lit en cyrillique, n'en est pas. */
function inLatinSite(judged: Scope): boolean {
  return judged.site && judged.tld !== null && /^[\x00-\x7f]+$/.test(judged.tld)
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
 * (`scope`, voir {@link WHOLE_SCRIPT} et {@link readingOf}) ; un mot cherché ne prend que la liste stricte. Dans une
 * recherche, un mot d'une seule lettre ne se juge pas ainsi : c'est un mot de la langue (les prépositions russes et bulgares, la conjonction ukrainienne, l'article grec), pas un
 * sosie (R159 de #598, second tour, F1). Sauf dans un nom de site dont le domaine s'écrit en ASCII : `x.com` écrit avec un x
 * cyrillique se lit comme le site latin ; une abréviation cyrillique à points (« t.e. ») garde l'exemption, son « domaine » est
 * cyrillique (N2 du même tour). Le point ordinaire entre deux caractères chinois ou japonais ne se marque pas, sauf dans une
 * adresse écrite avec son schéma ({@link plainDot}).
 *
 * Le mot entier se juge sans ses signes de la liste fermée, ni ceux de ses bords ({@link judgedPart}) : ils ne changent
 * jamais le verdict, et se marquent avec le reste.
 *
 * Dans une adresse écrite avec son schéma, une étiquette du nom dont les écritures ne vont pas ensemble ({@link mixesScripts})
 * se marque aussi, chacune de ses lettres qui ne compte pas pour le latin, un signe hors de son écriture compris : la règle de
 * la liste des sources. Un nom écrit seul ou un mot d'une recherche qui en a la forme se juge ainsi mot par mot, entre deux
 * séparateurs (trait d'union, souligné) : l'app ne distingue pas une recherche d'un mot d'un nom, un nom de fichier ou de
 * marque y joint souvent deux écritures, et un mot qui se lit comme un nom latin s'y marque déjà.
 */
function markedAt(chars: readonly string[], web = false, { scope, hosts }: Reading = SEARCH_ONLY): Set<number> {
  const marked = new Set<number>()
  let word: number[] = []
  const close = (): void => {
    const letters = word.map((i) => chars[i] ?? "")
    if (letters.some((char) => ASCII_LETTER.test(char))) {
      word.forEach((i, k) => { if (LETTER.test(letters[k] ?? "") && !LATIN.test(letters[k] ?? "")) marked.add(i) })
    }
    const judged = word.length > 0 ? scope(word[0] ?? 0) : SEARCHED
    const kept = judgedPart(letters)
    const core = kept.map((k) => letters[k] ?? "")
    if (web && !(judged.search && core.length === 1 && !inLatinSite(judged))) {
      const strict = core.every((char) => passesForLatin(char, false))
      const wide = !strict && judged.site && core.every((char) => passesForLatin(char, true)) && !atHome(core, judged.tld)
      const twins = strict || wide ? kept.filter((k) => wideTwin(letters[k] ?? "")) : []
      twins.forEach((k) => marked.add(word[k] ?? 0))
      if (twins.length > 0) word.forEach((i, k) => { if (!kept.includes(k)) marked.add(i) })
    }
    word = []
  }
  chars.forEach((char, i) => {
    if (unseen(char, web) && !(web && plainDot(chars, i, scope(i)))) marked.add(i)
    if (WORD.test(char)) word.push(i)
    else close()
  })
  close()
  for (const { at, host, address } of hosts) {
    let from = at
    for (const piece of host.split(address ? BETWEEN_LABELS : BETWEEN_WORDS)) {
      if (mixesScripts(piece)) {
        const { written, read } = lettersOf(piece)
        for (const { at: k, scripts } of [...written, ...read]) if (!scripts.includes("Latin")) marked.add(from + k)
      }
      from += Array.from(piece).length
    }
  }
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

/**
 * Les caractères marqués d'un texte qui se lit comme un texte (le titre, le corps et les commits d'une pull request) : ceux qui
 * ne se voient pas, sens d'écriture compris. Un symbole ou une lettre qui se voit reste lui-même : il ne change rien à ce
 * qu'une commande fait, et la personne lit ce qui partira.
 */
function textMarks(chars: readonly string[]): Set<number> {
  const marked = new Set<number>()
  chars.forEach((char, at) => {
    if (char !== "\n" && char !== "\t" && char !== " " && UNSEEN.test(char)) marked.add(at)
  })
  return marked
}

/** Un texte de pull request en morceaux : seul ce qui ne se voit pas y est marqué ({@link textMarks}). */
export function textParts(text: string): CommandPart[] {
  return partsOf(text, false, textMarks)
}

/** Les codes des caractères marqués d'un texte de pull request ({@link textParts}). */
export function textCodes(text: string): string[] {
  const chars = Array.from(text)
  const marked = textMarks(chars)
  return [...new Set(chars.filter((_, i) => marked.has(i)).map(codeOf))]
}

function partsOf(text: string, web: boolean, marks?: (chars: readonly string[]) => Set<number>): CommandPart[] {
  const chars = Array.from(text)
  const marked = marks ? marks(chars) : markedAt(chars, web, web ? readingOf(text, chars) : undefined)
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

/**
 * Un nom dans une phrase (une branche, un dépôt), chaque caractère marqué écrit par son code : « web[U+202E] ». Pour un texte
 * sans puces : la phrase d'un lecteur d'écran, ou celle d'une carte.
 */
export function namedPlainly(text: string): string {
  return commandParts(text).map((part) => (part.kind === "text" ? part.text : `[${part.code}]`)).join("")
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
  const marked = markedAt(chars, web, web ? readingOf(text, chars) : undefined)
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

/**
 * Les codes des caractères marqués de ce qu'une demande porte. Une demande qui en a montre sa commande d'office, l'avertissement
 * en tête : elle ne se donne pas à accorder sans que ces caractères soient sous les yeux.
 */
export function requestCodes(approval: Asked): string[] {
  return readsTheWeb(approval) ? webCodes(approval.summary) : unseenCodes(approval.summary)
}

/** Une demande qui ne s'accorde qu'une fois sa commande montrée entière : repliée, sauf une lecture du web, jamais repliée. */
export function foldedRequest(approval: Asked): boolean {
  return !readsTheWeb(approval) && foldCommand(approval.summary).folded
}
