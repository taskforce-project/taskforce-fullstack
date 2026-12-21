import { lstatSync, readdirSync, readlinkSync, realpathSync, type Dirent, type Stats } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Le fichier ou le dossier qu'un outil de Claude Code utilise, lu comme l'outil le lit : c'est ce chemin que les règles
 * jugent (facts.ts) et que la demande montre (stream.ts). Selon l'outil, Claude Code donne au hook un chemin déjà lu, ou ce
 * que l'agent a écrit : les deux se lisent ici de la même façon.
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

/**
 * Un chemin du réseau ou d'un périphérique (`\\serveur\partage`, `\\?\…`), sauf sur le partage de la copie. Il est hors de la
 * copie, et ne se suit pas pour être jugé ni montré.
 */
export function elsewhere(file: string, workDir: string): boolean {
  return process.platform === "win32" && /^[\\/]{2}/.test(file)
    && path.parse(file).root.toLowerCase() !== path.parse(path.resolve(workDir)).root.toLowerCase();
}

/** Au-delà, une suite de liens ne mène nulle part. */
const MAX_LINKS = 40;
/** Aucun fichier d'un dépôt n'a un chemin plus long : au-delà, il ne se suit pas, et se demande. */
export const MAX_PATH = 4_096;
/** Le plus long chemin que le système lit d'un coup, en octets. */
const SYSTEM_PATH = process.platform === "linux" ? 4_095 : 1_023;

/** Les noms qu'on peut encore chercher sur le disque ; sans limite hors de {@link atMost}. */
let left = Infinity;

/**
 * Fait `judge` en cherchant au plus tant de noms sur le disque : au-delà, {@link entryAt} lève. Le temps de juger suit ainsi la
 * taille de ce qu'on juge.
 */
export function atMost<T>(names: number, judge: () => T): T {
  const before = left;
  left = Math.min(names, before);
  try {
    return judge();
  } finally {
    left = before;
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
 * caractères que Windows refuse, et prend `nom.exe` quand `nom` n'est pas là.
 */
export function readings(text: string, base: string): string[] {
  if (process.platform !== "win32") return [text];
  const bash = text.replace(REFUSED, (c) => String.fromCharCode(0xf000 + c.charCodeAt(0)));
  const named = [bash, `${bash}.exe`].find((name) => entryAt(path.resolve(base, name))) ?? bash;
  return [...new Set([text, text.replace(/(?<=[^\\/. ])[. ]+(?=[\\/]|$)/g, ""), named])];
}

/**
 * Le chemin réel : liens et jonctions suivis, noms courts et casse tels que le disque les garde. Pour ce qui n'existe pas
 * encore, celui du plus proche parent qui existe, ou de là où mène un lien. Lève quand le système ne sait pas le dire (entryAt).
 */
export function realPath(file: string, links = 0): string {
  const parent = path.dirname(file);
  const entry = parent === file ? null : entryAt(file);
  if (entry !== undefined) {
    for (const real of [realpathSync.native, realpathSync]) {
      try {
        return real(file);
      } catch {
        // un lien vers ce qui n'existe pas, ou un disque qui ne sait pas répondre à cette lecture-là : la suivante
      }
    }
    if (entry === null) return file;
    if (entry.isSymbolicLink()) {
      if (links === MAX_LINKS) throw new Error("too many links");
      count(20); // les deux lectures d'un lien qui ne mène nulle part prennent le temps de vingt noms
      return realPath(path.resolve(realPath(parent, links), readlinkSync(file)), links + 1);
    }
  }
  return path.join(realPath(parent, links), path.basename(file));
}

/** Où tombe un fichier : dans la copie, son chemin relatif en barres obliques (`.` pour elle) ; dehors, son chemin réel entier. */
export interface Place {
  path: string;
  inside: boolean;
}

/** Où tombe `file`, un chemin entier, liens suivis ; dehors quand le système ne sait pas le suivre. */
export function place(file: string, workDir: string): Place {
  if (file.length > MAX_PATH || elsewhere(file, workDir)) return { path: file, inside: false };
  try {
    const target = realPath(path.resolve(workDir, file));
    const rel = path.relative(realPath(path.resolve(workDir)), target);
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return { path: target, inside: false };
    return { path: rel.split(path.sep).join("/") || ".", inside: true };
  } catch {
    return { path: file, inside: false };
  }
}
