import { fill, type RulesTexts } from "@/lib/rules/rule-words"
import { hostWritten, labelsOf, readsBack } from "@/lib/utils/site-name"

// ---------------------------------------------------------------------------
// Pourquoi une adresse ne peut pas être une source, dit avant tout envoi, dans les mots du serveur (MissionSources) : sans
// son schéma, le navigateur ne disait que « Please enter a URL. » (R161 de #570, F3), et une adresse en https:// qui a une
// espace se disait « give one that starts with https:// » (second tour, N2). Le reste, le serveur en juge.
// ---------------------------------------------------------------------------

/** Ce qu'une adresse du web ne tient pas tel quel, hors des espaces et des caractères qui ne se voient pas. */
const UNSAFE = "\"<>\\^`{|}"
/** Ce qui se lit d'une adresse avant le caractère qu'elle ne tient pas, au plus. */
const BEFORE = 60
const SPACE = /[\p{Zs}\p{Zl}\p{Zp}]/u

/** Un caractère de contrôle, qui ne se voit pas : C0, DEL et C1. */
function control(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f)
}

/** Le code d'un caractère : `U+00A0`. */
function codeOf(char: string): string {
  return `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`
}

/** Un caractère tel qu'une adresse l'écrit : chacun de ses octets en UTF-8, en `%XX`. */
function percentOf(char: string): string {
  return Array.from(new TextEncoder().encode(char), (b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`).join("")
}

/** Le premier caractère qu'une adresse du web ne tient pas tel quel, et ce qui le précède ; null quand elle n'en a aucun. */
export function unsafeCharacter(address: string): { char: string; before: string } | null {
  let at = 0
  for (const char of address) {
    if (UNSAFE.includes(char) || char === " " || control(char) || ((char.codePointAt(0) ?? 0) > 0x7f && SPACE.test(char))) {
      const before = address.slice(0, at)
      return { char, before: before.length > BEFORE ? `…${before.slice(before.length - BEFORE)}` : before }
    }
    at += char.length
  }
  return null
}

/** Le port écrit dans ce qui nomme le site, en chiffres ; null quand il n'y en a pas. */
export function portOf(address: string): string | null {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(address)?.[1] ?? ""
  const site = authority.slice(authority.lastIndexOf("@") + 1)
  const colon = site.lastIndexOf(":")
  const digits = colon < 0 ? "" : site.slice(colon + 1)
  return /^[0-9]+$/.test(digits) ? digits : null
}

/** Pourquoi cette adresse ne peut pas être une source, avant tout envoi ; null quand c'est au serveur d'en juger. */
export function sourceProblem(address: string, w: RulesTexts["sources"]): string | null {
  if (!/^https?:\/\//i.test(address)) return w.noScheme
  const unsafe = unsafeCharacter(address)
  if (unsafe !== null) {
    const { char, before } = unsafe
    const names = w.unsafeNames
    const code = codeOf(char)
    const what = char === " " ? names.space : char === "\"" ? names.quote : char === "\\" ? names.backslash
      : UNSAFE.includes(char) ? `“${char}”` : control(char) ? fill(names.invisible, { code }) : fill(names.otherSpace, { code })
    return fill(w.unsafe, { what, before, code: percentOf(char) })
  }
  // Un port s'écrit jusqu'à 65535 : au-delà, l'URL standard ne lit pas l'adresse (second tour, N6). Des zéros devant comptent pour rien.
  const port = portOf(address)
  const value = port?.replace(/^0+(?=.)/, "") ?? ""
  if (port !== null && (value.length > 5 || Number(value) > 65535)) {
    return fill(w.portTooHigh, { port: port.length > 20 ? `${port.slice(0, 20)}…` : port })
  }
  // Une étiquette xn-- que le web ne lit pas (`xn--a`) : le serveur la refuse aussi (R159 de #595). Le nom se coupe sur les
  // points qu'un navigateur lit comme un point, comme le serveur avant de le juger (R159 de #598, second tour).
  const unread = labelsOf(hostWritten(address) ?? "").find((label) => /^xn--/i.test(label) && !readsBack(label))
  if (unread !== undefined) return fill(w.notReadBack, { label: unread })
  return null
}
