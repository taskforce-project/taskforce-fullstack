/**
 * Une commande de l'outil Bash, lue comme le shell de la personne la lit : bash, ou zsh, avec les options qu'elle leur donne,
 * que Claude Code reporte. Ce fichier est la liste de ce qu'on sait lire : des mots faits de caractères simples, de `'…'` et
 * de `"…"`, les séparateurs `&&`, `||`, `;`, `|` et le retour à la ligne, `2>&1`. Tout le reste rend la ligne entière
 * incertaine : aucune règle ne l'autorise, elle se demande. Un essai compare cette lecture à ces deux shells
 * (test/command-line.test.ts).
 */

/** Un mot, tel que le programme le reçoit : guillemets ôtés, morceaux collés réunis. */
export interface Word {
  text: string;
  /** `*`, `?` ou `[` hors guillemets : le shell met à sa place les noms de fichiers que le motif couvre. */
  pattern: boolean;
}

/** Une commande simple. */
export interface Command {
  /** Telle qu'elle est écrite, un seul blanc à la fois : ce que les règles lisent. Un heredoc y est `…`. */
  text: string;
  words: Word[];
  /** Ce qui la suit, `""` à la fin de la ligne. Un retour à la ligne vaut `;`. */
  then: "&&" | "||" | "|" | ";" | "";
}

export interface CommandLine {
  commands: Command[];
  /** Faux dès qu'une partie de la ligne ne se lit pas à coup sûr. */
  sure: boolean;
}

/**
 * Ce shell ne lit à coup sûr ni une lettre hors de l'ASCII, ni un heredoc dans `$(` : le bash d'un Mac (3.2) peut couper un mot
 * au milieu de l'une, et cherche la fin de l'autre sans savoir que c'est un texte ; dans une langue qui n'est pas en UTF-8, un
 * antislash peut être la fin d'une lettre. Claude Code prend le premier de ces shells.
 */
function readsOnlyAscii(): boolean {
  const { CLAUDE_CODE_SHELL, SHELL, LC_ALL, LC_CTYPE, LANG } = process.env;
  const shell = [CLAUDE_CODE_SHELL, SHELL].find((name) => /bash|zsh/.test(name ?? ""));
  return (process.platform === "darwin" && shell?.includes("bash") === true)
    || !/^(C|POSIX)?$|utf-?8/i.test(LC_ALL || LC_CTYPE || LANG || "");
}

const BLANKS = /[ \t]+/y;
const JOINT = /&&|\|\||\|(?!&)|;(?![;&|])/y;
/** `2>&1` : une sortie rejoint l'autre, aucun fichier n'est touché. On ne sait pas où mène un autre descripteur. */
const MERGED = /[12]?>&[12-](?=[ \t\n;|&]|$)/y;
/**
 * Après le programme, un mot qui commence par un nom suivi de `=` ou de `+=`, ou de `[` et plus loin d'un `=`, hors guillemets : avec
 * l'option `keyword` de bash (`set -k`), c'est une variable que le programme reçoit, pas un argument.
 */
