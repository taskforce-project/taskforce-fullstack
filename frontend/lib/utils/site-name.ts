// ---------------------------------------------------------------------------
// Le nom d'un site tel qu'une personne le lit, à côté de la forme ASCII que l'espace garde et compare (ADR-032 ; R161 de
// #570, second tour). L'espace garde `https://xn--bcher-kva.de/`, la liste montre `https://bücher.de/` puis cette forme ;
// une tâche qui écrit `bücher.de` se lit sur la page de vérification avec la forme que le web lit. Le navigateur n'a pas de
// quoi décoder une étiquette `xn--` : Punycode (RFC 3492) est décodé ici.
// ---------------------------------------------------------------------------

const BASE = 36
const T_MIN = 1
const T_MAX = 26
const SKEW = 38
const DAMP = 700
const INITIAL_BIAS = 72
const INITIAL_N = 128
const MAX_INT = 0x7fffffff

/** Le début d'une adresse : son schéma, puis ce qui nomme le site, jusqu'au chemin. */
const AUTHORITY = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/?#]*)([\s\S]*)$/

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1
  d += Math.floor(d / points)
  let k = 0
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN))
    k += BASE
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW))
}

function digitOf(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 26
  if (code >= 0x41 && code <= 0x5a) return code - 0x41
  if (code >= 0x61 && code <= 0x7a) return code - 0x61
  return BASE
}

/** Une étiquette Punycode, sans son `xn--`, en Unicode ; null quand elle ne se décode pas. */
export function decodePunycode(input: string): string | null {
  const output: number[] = []
  const basic = Math.max(input.lastIndexOf("-"), 0)
  for (let j = 0; j < basic; j++) {
    const code = input.charCodeAt(j)
    if (code >= 0x80) return null
    output.push(code)
  }
  let n = INITIAL_N
  let i = 0
  let bias = INITIAL_BIAS
  for (let at = basic > 0 ? basic + 1 : 0; at < input.length;) {
    const old = i
    let w = 1
    for (let k = BASE; ; k += BASE) {
      if (at >= input.length) return null
      const digit = digitOf(input.charCodeAt(at++))
      if (digit >= BASE || digit > Math.floor((MAX_INT - i) / w)) return null
      i += digit * w
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias
      if (digit < t) break
      if (w > Math.floor(MAX_INT / (BASE - t))) return null
      w *= BASE - t
    }
    const points = output.length + 1
    bias = adapt(i - old, points, old === 0)
    if (Math.floor(i / points) > MAX_INT - n) return null
    n += Math.floor(i / points)
    i %= points
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null
    output.splice(i++, 0, n)
  }
  return String.fromCodePoint(...output)
}

/** Un chiffre de Punycode : 0 à 25 en `a` à `z`, 26 à 35 en `0` à `9`. */
function digitChar(d: number): string {
  return String.fromCharCode(d < 26 ? 0x61 + d : d + 22)
}

/** Un nom en Punycode (RFC 3492), sans son `xn--` : ce que le serveur réencode pour s'assurer qu'une étiquette se relit. */
export function encodePunycode(input: string): string {
  const points = Array.from(input, (char) => char.codePointAt(0) ?? 0)
  let output = points.filter((p) => p < 0x80).map((p) => String.fromCharCode(p)).join("")
  const basic = output.length
  let handled = basic
  if (basic > 0) output += "-"
  let n = INITIAL_N
  let delta = 0
  let bias = INITIAL_BIAS
  while (handled < points.length) {
    const m = Math.min(...points.filter((p) => p >= n))
    delta += (m - n) * (handled + 1)
    n = m
    for (const p of points) {
      if (p < n) delta++
      if (p !== n) continue
      let q = delta
      for (let k = BASE; ; k += BASE) {
        const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias
        if (q < t) break
        output += digitChar(t + ((q - t) % (BASE - t)))
        q = Math.floor((q - t) / (BASE - t))
      }
      output += digitChar(q)
      bias = adapt(delta, handled + 1, handled === basic)
      delta = 0
      handled++
    }
    delta++
    n++
  }
  return output
}

const FORMAT = /\p{Cf}/u
const UNFIT = /[\p{Cc}\p{Co}\p{Cs}\p{Zs}\p{Zl}\p{Zp}\p{Noncharacter_Code_Point}]/u

