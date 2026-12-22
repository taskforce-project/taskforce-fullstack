import { lstatSync, readdirSync, readlinkSync, realpathSync, type Dirent, type Stats } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Le fichier ou le dossier qu'un outil de Claude Code utilise, lu comme l'outil le lit : c'est ce chemin que les règles
 * jugent (facts.ts) et que la demande montre (stream.ts). Selon l'outil, Claude Code donne au hook un chemin déjà lu, ou ce
 * que l'agent a écrit : les deux se lisent ici de la même façon. Seul ce qui est dans la copie se lit sur le disque : un chemin
 * hors d'elle se juge sans être lu.
 */

/** Le poste où tournent le runner et Claude Code : le dossier personnel, et la façon d'y écrire un chemin. */
export interface Machine {
  home: string;
  windows: boolean;
}

/** Ce poste-ci. Claude Code reçoit l'environnement du runner (agentEnv) : le dossier personnel est le même. */
export function thisMachine(): Machine {
  return { home: homedir(), windows: process.platform === "win32" };
}

export interface ToolPath {
  /** Le chemin entier que l'outil utilise. */
  path: string;
  /** Faux quand on ne sait pas dire à coup sûr ce que ce chemin désigne : aucune règle ne l'autorise, il se demande. */
  sure: boolean;
}

/** `/c/notes`, la façon de Git Bash d'écrire `C:\notes`. */
export function fromGitBash(text: string, windows: boolean): string {
  const drive = windows ? /^\/([a-z])\//i.exec(text)?.[1] : undefined;
  return drive ? `${drive.toUpperCase()}:${text.slice(2)}` : text;
}

/** Des caractères que personne ne voit dans un nom, et qu'un disque de Mac (HFS+) ignore : git les écarte aussi. */
const UNSEEN = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/;

/**
 * Le chemin qu'un outil utilise pour `given`, depuis `cwd`, le dossier où Claude Code est à ce moment-là (une commande `cd`
 * le change). Comme la CLI 2.1.312 le lit, vérifié sous Windows : les blancs autour ne comptent pas ; `~` et `~/` sont le
 * dossier personnel ; sous Windows, `/c/notes` est `C:\notes` ; sans chemin, c'est `cwd`. Une variable d'environnement
 * reste un nom (`$types`).
 */
export function toolPath(given: string, cwd: string, machine: Machine = thisMachine()): ToolPath {
  const { join, parse, resolve } = machine.windows ? path.win32 : path.posix;
  const text = given.trim();
  if (!text) return { path: cwd, sure: true };
  const whole = text === "~" ? machine.home
    : text.startsWith("~/") ? join(machine.home, text.slice(2)) : resolve(cwd, fromGitBash(text, machine.windows));
  // Un autre `~` (`~nom`, `~\notes`) est un dossier personnel pour d'autres programmes, pas pour Claude Code.
  let sure = !/^~(?!$|\/)/.test(text) && !text.includes("\0") && !UNSEEN.test(text);
  if (machine.windows) {
    // `D:notes` part du dossier courant de ce lecteur-là, propre à chaque programme. Et Windows ne lit pas tel quel un nom
    // qui finit par un point ou une espace, ni un nom qui porte un « : ».
    const names = whole.slice(parse(whole).root.length).split("\\");
    sure &&= !/^[a-z]:(?![\\/])/i.test(text) && !names.some((name) => /[. ]$|:/.test(name));
  }
  return { path: whole, sure };
}

/**
 * L'autre nom que Read essaie quand il ne trouve pas une capture d'écran de Mac : devant `AM.png` ou `PM.png`, l'espace fine
 * insécable au lieu de l'ordinaire, ou l'inverse. null pour tout autre fichier.
 */
export function otherScreenshot(file: string): string | null {
  const [, space, end] = /.([ \u202f])([AP]M\.png)$/.exec(path.basename(file)) ?? [];
  return space && end ? file.replace(space + end, (space === " " ? "\u202f" : " ") + end) : null;
}

