// ---------------------------------------------------------------------------
// La commande d'une demande d'accord, telle que la personne la lit avant de décider (R133 : le brut à deux clics, rien
// de supprimé) : en entier, repliée après quelques lignes, et chaque caractère qui ne se voit pas à l'écran montré par
// son code, pour que le texte lu soit celui qui part.
// ---------------------------------------------------------------------------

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
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}͏ᅟᅠ⠀ㅤ︀-️ﾠ\u{E0100}-\u{E01EF}]/u

function unseen(char: string): boolean {
  return char !== "\n" && char !== "\t" && char !== " " && UNSEEN.test(char)
}

/** Le code d'un caractère : `U+202E`. */
export function codeOf(char: string): string {
  return `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`
}

/** La commande en morceaux, caractère par caractère : jamais au milieu d'une paire de substitution. */
export function commandParts(text: string): CommandPart[] {
  const parts: CommandPart[] = []
  let start = 0
  let run = ""
  let at = 0
  for (const char of text) {
    if (unseen(char)) {
      if (run) parts.push({ kind: "text", at: start, text: run })
      parts.push({ kind: "unseen", at, code: codeOf(char) })
      run = ""
      start = at + 1
    } else {
      run += char
    }
    at++
  }
  if (run) parts.push({ kind: "text", at: start, text: run })
  return parts
}

/** Les codes des caractères qui ne se voient pas, chacun une fois, dans l'ordre où ils viennent. */
export function unseenCodes(text: string): string[] {
  const codes = new Set<string>()
  for (const char of text) if (unseen(char)) codes.add(codeOf(char))
  return [...codes]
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
