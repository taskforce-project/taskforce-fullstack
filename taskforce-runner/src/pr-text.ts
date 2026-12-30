/**
 * Ce que le runner écrit sur GitHub, rendu inerte avant de partir (B2) : le titre et le corps d'une pull request, et les
 * messages de ses commits. Le modèle en écrit une partie (son résumé, la sortie des tests de son code, ses commits), une
 * issue importée une autre (son titre) : rien de ce texte ne doit agir sur GitHub. Ni balise HTML, ni image qui se charge,
 * ni lien dont la cible se cache sous un libellé, ni mention qui prévient quelqu'un, ni référence qui touche une autre
 * issue ou la ferme à la fusion, ni caractère qui ne se voit pas ou retourne le sens de la ligne.
 *
 * La personne accorde ce texte tel quel : la carte le montre en entier, et le serveur en garde l'empreinte.
 */

/**
 * Ce qui ne se voit pas, ou retourne le sens d'une ligne : contrôles, formats (bidi compris), séparateurs, remplisseurs, ce qui
 * se rend en blanc (U+1D159, U+FFFC), la zone privée et ce qu'Unicode n'a pas attribué. La liste de l'app, qui les marque
 * (`approval-command.ts`).
 */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u2800\u3164\uFFA0\u{E0100}-\u{E01EF}\u{16FE4}\u{1D159}\uFFFC\p{Co}\p{Cn}]/u;
/** Un espace autre que l'espace ordinaire : il devient l'espace ordinaire. */
const ODD_SPACE = /\p{Zs}/u;

/**
 * Le texte sans ce qui ne se voit pas : fins de ligne en `\n`, tabulations gardées, une moitié de paire de substitution
 * seule devenue U+FFFD (comme le serveur la garde), tout autre espace devenu l'espace ordinaire.
 */
export function visibleText(text: string): string {
  let out = "";
  for (const char of text.replace(/\r\n?/g, "\n")) {
    if (char === "\n" || char === "\t" || char === " ") out += char;
    else if (/^[\uD800-\uDFFF]$/.test(char)) out += "\uFFFD";
    else if (ODD_SPACE.test(char)) out += " ";
    else if (!UNSEEN.test(char)) out += char;
  }
  return out;
}

/** Une adresse d'issue, de pull request ou de discussion sur GitHub : une référence comme `#12`. */
const ISSUE_URL = /https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull|discussions)\/\d+[^\s<>()`]*/giy;
/** `#12`, `owner/repo#12`, `GH-12`. */
const REFERENCE = /(?:[\w.-]+\/[\w.-]+)?#\d+|GH-\d+/iy;
/** `@name`, `@org/team`. */
const MENTION = /@[A-Za-z0-9][A-Za-z0-9-]*(?:\/[A-Za-z0-9][\w-]*)?/y;
/**
 * Une lettre ou un chiffre ASCII juste avant : GitHub n'y lit ni mention ni référence (`a@b.c` est une adresse). Tout autre
 * caractère avant la laisse agir, et elle se neutralise : un souligné (`_@nom_`, `__GH-1__`, `_#12_`), une lettre
 * accentuée (`\u00e9@nom`), une barre oblique, une esperluette ou un accent grave échappé.
 */
const JOINED = /[A-Za-z0-9]/;
/** Un caractère de ponctuation ASCII : la barre oblique inverse devant lui l'échappe en Markdown. */
const ASCII_PUNCT = /[!-/:-@[-`{-~]/;

/**
 * `[libellé](cible)` et `![texte](image)` deviennent « libellé (cible) » : la cible se lit, et une image ne se charge pas.
 * Une cible entre chevrons, un titre après elle, une paire de parenthèses dans la cible se lisent comme GitHub les lit.
 */
const LINK = /!?\[([^[\]\n]*)\]\(\s*<?((?:[^\s()<>]|\([^\s()<>]*\))*)>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*\)/g;

/** Une ligne de texte, hors bloc de code : rien n'y agit, et ce que la personne lit est ce que GitHub montrera. */
function inertLine(line: string): string {
  const text = line.replace(LINK, (_whole, label: string, target: string) =>
    (target ? `${label.trim()} (${target})` : label.trim()));
  let out = "";
  let i = 0;
  while (i < text.length) {
    const char = text[i] ?? "";
    const next = text[i + 1] ?? "";
    const joined = i > 0 && JOINED.test(text[i - 1] ?? "");
    // Une mention ou une référence échappée agit encore sur GitHub : la barre tombe, et la suite se juge comme le reste.
    if (char === "\\" && (next === "@" || next === "#")) {
      i++;
      continue;
    }
    if (char === "\\" && ASCII_PUNCT.test(next)) {
      out += next === "`" ? "\\`" : `\\${next}`;
      i += 2;
      continue;
    }
    const code = joined ? null : acting(text, i);
    if (code !== null) {
      out += `\`${code}\``;
      i += code.length;
      continue;
    }
    out += char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === "&" ? "&amp;"
      : char === "`" || char === "[" || char === "]" || char === "\\" ? `\\${char}` : char;
    i++;
  }
  return out;
}