/** Un caractère qu'aucun nom de site ne tient, comme le serveur en juge : de contrôle, de format hors les deux liants, privé, d'espace, un non-caractère. */
function unfit(char: string): boolean {
  return UNFIT.test(char) || (FORMAT.test(char) && char !== "\u200c" && char !== "\u200d")
}

/**
 * Une étiquette `xn--` que le web lit, jugée comme le serveur la juge (R159 de #595) : elle se décode en un nom hors ASCII,
 * qui se réencode à l'identique, en NFC, sans caractère qu'aucun nom ne tient ; et l'URL standard la relit à l'identique.
 * `xn--a` se décode en un caractère de contrôle : refusée ici même là où l'URL du navigateur l'accepte, comme celle du
 * Chromium de l'app, qui la lit sans erreur là où Node la refuse (R161 de #595, second tour, F1).
 */
export function readsBack(label: string): boolean {
  const encoded = label.slice(4).toLowerCase()
  const decoded = decodePunycode(encoded)
  if (decoded === null || !/[^\x00-\x7f]/.test(decoded) || encodePunycode(decoded) !== encoded
    || decoded.normalize("NFC") !== decoded || Array.from(decoded).some(unfit)) return false
  try {
    return new URL(`https://${label}/`).hostname === label.toLowerCase()
  } catch {
    return false
  }
}

/**
 * Les points qui séparent les étiquettes d'un nom, ceux d'UTS #46 comme dans un navigateur : le point, et les trois qu'il lit
 * comme lui (point idéographique, point pleine chasse, point idéographique demi-chasse). `READ_AS_DOT` : ces trois-là.
 */
export const LABEL_DOT = /[.\u3002\uFF0E\uFF61]/u
export const READ_AS_DOT = /[\u3002\uFF0E\uFF61]/u

/** Les étiquettes d'un nom, coupé sur chacun de ses points ({@link LABEL_DOT}). */
export function labelsOf(host: string): string[] {
  return host.split(LABEL_DOT)
}

/**
 * Le nom d'un site en Unicode : chaque étiquette `xn--` que le web lit décodée, les autres telles quelles (R159 de #595). Les
 * points restent ceux qui sont écrits.
 */
export function unicodeHost(host: string): string {
  return host.split(/([.\u3002\uFF0E\uFF61])/u).map((part, at) => {
    if (at % 2 === 1 || !/^xn--/i.test(part) || !readsBack(part)) return part
    return decodePunycode(part.slice(4)) ?? part
  }).join("")
}

/** Ce qui nomme le site dans une adresse : le nom, entre un `nom@` et un port. */
function siteOf(address: string): { head: string; host: string; tail: string } | null {
  const m = AUTHORITY.exec(address.trim())
  if (!m) return null
  const [, scheme = "", authority = "", rest = ""] = m
  const at = authority.lastIndexOf("@")
  const user = authority.slice(0, at + 1)
  const site = authority.slice(at + 1)
  const port = /:[0-9]*$/.exec(site)?.[0] ?? ""
  return { head: scheme + user, host: site.slice(0, site.length - port.length), tail: port + rest }
}

/**
 * Une source telle qu'elle se lit : son adresse au nom lisible, et la forme ASCII de son nom quand les deux diffèrent ; null
 * pour une adresse dont le nom est déjà celui qu'on lit.
 */
export function readableAddress(address: string): { readable: string; ascii: string | null } {
  const site = siteOf(address)
  if (!site) return { readable: address, ascii: null }
  const readable = unicodeHost(site.host)
  return readable === site.host ? { readable: address, ascii: null } : { readable: site.head + readable + site.tail, ascii: site.host }
}

/**
 * La forme ASCII du nom d'une adresse écrite hors ASCII (`bücher.de` donne `xn--bcher-kva.de`), telle que le web la lit
 * (l'URL standard, comme le runner et le vérificateur) ; null pour un nom écrit en ASCII, ou une adresse qui ne se lit pas.
 */
export function asciiHostOf(address: string): string | null {
  const site = siteOf(address)
  if (!site || !/[^\x00-\x7f]/.test(site.host)) return null
  try {
    return new URL(address.trim()).hostname.replace(/\.+$/, "") || null
  } catch {
    return null
  }
}

/**
 * L'adresse telle qu'un navigateur la lit, son nom écrit en ASCII (`https://straße.de/` donne `https://xn--strae-oqa.de/`) :
 * ce qu'on écrit quand TaskForce ne lit pas le nom comme lui, au lieu de chercher sa forme dans la barre d'adresse, qui
 * montre souvent le nom lisible (R161 de #595, M2). Null pour un nom écrit en ASCII, ou une adresse que le navigateur ne lit pas.
 */