const WINDOWS = process.platform === "win32";

/** Au-delà, une suite de liens ne mène nulle part. */
const MAX_LINKS = 40;
/** Aucun fichier d'un dépôt n'a un chemin plus long : au-delà, il ne se suit pas, et se demande. */
export const MAX_PATH = 4_096;
/** Le plus long chemin que le système lit d'un coup, en octets. */
const SYSTEM_PATH = process.platform === "linux" ? 4_095 : 1_023;

/** Les noms qu'on peut encore chercher sur le disque ; sans limite hors de {@link atMost}. */
let left = Infinity;
/** Les copies déjà lues pendant {@link atMost} : le disque ne les change pas le temps d'un jugement. */
let copies: Map<string, Copy> | null = null;

/**
 * Fait `judge` en cherchant au plus tant de noms sur le disque : au-delà, {@link entryAt} lève. Le temps de juger suit ainsi la
 * taille de ce qu'on juge.
 */
export function atMost<T>(names: number, judge: () => T): T {
  const [before, known] = [left, copies];
  left = Math.min(names, before);
  copies = known ?? new Map();
  try {
    return judge();
  } finally {
    [left, copies] = [before, known];
  }
}

function count(names: number): void {
  left -= names;
  if (left < 0) throw new Error("too many names to look for");
}

/**
 * Ce qui porte ce nom, un lien compris ; undefined quand rien ne le porte. Lève quand on ne sait pas le dire : un chemin trop long
 * pour que le système le lise d'un coup, un nom qui n'est pas du texte, que Node rend
 * déformé (U+FFFD), ou trop de noms à chercher ({@link atMost}).
 */
export function entryAt(file: string): Stats | undefined {
  count(1);
  if (file.includes("\ufffd")) throw new Error("a name that is not text");
  try {
    return lstatSync(file, { throwIfNoEntry: false });
  } catch (error) {
    // Rien n'est sous un fichier, et rien ne porte un nom trop long dans un chemin qui ne l'est pas.
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOTDIR" || (code === "ENAMETOOLONG" && Buffer.byteLength(file) <= SYSTEM_PATH)) return undefined;
    throw error;
  }
}

