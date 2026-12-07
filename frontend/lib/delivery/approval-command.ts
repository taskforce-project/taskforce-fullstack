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
  // Grec
  0x0391, 0x0392, 0x0395, 0x0396, 0x0397, 0x0399, 0x039a, 0x039c, 0x039d, 0x039f, 0x03a1, 0x03a4, 0x03a5, 0x03a7, 0x03b1,
  0x03b3, 0x03b9, 0x03bd, 0x03bf, 0x03c1, 0x03c5, 0x03f2, 0x03f3,
  // Arménien
  0x054d, 0x0555, 0x0566, 0x0570, 0x0578, 0x057d, 0x0581, 0x0585,
  // Latin hors ASCII que NFKC ne ramène pas : i sans point, alpha et g latins, petites capitales
  0x0131, 0x01c0, 0x0251, 0x0261, 0x0269, 0x1d04, 0x1d0f, 0x1d1c, 0x1d20, 0x1d21, 0x1d22, 0xa731,
])

/**
 * Un caractère hors ASCII qui se fait passer pour une lettre ou un chiffre latin : un sosie d'une autre écriture, ou une
 * forme de compatibilité (pleine chasse, lettre mathématique, `ℓ`) que NFKC ramène à de l'ASCII.
 */
function lookalike(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return code > 0x7f && (LOOKALIKES.has(code) || /^[A-Za-z0-9]+$/.test(char.normalize("NFKC")))
}

/** Un caractère que l'écran ne montre pas pour ce qu'il est : invisible, ou sosie d'une lettre latine. */
function unseen(char: string): boolean {
  return char !== "\n" && char !== "\t" && char !== " " && (UNSEEN.test(char) || lookalike(char))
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