const ASSIGNED = /^[A-Za-z_][A-Za-z0-9_]*(\+?=|\[[^]*=)/;
/** Ce que ni bash ni zsh ne changent, où que ce soit dans un mot. */
const PLAIN = /[\w./:,@%+^!-]+/y;
const LETTERS = /[^\x00-\x7f]+/y;
/** `stash@{0}`, `@{u}` : sans virgule ni `..`, seule une option de zsh (`BRACE_CCL`) les déplie, et l'`@` reste devant. */
const BRACED = /(?<=@)\{(?:[\w-]|\.(?!\.))*\}/y;
const SINGLE = /'([^']*)'/y;
const QUOTED = /[^"\\$`]+/y;
const ESCAPED = /\\(["\\$`])/y;
const HEREDOC = /\$\(cat <<(-?)(['"])(\w+)\2[ \t]*\n/y;
/** Claude Code écrit `/dev/null` à la place de ce `nul`, même dans un texte, avant de donner la ligne au shell. */
const REWRITTEN = />[ \t]*nul(?=\s|$|[|&;)])/i;
/** Un shell peut en perdre un, même dans un texte : Git Bash ôte les retours chariot. Et la moitié d'une lettre lui arrive changée. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff]/u;
const WINDOWS = process.platform === "win32";
/** Sous Windows, la ligne est un argument qu'un programme de Windows donne à Git Bash, qui y lit deux antislashs de suite pour un seul. */
const HALVED = /\\{2,}(?!["\\])/;
/**
 * Au-delà, une ligne ne se lit pas : le temps de la juger suit sa taille. La limite est plus basse sous Windows, où la ligne passe
 * aussi par Git Bash.
 */
const MAX_LINE = WINDOWS ? 4_096 : 16_384;

/**
 * La ligne arrive au shell telle qu'elle est écrite. Claude Code la donne entre guillemets simples : une apostrophe y prend cinq
 * caractères.
 */
function arrives(line: string): boolean {
  return line.replaceAll("'", `'"'"'`).length <= MAX_LINE && !CONTROL.test(line) && !REWRITTEN.test(line)
    && !(WINDOWS && HALVED.test(line));
}

/** Lit une ligne de commande. Ce qui ne se lit pas à coup sûr est découpé au mieux, pour les règles qui refusent. */
export function readCommand(given: string, onlyAscii: boolean = readsOnlyAscii()): CommandLine {
  const line = given.replaceAll("\r", "");
  const commands: Command[] = [];
  let sure = arrives(given) && !(onlyAscii && /[^\x00-\x7f]\\/.test(given));
  let text = "";
  let words: Word[] = [];
  let word: Word | null = null;
  let raw = ""; // le mot tel qu'il est écrit
  let at = 0;
  let endless = false; // un heredoc sans fin : inutile d'en chercher un autre

  const take = (form: RegExp): RegExpExecArray | null => {
    form.lastIndex = at;
    const found = form.exec(line);
    if (found) at = form.lastIndex;
    return found;
  };
  const add = (written: string, value: string, pattern = false): void => {
    if (!word) {
      words.push(word = { text: "", pattern: false });
      raw = "";
    }
    word.text += value;
    word.pattern ||= pattern;
    text += written;
    raw += written;
  };
  // Un mot finit : après le programme, une variable de bash ne se lit pas ({@link ASSIGNED}).
  const close = (): void => {
    if (word && words.length > 1 && ASSIGNED.test(raw)) sure = false;
    word = null;
  };
  const end = (then: Command["then"], newline = false): void => {
    close();
    const written = text.replace(/[ \t\n]+/g, " ").replace(/^ | $/g, "");
    if (written) commands.push({ text: written, words, then });
    // Une ligne vide, ou une commande qui continue à la ligne suivante, ne sont pas des commandes. Tout autre vide est une faute.
    else if (!newline) sure = false;
    text = "";
    words = [];
  };

  while (at < line.length) {
    const started = word as Word | null;
    let found: RegExpExecArray | null;
    if (take(BLANKS)) {
      text += " ";
      close();
    } else if (take(/\n/y)) {
      end(";", true);
    } else if ((found = take(JOINT))) {
      end(found[0] as Command["then"]);
    } else if (!started && (found = take(MERGED))) {
      text += found[0];
    } else if ((found = take(PLAIN) ?? take(BRACED))) {
      add(found[0], found[0]);
    } else if ((found = take(/[*?[\]]/y))) {
      add(found[0], found[0], found[0] !== "]");
    } else if ((found = take(SINGLE))) {
      add(found[0], found[1] ?? "");
      if (line[at] === "'") sure = false; // `''` peut être une apostrophe du texte (`RC_QUOTES` de zsh)
    } else if (line[at] === "\"") {
      at++;
      const inside = quoted();
      add(inside.written, inside.value);
    } else if (started && (found = take(/#/y) ?? ("=:'\"".includes(line.charAt(at - 1)) ? null : take(/[=~]/y)))) {
      // Au début d'un mot, `#` est un commentaire ; `~` un dossier personnel et, pour zsh, `=` un programme, là et après `=` ou
      // `:`. Des guillemets vides devant n'y changent rien pour zsh : après des guillemets, ils ne se lisent pas.
      add(found[0], found[0]);
    } else if (!onlyAscii && (found = take(LETTERS))) {
      add(found[0], found[0]);
    } else {
      sure = false;
      if (take(/\\\n/y)) continue; // une ligne coupée se recolle
      if ((found = take(/\\([^])/y))) add(found[0], found[1] ?? "");
      else if ((found = take(/\|&|;/y) ?? (line[at - 1] === ">" ? null : take(/&(?!>)/y)))) end(";");
      else add(line.charAt(at), line.charAt(at++));
    }
  }
  end("", true);
  // Une ligne qui finit par `&&`, `||` ou `|` attend une suite.
  if (!["", ";"].includes(commands.at(-1)?.then ?? "")) sure = false;
  return { commands, sure };

  /** La suite d'un `"`, jusqu'à celui qui le ferme. Un antislash n'y compte que devant `"`, `\`, `$` et l'accent grave. */
  function quoted(): { written: string; value: string } {
    let written = "\"";
    let value = "";
    while (at < line.length) {
      const from = at;
      let found: RegExpExecArray | null;
      if (take(/"/y)) return { written: `${written}"`, value };
      if ((found = take(QUOTED))) value += found[0];
      else if ((found = take(ESCAPED))) value += found[1] ?? "";
      else if (take(/\\(?!\n)/y)) value += "\\";
      else {
        const body = onlyAscii || endless ? null : heredoc();
        if (body !== null) {
          value += body;
          written += "…";
          continue;
        }
        sure = false;
        value += line.charAt(at++);
      }
      written += line.slice(from, at);
    }
    sure = false;
    return { written, value };
  }

  /**
   * `$(cat <<'EOF' … EOF)` entre guillemets doubles : un texte pris tel quel, la forme que Claude Code donne à un message de
   * commit. Il finit à la ligne qui est le délimiteur, seul ; une ligne qui n'en a que le début peut le finir aussi, selon le
   * shell : la forme ne se lit pas.
   */
  function heredoc(): string | null {
    const start = at;
    const opening = take(HEREDOC);
    if (!opening) return null;
    const [, dash, , delimiter = ""] = opening;
    const body: string[] = [];
    for (let next = line.indexOf("\n", at); next >= 0; next = line.indexOf("\n", at)) {
      const raw = line.slice(at, next);
      const own = dash ? raw.replace(/^\t+/, "") : raw;
      at = next + 1;
      if (own === delimiter) {
        if (!take(/[ \t]*\)/y)) break;
        while (body.at(-1) === "") body.pop();
        return body.join("\n");
      }
      if (own.trimStart().startsWith(delimiter)) break;
      body.push(own);
    }
    at = start;
    endless = true;
    return null;
  }
}

/** Au-delà, une ligne a trop de `cd` pour être suivie. */
const MAX_FOLDERS = 16;

/**
 * Les dossiers où chaque commande d'une ligne peut tourner, à partir de `start` ; null quand on ne le sait pas. `enter` dit où
 * mène un `cd`, ou null s'il ne se suit pas. Ce que `&&` joint à un `cd` ne part que s'il a réussi. Après un autre séparateur,
 * il a pu échouer ou ne pas partir, et dans un tube seul zsh garde le dossier du dernier : la suite est dans l'un ou l'autre.
 */
export function foldersOf(
  { commands, sure }: CommandLine, start: string | null, enter: (folder: string, cd: Command) => string | null,
): Array<readonly string[] | null> {
  let every: readonly string[] | null = sure && start !== null ? [start] : null; // où le shell peut être
  let here = every; // où part la commande
  return commands.map((command, i) => {
    const folders = here;
    const before = commands[i - 1]?.then ?? ";";
    if (command.words[0]?.text === "cd") {
      const led = folders?.map((folder) => enter(folder, command)).filter((folder) => folder !== null) ?? [];
      const followed = folders !== null && led.length === folders.length;
      every = followed && every ? [...new Set([...every, ...led])] : null;
      if (every && every.length > MAX_FOLDERS) every = null;
      here = every && command.then === "&&" && (before === "&&" || before === ";") ? led : every;
    } else if (command.then === "||" || command.then === ";") {
      here = every;
    }
    return folders;
  });
}