/** La mention, la référence ou l'adresse d'issue qui commence ici, sinon null. */
function acting(text: string, at: number): string | null {
  for (const pattern of [ISSUE_URL, REFERENCE, MENTION]) {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    // Une adresse s'arrête avant la ponctuation qui finit la phrase, comme GitHub la lit.
    if (found) return pattern === ISSUE_URL ? found[0].replace(/[.,;:!?'"]+$/, "") : found[0];
  }
  return null;
}

/** Une clôture de bloc de code ouverte en première colonne : trois accents graves ou tildes au moins. */
const FENCE_OPEN = /^(`{3,}|~{3,})(.*)$/;

/**
 * Un texte Markdown du modèle (son résumé), rendu inerte. Un bloc de code ouvert en première colonne reste tel quel :
 * GitHub ne lit rien dedans, et il se ferme avant la suite du corps s'il ne l'était pas. Partout ailleurs, chaque ligne
 * passe par {@link inertLine} : les accents graves s'échappent (un code en ligne se lit avec ses accents), et les seuls
 * codes en ligne qui restent sont ceux qui tiennent une mention ou une référence.
 */
export function inertMarkdown(text: string): string {
  const lines = visibleText(text).split("\n");
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  for (const line of lines) {
    if (fence) {
      out.push(line);
      const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
      if (close?.[1] && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    if (open?.[1] && !(open[1][0] === "`" && (open[2] ?? "").includes("`"))) {
      fence = { char: open[1][0] ?? "`", length: open[1].length };
      out.push(line);
      continue;
    }
    out.push(inertLine(line));
  }
  if (fence) out.push(fence.char.repeat(fence.length));
  return out.join("\n");
}

/** Une ligne d'un texte que TaskForce compose (un titre, un nom), rendue inerte et sur une seule ligne. */
export function inertInline(text: string): string {
  return inertLine(visibleText(text).replace(/\s*\n\s*/g, " ").trim());
}

/**
 * La sortie des tests dans un bloc de code dont la clôture est plus longue que toute suite d'accents graves qu'elle
 * porte : rien ne la ferme avant sa fin, et GitHub ne lit rien dedans.
 */
export function codeBlock(text: string): string {
  const body = visibleText(text).replace(/\n+$/, "");
  const longest = Math.max(0, ...Array.from(body.matchAll(/`+/g), (m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${body}\n${fence}`;
}

/**
 * Un texte brut que GitHub lit pour ses références : un message de commit, le titre d'une pull request. Un accent grave
 * n'y protège rien. Une référence s'y casse d'un espace (`# 12`, `GH 12`), une adresse d'issue aussi (`issues/ 12`), et
 * une mention (`@ nom`), sauf collée à une lettre ou un chiffre ASCII, comme dans le corps : à la fusion, aucune issue ne
 * se ferme, et aucune ne se voit citée par un commit qu'une personne n'a pas écrit.
 */
export function inertPlain(text: string): string {
  return visibleText(text)
    .replace(/(https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull|discussions)\/)(\d)/gi, "$1 $2")
    .replace(/(?<![A-Za-z0-9])GH-(\d)/gi, "GH $1")
    .replace(/#(\d)/g, "# $1")
    .replace(/(?<![A-Za-z0-9])@([A-Za-z0-9])/g, "@ $1");
}

/** Le titre d'une pull request : sur une ligne, inerte, coupé à 200 unités sans couper une paire de substitution. */
export function pullRequestTitle(issueKey: string, title: string): string {
  const whole = inertPlain(`${issueKey}: ${title}`).replace(/\s*\n\s*/g, " ").trim();
  if (whole.length <= 200) return whole;
  const end = /[\uD800-\uDBFF]/.test(whole[199] ?? "") ? 199 : 200;
  return whole.slice(0, end);
}