/** Les noms d'un dossier ; aucun s'il n'est pas là : le shell laisse alors le motif tel quel. Lève comme {@link entryAt}. */
export function namesIn(folder: string): Dirent[] {
  let names: Dirent[] = [];
  try {
    if (entryAt(folder)) names = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (!/^ENO(ENT|TDIR)$/.test((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
  count(names.length);
  return names;
}

/** Les caractères que Windows refuse dans un nom, hors du « : » d'un lecteur. */
const REFUSED = /["*<>?|]|(?<!^[a-z]):/gi;

/**
 * Un chemin écrit dans une commande et lu depuis `base`, de chaque façon dont ses programmes le lisent. Sous Windows, un
 * programme de Windows ne voit ni point ni espace à la fin d'un nom ; un programme de Git Bash range en U+F000 et au-delà les
 * caractères que Windows refuse, et prend `nom.exe` quand `nom` n'est pas là. Seule la copie se lit pour savoir lequel est là :
 * hors d'elle, ou quand un lien en sort, les deux se jugent.
 */
export function readings(text: string, base: string, workDir: string): string[] {
  if (!WINDOWS) return [text];
  const bash = text.replace(REFUSED, (c) => String.fromCharCode(0xf000 + c.charCodeAt(0)));
  const exe = `${bash}.exe`;
  const [named, other] = [bash, exe].map((name) => reached(path.resolve(base, name), workDir, workDir, name));
  const run = named?.found ? [bash] : other?.found ? [exe] : other?.inside ? [bash] : [bash, exe];
  return [...new Set([text, text.replace(/(?<=[^\\/. ])[. ]+(?=[\\/]|$)/g, ""), ...run])];
}

/** Les noms d'un chemin, sans les vides ni les `.`, qui ne mènent pas ailleurs. */
function namesOf(text: string): string[] {
  return text.split(WINDOWS ? /[\\/]/ : "/").filter((name) => name !== "" && name !== ".");
}

/** Sous Windows, ni le sens des barres ni la casse des lettres de l'ASCII ne changent un nom : le reste, si. */
function folded(text: string): string {
  return WINDOWS ? text.replace(/\//g, "\\").replace(/[a-z]+/g, (letters) => letters.toUpperCase()) : text;
}

/** Un chemin sans la barre qui le finit, sauf la racine. */
function trimmed(file: string): string {
  const { root } = path.parse(file);
  return file.length > root.length ? file.replace(/[\\/]+$/, "") : file;
}

/** Une racine comme le disque la lit : `C:`, `\\\\poste\\partage` ; vide pour `/`. */
const rootOf = (root: string): string => folded(root).replace(/[\\/]+$/, "");

/**
 * Le chemin que le disque garde pour un chemin qu'aucun lien ne traverse plus (la copie, ou ce qu'on y a suivi) : noms courts et
 * casse tels qu'il les écrit. Ce qui n'est pas encore là garde son nom.
 */
function canonical(file: string): string {
  for (const real of [realpathSync.native, realpathSync]) {
    try {
      return real(file);
    } catch {
      // un disque qui ne sait pas répondre à cette lecture-là : la suivante
    }
  }
  const parent = path.dirname(file);
  return parent === file ? file : path.join(canonical(parent), path.basename(file));
}

/** La copie, telle que le runner la donne et telle que le disque la garde : un chemin y tombe s'il commence par l'une ou l'autre. */
export interface Copy {
  given: string;
  real: string;
}

export function copyAt(workDir: string): Copy {
  const given = path.resolve(workDir);
  const known = copies?.get(given);
  if (known) return known;
  const copy = { given, real: canonical(given) };
  copies?.set(given, copy);
  return copy;
}

/**
 * Les noms qui suivent la copie dans `file`, un chemin entier tel qu'il est écrit, `..` compris ; null quand il ne commence pas par
 * elle. Un tel chemin est hors de la copie, et rien ne s'en lit. Sous Windows, un lecteur ou un partage ne change pas avec la casse ;
 * un nom non plus, sauf si le disque dit que ce n'est pas la copie : un dossier peut faire compter la casse.
 */
export function inCopy(file: string, copy: Copy): string[] | null {
  const { root } = path.parse(file);
  const names = namesOf(file.slice(root.length));
  for (const at of new Set([copy.given, copy.real])) {
    const own = path.parse(at).root;
    const mine = namesOf(at.slice(own.length));
    const head = names.slice(0, mine.length);
    if (rootOf(root) !== rootOf(own) || head.length < mine.length || head.some((name, i) => folded(name) !== folded(mine[i] ?? ""))) continue;
    if (head.every((name, i) => name === mine[i]) || canonical(path.join(root, ...head)) === copy.real) return names.slice(mine.length);
  }
  return null;
}

/** Là où des noms mènent, et si quelque chose y est : un chemin qui sort de la copie n'est pas lu jusqu'au bout. */
interface Reached extends Place {
  found: boolean;
}

/**
 * Où mènent `names` depuis la copie, comme le disque les suit : chaque lien se lit avant d'être suivi, et un `..` remonte de là où
 * mène un lien, pas du dossier qui le porte. Au-dessus de la copie, seul le chemin qui la porte se suit, sans rien lire : dès que les
 * noms en sortent, c'est là où ils mènent, tels qu'ils sont écrits. Lève quand le système ne sait pas le dire ({@link entryAt}), et
 * quand les liens ne mènent nulle part.
 */
function walk(copy: Copy, names: readonly string[]): Reached {
  const todo = [...names].reverse(); // le prochain nom est le dernier
  const away = (from: string): Reached => ({ path: trimmed(path.join(from, ...[...todo].reverse())), inside: false, found: false });
  const { root } = path.parse(copy.real);
  const line = namesOf(copy.real.slice(root.length)); // les dossiers qui mènent à la copie
  let above = 0; // combien de ces dossiers au-dessus d'elle
  let at = copy.real;
  let links = 0;
  for (let name = todo.pop(); name !== undefined; name = todo.pop()) {
    if (above > 0) {
      const over = path.join(root, ...line.slice(0, line.length - above));
      const own = line[line.length - above] ?? "";
      if (name === "..") above = Math.min(above + 1, line.length);
      else if (name === own || (folded(name) === folded(own) && canonical(path.join(over, name)) === path.join(over, own))) above -= 1;
      else return away(path.join(over, name));
      continue;
    }
    if (name === "..") {
      if (at === copy.real) above = 1;
      else at = path.dirname(at);
      continue;
    }
    const next = path.join(at, name);
    const entry = entryAt(next);
    if (entry === undefined) {
      // Rien ne porte ce nom : la suite se lit telle qu'elle est écrite (et peut sortir de la copie : {@link reached}).
      const rest = path.join(next, ...[...todo].reverse());
      return { path: path.join(canonical(at), path.relative(at, rest)), inside: true, found: false };
    }
    if (!entry.isSymbolicLink()) {
      at = next;
      continue;
    }
    if (++links > MAX_LINKS) throw new Error("too many links");
    const target = readlinkSync(next);
    // `D:nom` part du dossier courant de ce lecteur-là, propre à chaque programme.
    if (WINDOWS && /^[a-z]:(?![\\/])/i.test(target)) throw new Error("a link that leads where each program reads it its own way");
    if (!path.parse(target).root) {
      todo.push(...namesOf(target).reverse()); // depuis le dossier qui porte le lien
      continue;
    }
    // Sous Windows, `\\nom` part de la racine du lecteur du lien.
    const whole = WINDOWS && /^[\\/](?![\\/])/.test(target) ? path.parse(at).root.replace(/[\\/]+$/, "") + target : target;
    const inner = inCopy(whole, copy);
    if (inner === null) return away(whole);
    todo.push(...[...inner].reverse());
    at = copy.real;
  }
  if (above > 0) return away(path.join(root, ...line.slice(0, line.length - above)));
  return { path: canonical(at), inside: true, found: true };
}

/**
 * Où tombe un fichier : dans la copie, son chemin relatif en barres obliques (`.` pour elle) ; dehors, son chemin entier, tel
 * qu'il est écrit ou là où mène le lien de la copie qu'il traverse, sans rien lire au-delà.
 */
export interface Place {
  path: string;
  inside: boolean;
}

/** Où tombe `file`, un chemin entier, liens de la copie suivis ; dehors quand le système ne sait pas le suivre. */
export function place(file: string, workDir: string): Place {
  const { path: at, inside } = reached(path.resolve(workDir, file), workDir, workDir, file);
  return { path: at, inside };
}

/** Où tombe `file`, lu depuis `base`, comme le disque le suit : un `..` qui suit un lien remonte de là où il mène. */
export function followed(file: string, workDir: string, base: string): Place {
  const { path: at, inside } = reached(file, workDir, base, path.resolve(base, file));
  return { path: at, inside };
}

function reached(file: string, workDir: string, base: string, shown: string): Reached {
  const away: Reached = { path: shown, inside: false, found: false };
  if (shown.length > MAX_PATH || (!WINDOWS && Buffer.byteLength(shown) > SYSTEM_PATH)) return away;
  try {
    const copy = copyAt(workDir);
    const names = path.isAbsolute(file) ? inCopy(file, copy) : inCopy(path.resolve(base), copy)?.concat(namesOf(file)) ?? null;
    if (names === null) return away;
    const at = walk(copy, names);
    const rel = path.relative(copy.real, at.path);
    if (!at.inside || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return { ...at, inside: false, found: false };
    return { path: rel.split(path.sep).join("/") || ".", inside: true, found: at.found };
  } catch {
    return away;
  }
}