export function browserAddress(address: string): string | null {
  return asciiHostOf(address) === null ? null : new URL(address.trim()).href
}

/**
 * Les écritures dont une même étiquette peut mêler les lettres sans tromper (UTS #39, « highly restrictive ») : le latin
 * avec les écritures du japonais, du chinois ou du coréen. Toute autre étiquette qui a des lettres de deux écritures les
 * mêle.
 */
const TOGETHER: readonly (readonly string[])[] = [
  ["Latin", "Han", "Hiragana", "Katakana"],
  ["Latin", "Han", "Bopomofo"],
  ["Latin", "Han", "Hangul"],
]
const SCRIPTS = ["Latin", "Cyrillic", "Greek", "Armenian", "Georgian", "Hebrew", "Arabic", "Syriac", "Thaana", "Devanagari",
  "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Thai", "Lao", "Tibetan",
  "Myanmar", "Khmer", "Ethiopic", "Cherokee", "Han", "Hiragana", "Katakana", "Bopomofo", "Hangul", "Mongolian", "Tifinagh",
  "Canadian_Aboriginal", "Lisu", "Coptic", "Osage", "Vai"].map((name) => ({ name, own: new RegExp(`\\p{Script=${name}}`, "u") }))
const LETTER = /\p{L}/u
const COMMON = /[\p{Script=Common}\p{Script=Inherited}]/u

/**
 * Les signes qu'une étiquette tient sans mêler ses écritures, chacun avec l'écriture où il sert : une liste fermée. Un signe
 * de la liste ne compte pour son écriture que dans une étiquette qui en a une lettre ; ailleurs, et pour tout autre signe,
 * il compte pour une écriture de plus. L'apostrophe de modification (U+02BC) n'en est pas : Chromium la refuse dans un nom,
 * parce qu'elle se lit comme un guillemet.
 */
const SERVES: ReadonlyMap<string, readonly string[]> = new Map([
  // Le trait d'allongement des kana, et sa forme demi-chasse : \u30e9\u30fc\u30e1\u30f3, \uff97\uff70\uff92\uff9d.
  ["\u30fc", ["Hiragana", "Katakana"]],
  ["\uff70", ["Hiragana", "Katakana"]],
  // Les signes sonores demi-chasse des kana, que l'URL lit avec leur kana : \uff83\uff9e\uff70\uff80 se lit \u30c7\u30fc\u30bf.
  ["\uff9e", ["Hiragana", "Katakana"]],
  ["\uff9f", ["Hiragana", "Katakana"]],
  // Le tatweel, qui allonge le trait d'un mot arabe ou syriaque : \u0645\u0640\u062b\u0627\u0644.
  ["\u0640", ["Arabic", "Syriac"]],
  // Les tons du bopomofo, qui suivent une syllabe : \u3113\u3128\u02cb.
  ["\u02c7", ["Bopomofo"]],
  ["\u02c9", ["Bopomofo"]],
  ["\u02ca", ["Bopomofo"]],
  ["\u02cb", ["Bopomofo"]],
])

const READ = new Map<string, string>()

/**
 * Un caractère tel que l'URL standard le lit dans un nom (UTS #46 : en minuscules, en NFC, une forme de compatibilité ramenée
 * à la sienne) : le signe numéral grec U+0374 s'y lit U+02B9, un A pleine chasse se lit a. Un caractère que l'URL ne lit pas
 * seul, comme un signe qui se combine : sa forme NFKC, en minuscules.
 */
export function readInHost(char: string): string {
  if (/^[\x00-\x7f]*$/.test(char)) return char.toLowerCase()
  const known = READ.get(char)
  if (known !== undefined) return known
  let read: string
  try {
    const host = new URL(`https://${char}/`).hostname
    read = /^xn--/.test(host) ? decodePunycode(host.slice(4)) ?? char : host
  } catch {
    read = char.normalize("NFKC").toLowerCase()
  }
  READ.set(char, read)
  return read
}

/** Les lettres que l'URL lit pour un caractère ({@link readInHost}). */
function readLetters(char: string): string[] {
  return Array.from(readInHost(char)).filter((letter) => LETTER.test(letter))
}

/**
 * Un signe : une lettre commune à plusieurs écritures, ou héritée (le signe numéral grec, l'apostrophe de modification, une
 * lettre mathématique), écrite ainsi ou lue ainsi par l'URL.
 */
export function isSign(char: string): boolean {
  const read = readLetters(char)
  return (LETTER.test(char) && COMMON.test(char)) || (read.length > 0 && read.every((letter) => COMMON.test(letter)))
}

/** Les écritures où sert un signe de la liste fermée ({@link SERVES}) ; vide pour un autre caractère. */
function servedBy(char: string): readonly string[] {
  return SERVES.get(char) ?? []
}

/** Un signe de la liste fermée ({@link SERVES}). */
export function isServingSign(char: string): boolean {
  return servedBy(char).length > 0
}

/** Une lettre de l'étiquette, à son rang (en caractères) dans l'étiquette écrite, et les écritures pour lesquelles elle compte. */
export interface JudgedLetter {
  readonly at: number
  readonly scripts: readonly string[]
}

/**
 * Les écritures pour lesquelles compte chaque lettre : la sienne ; pour un signe de la liste ({@link SERVES}), l'écriture où il
 * sert, si l'étiquette en a une lettre ; `other` pour une écriture de plus.
 */
function judged(letters: readonly { readonly at: number; readonly letter: string }[]): JudgedLetter[] {
  const own = letters.map(({ letter }) => SCRIPTS.find((script) => script.own.test(letter))?.name)
  const present = new Set(own.filter((name) => name !== undefined))
  return letters.map(({ at, letter }, k) => {
    const name = own[k]
    if (name !== undefined) return { at, scripts: [name] }
    const serves = servedBy(letter).filter((script) => present.has(script))
    return { at, scripts: serves.length > 0 ? serves : ["other"] }
  })
}

/**
 * Les lettres d'une étiquette, chacune à son rang dans l'étiquette écrite, avec les écritures pour lesquelles elle compte
 * ({@link judged}) : telles qu'elles sont écrites, et telles que l'URL standard les lit ({@link readInHost}).
 */
export function lettersOf(label: string): { readonly written: JudgedLetter[]; readonly read: JudgedLetter[] } {
  const chars = Array.from(label)
  return {
    written: judged(chars.flatMap((letter, at) => (LETTER.test(letter) ? [{ at, letter }] : []))),
    read: judged(chars.flatMap((char, at) => readLetters(char).map((letter) => ({ at, letter })))),
  }
}

/** Des lettres qui ne tiennent ni dans une seule écriture ni dans l'un des mélanges qu'admet UTS #39 ({@link TOGETHER}). */
function mixed(letters: readonly JudgedLetter[]): boolean {
  const fits = (group: readonly string[]): boolean => letters.every(({ scripts }) => scripts.some((script) => group.includes(script)))
  return !fits(["other"]) && !SCRIPTS.some((script) => fits([script.name])) && !TOGETHER.some(fits)
}

/**
 * Une étiquette mêle des écritures, telle qu'elle est écrite ou telle que l'URL standard la lit ({@link lettersOf}) : une
 * écriture du nom n'échappe jamais au jugement du nom que lit le navigateur. `example` écrit avec un a cyrillique les mêle,
 * comme un nom cyrillique qui prend une lettre chinoise ou un signe hors de son écriture ; un nom japonais (kanji, kana, trait
 * d'allongement) ou coréen avec des hanja ne les mêle pas. La même règle juge la liste des sources et le nom d'un site sur la
 * carte d'une demande, la page de vérification et son export.
 */
export function mixesScripts(label: string): boolean {
  const { written, read } = lettersOf(label)
  return mixed(written) || mixed(read)
}

/**
 * Le nom d'un site mêle des alphabets : une de ses étiquettes mêle des écritures ({@link mixesScripts}). Jugé sur le nom
 * lisible : `xn--exmple-4nf` les mêle aussi.
 */
export function mixesAlphabets(host: string): boolean {
  return labelsOf(unicodeHost(host)).some(mixesScripts)
}

/** Le nom d'une adresse telle qu'on l'écrit, pour en juger les alphabets ; null pour ce qui ne se lit pas comme une adresse. */
export function hostWritten(address: string): string | null {
  return hostWrittenAt(address)?.host ?? null
}

/** Le nom de {@link hostWritten}, et où il commence dans l'adresse telle qu'elle est écrite (en unités UTF-16). */
export function hostWrittenAt(address: string): { readonly at: number; readonly host: string } | null {
  const site = siteOf(address)
  if (!site?.host) return null
  return { at: address.length - address.trimStart().length + site.head.length, host: site.host }
}
