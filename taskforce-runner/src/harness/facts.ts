import { statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { foldersOf, readCommand, type Command, type Word } from "./command-line.js";
import { secretIn, type Facts } from "./engine/rules-engine.js";
import { atMost, copyAt, entryAt, followed, fromGitBash, inCopy, MAX_PATH, namesIn, otherScreenshot, place, readings, toolPath, type Place } from "./tool-path.js";
import { STAYS_IN_COPY } from "./verifier/commands.js";
import { hostOf, parsedUrl, sourceOf, type ProvidedSource } from "./verifier/sources.js";

/**
 * Ce qu'on sait d'une action de Claude Code avant qu'elle parte, pour la juger (contracts/README.md). Une action qu'on
 * ne sait pas décrire n'a pas de classe : aucune règle ne la couvre, elle est donc demandée (invariant 3).
 */

/**
 * Outils internes de Claude Code, sans effet hors de la session : ni fichier, ni réseau, ni commande. Ce sont la tenue de la
 * session et ce que rend une tâche en arrière-plan, dont le lancement a été jugé : la liste de ce qui reste dans la copie les
 * dit ({@link STAYS_IN_COPY}), ici ils passent sans faits, donc sans carte.
 */
export const INTERNAL_TOOLS: ReadonlySet<string> = new Set([...STAYS_IN_COPY.session, ...STAYS_IN_COPY.background]);

/** Outils MCP de TaskForce (serveur `taskforce`) et l'action que chacun fait. */
export const TASKFORCE_TOOLS: Readonly<Record<string, string>> = {
  get_issue: "issue.read",
  list_projects: "issue.read",
  list_issues: "issue.read",
  list_issue_statuses: "issue.read",
  list_my_issues: "issue.read",
  workspace_kpis: "issue.read",
  brain_search: "knowledge.search",
  add_comment: "comment.create",
  create_issue: "issue.create",
  update_issue: "issue.update",
  // Cocher une ligne de la checklist change l'issue, et se défait d'un geste : la règle update-issue le permet (R77).
  check_checklist_item: "issue.update",
  // Les gestes de la conversation (ADR-024) : confier une issue lance une mission, lire la sienne ne change rien.
  delegate_issue: "mission.start",
  get_mission: "issue.read",
  // Supprimer une issue ne se défait pas : la règle delete-issue la demande.
  delete_issue: "issue.delete",
  // Créer un projet, geste du MCP depuis R115 (séance n°17) : hors de la portée d'une mission, jamais proposé à l'agent.
  create_project: "project.create",
};

/**
 * Les actions de TaskForce qui y changent quelque chose : la porte en compte le nombre sur une mission, et demande
 * au-delà d'un plafond (R110, séance n°16 ; approvals.ts).
 */
export const TASKFORCE_CHANGES: ReadonlySet<string> = new Set(["issue.update", "issue.create", "comment.create", "project.create"]);

/** Un outil MCP de TaskForce qui y change quelque chose (une issue, sa checklist, un commentaire, une issue créée). */
export function changesTaskForce(toolName: string): boolean {
  const name = /^mcp__taskforce__([a-z_]+)$/.exec(toolName)?.[1];
  return name !== undefined && Object.hasOwn(TASKFORCE_TOOLS, name)
    && TASKFORCE_CHANGES.has(TASKFORCE_TOOLS[name] ?? "");
}

const FILE_TOOLS: Record<string, string> = {
  Read: "file.read",
  Glob: "file.search",
  Grep: "file.search",
  Edit: "file.write",
  MultiEdit: "file.write",
  Write: "file.write",
  NotebookEdit: "file.write",
};

/**
 * Une action qu'on ne sait pas borner (commande incertaine, chemin hors de la copie) : les règles qui refusent s'y
 * appliquent, celles qui autorisent non. Au mieux, elle est demandée.
 */
function unbounded(facts: Facts): Facts[] {
  const { action: _action, ...rest } = facts;
  return [facts, rest];
}

const WINDOWS = process.platform === "win32";

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Un chemin écrit dans une commande, tel que cette machine le lit ; null quand Git Bash et Windows ne le lisent pas au même
 * endroit : `/nom`, sans lecteur, et `D:nom`, sans barre ; ni un chemin du réseau ou d'un périphérique, `//nom` ou `\\\\nom`, qui
 * est hors de la copie.
 */
function written(text: string): string | null {
  const path = fromGitBash(text, WINDOWS);
  return WINDOWS && /^([a-z]:(?![\\/])|[\\/])/i.test(path) ? null : path;
}

/**
 * Un chemin écrit dans une commande, lu depuis `base`, tombe dans la copie, de chaque façon de le lire : tel qu'il est écrit, et
 * tel que le disque le suit. Les programmes de Git Bash font l'un, ceux de Windows l'autre. Un chemin qui ne commence pas par
 * la copie est hors d'elle, sans être lu (tool-path.ts).
 */
function fallsInCopy(text: string, workDir: string, base: string): boolean {
  const path = written(text);
  return path !== null && path.length <= MAX_PATH && readings(path, base, workDir).every((read) => locate(workDir, read, base).bounded
    && (!/[^\\/][\\/]+\.\.([\\/]|$)/.test(read) || bounded(followed(read, workDir, base)).bounded));
}

/** Ce qui fait d'un mot autre chose qu'un nom du dossier : une barre, `~`, et sous Windows un lecteur. */
const PATH_LIKE = WINDOWS ? /[\\/~]|^[a-z]:/i : /[\\/~]/;

/**
 * Un texte qui désigne un chemin hors de la copie, lu depuis `base` : absolu, `~`, qui remonte par `..`, dans `.git`, ou
 * un nom nu qui est un lien du dépôt vers l'extérieur.
 */
function pointsOutside(text: string, workDir: string, base: string): boolean {
  if (!PATH_LIKE.test(text) && !text.startsWith("..")
    && !readings(text, base, workDir).some((name) => /^\.git$/i.test(name) || entryAt(join(base, name))?.isSymbolicLink())) return false;
  return text.startsWith("~") || !fallsInCopy(text, workDir, base);
}

/** Les noms cherchés sur le disque pour une ligne, au plus, de tous les dossiers où elle peut tourner : au-delà, elle se demande. */
const MAX_NAMES = 10_000;

/** Une option courte plus longue que tout nom de fichier se demande sans lire le disque. */
const MAX_OPTION = 257;

/**
 * Le début d'un nom, sans sa casse, jusqu'à sa première lettre hors de l'ASCII. Au-delà, c'est le shell qui dit si deux noms commencent
 * pareil : la casse d'une lettre, son accent à part ou non, et le caractère refusé par Windows qu'elle remplace (readings).
 */
const known = (name: string): string => (/^[\x00-\x7f]*/.exec(name)?.[0] ?? "").toLowerCase();

/**
 * Un motif, coupé aux barres et lu depuis `folder`, un dossier de la copie, couvre un `.git` ou un lien qui mène hors de la copie,
 * ou en sort par un `..` après un lien. Un nom compte dès qu'il a le début du motif : la suite dépend des options du shell, comme
 * les noms cachés, ou `**`, qui entre partout.
 */
function coversOutside(folder: string, parts: readonly string[], workDir: string): boolean {
  const [part, ...rest] = parts;
  if (part === undefined) return false;
  const through = (next: string): boolean => coversOutside(next, rest, workDir);
  const outside = (next: string): boolean => !locate(workDir, next).bounded;
  if (part === "..") {
    const at = place(folder, workDir);
    if (!at.inside) return true;
    const parent = dirname(join(workDir, at.path));
    return outside(parent) || through(parent);
  }
  const start = part.search(/[*?[]/);
  if (start < 0) {
    return readings(part, folder, workDir).map((name) => join(folder, name))
      .some((next) => entryAt(next) !== undefined && (outside(next) || through(next)));
  }
  const lead = known(part.slice(0, start));
  const tail = (/[^*?[\]\x80-\uffff]*$/.exec(part.slice(-5))?.[0] ?? "").toLowerCase(); // un de plus que « .git »
  return (part.includes("**") && through(folder)) || namesIn(folder).some((entry) => {
    const name = known(entry.name);
    if (!name.startsWith(lead) && (name.length === entry.name.length || !lead.startsWith(name))) return false;
    if (/^\.git$/i.test(entry.name)) return ".git".endsWith(tail);
    const link = entry.isSymbolicLink();
    if (!link && !entry.isDirectory()) return false;
    const next = join(folder, entry.name);
    // `**` n'entre pas par les liens ; `***` si, pour zsh.
    return (link && outside(next)) || through(next) || (part.includes(link ? "***" : "**") && coversOutside(next, parts, workDir));
  });
}

/**
 * Un mot qui peut sortir de la copie, ou qui ne se lit pas sans les noms des fichiers : un motif en tête de mot, ou dans le
 * nom d'une option, peut devenir une option par l'un d'eux, et dans un nom qui commence par un point il peut couvrir `..` ou
 * `.git`. Un autre motif se juge par les noms qu'il couvre. `--output` écrit là où il le dit. Une option courte peut porter sa
 * valeur collée (`-fFICHIER`) : sans les options du programme, on ne sait pas où elle commence, et chaque suite possible après
 * la première lettre se lit comme un chemin, comme la valeur de `--clé=valeur`.
 */
function leaves({ text, pattern }: Word, workDir: string, base: string): boolean {
  if (pattern && (/^(-[^=*?[]*)?[*?[]/.test(text) || /(^|\/)\.[^/]*[*?[]/.test(text))) return true;
  if (text.startsWith("--output")) return true;
  if (pointsOutside(/^--[^=]+=/.test(text) ? text.slice(text.indexOf("=") + 1) : text, workDir, base)) return true;
  if (pattern) {
    const parts = written(text)?.split("/");
    if (!parts) return true;
    const first = parts.findIndex((part) => /[*?[]/.test(part));
    const lead = parts.slice(0, first).join("/");
    // Le dossier d'où le motif part, tel qu'il est écrit et tel que le disque le suit : de la copie, ou le motif en sort.
    const starts = readings(lead, base, workDir).flatMap((read) => [place(resolve(base, read), workDir), followed(read, workDir, base)]);
    if (starts.some((at) => !at.inside)) return true;
    const folders = new Set(starts.map((at) => join(workDir, at.path)));
    if ([...folders].some((folder) => coversOutside(folder, parts.slice(first), workDir))) return true;
  }
  if (!/^-[^-]/.test(text)) return false;
  // Chaque suite se lit comme un chemin, absolu après une barre. Une option plus longue que tout nom se demande sans lire le disque.
  if (text.length > MAX_OPTION) return true;
  for (let i = 2; i < text.length; i++) if (pointsOutside(text.slice(i), workDir, base)) return true;
  return false;
}

/** Les options de `git commit` qui ne prennent pas de valeur : après elles vient encore une option. */
const COMMIT_FLAGS = /^(-[aqsnv]+|--(all|quiet|signoff|no-verify|verbose|amend|no-edit|allow-empty))$/;

/** Les mots d'un `git commit` qui sont son message (`-m`, `--message`) : un texte, qui ne désigne aucun fichier. */
function commitMessages(words: readonly Word[]): ReadonlySet<Word> {
  const messages = new Set<Word>();
  if (words[0]?.text !== "git" || words[1]?.text !== "commit") return messages;
  for (let i = 2; i < words.length; i++) {
    const own = words[i];
    const message = /^(-[aqsnv]*m|--message)$/.test(own?.text ?? "") ? words[++i] : own;
    if (!own || !message || own.pattern || message.pattern) break;
    if (message !== own || /^(-[aqsnv]*m|--message=)/.test(own.text)) messages.add(message);
    else if (!COMMIT_FLAGS.test(own.text)) break;
  }
  return messages;
}

/**
 * Où mène un `cd`, depuis un dossier de la copie (`.` pour elle) ; null quand il ne se suit pas : sans cible écrite (`cd` seul,
 * `cd -`), hors de la copie, par un lien ou un autre nom, dont le shell se souvient à sa façon, ou vers un dossier qui n'est pas
 * là : une option du shell, ou un `cd` que la personne a remplacé, va alors le chercher ailleurs.
 */
function entered(workDir: string, folder: string, { words }: Command): string | null {
  const target = words[1];
  if (!target || words.length > 2 || target.pattern || !target.text || /^[-+~]/.test(target.text)) return null;
  const base = join(workDir, folder);
  const path = written(target.text);
  if (path === null || path.length > MAX_PATH) return null;
  try {
    // Le nom que le shell garde du dossier, depuis la copie ; null hors d'elle, sans rien lire.
    const named = inCopy(resolve(base, path), copyAt(workDir))?.join("/");
    if (named === undefined) return null;
    const at = bounded(followed(path, workDir, base));
    return at.bounded && at.path === (named || ".") && isFolder(join(workDir, at.path)) ? at.path : null;
  } catch {
    return null; // le système ne sait pas le suivre
  }
}

/**
 * Un `HEAD` entre un dossier de la copie et sa racine (exclue). Git travaille sur le dépôt le plus proche en remontant les
 * dossiers, et seul celui de la copie est celui de la mission. Un lien compte, même sans cible ; un dossier de ce nom, non.
 */
function underAnotherHead(workDir: string, folder: string): boolean {
  const names = folder === "." ? [] : folder.split("/");
  return names.some((_, i) => entryAt(join(workDir, ...names.slice(0, i + 1), "HEAD"))?.isDirectory() === false);
}

/**
 * Avec ces options, un programme entre par les liens qu'il croise, ou lit des fichiers que la ligne ne nomme pas : ce qu'il lit ne se
 * borne pas. Une option longue s'abrège.
 */
const UNBOUNDED: ReadonlyMap<string, RegExp> = new Map([
  ["grep", /^(-[^-]*[RS]|--der)/], ["diff", /^(-[^-]*r|--(rec|fr|to))/], ["ls", /^(-[^-]*L|--der)/], ["wc", /^--f/],
]);

/**
 * Une commande simple se borne à son nom, à ses arguments et au dossier où elle part : `npm test --prefix ../ailleurs` ou
 * `npm run build -- --outDir ../../x` portent le nom d'une commande permise mais travaillent hors de la copie.
 */
function staysInCopy(command: Command, workDir: string, folder: string): boolean {
  const program = command.words[0]?.text ?? "";
  if (program === "cd") return entered(workDir, folder, command) !== null;
  if (command.words.some(({ text }) => UNBOUNDED.get(program)?.test(text))) return false;
  const messages = commitMessages(command.words);
  // `diff` lit les fichiers d'un dossier qu'on lui donne, par leurs liens : comme un motif qui les couvre.
  const within = program === "diff"
    ? command.words.map(({ text }) => ({ text: `${text.startsWith("-") ? "./" : ""}${text}/*`, pattern: true }))
    : [];
  try {
    return !(program === "git" && underAnotherHead(workDir, folder))
      && [...command.words, ...within].every((word) => messages.has(word) || !leaves(word, workDir, join(workDir, folder)));
  } catch {
    return false; // le système ne sait pas lire un des chemins, ou la ligne en fait trop chercher : elle se demande
  }
}

/** Les commandes d'une ligne, et les dossiers de la copie où chacune peut tourner ; null quand on ne le sait pas. */
export function commandsIn(line: string, workDir: string, cwd: string): Array<{ command: Command; folders: readonly string[] | null }> {
  const read = readCommand(line);
  const start = locate(workDir, cwd);
  const folders = foldersOf(read, start.bounded ? start.path : null, (folder, cd) => entered(workDir, folder, cd));
  return read.commands.map((command, i) => ({ command, folders: folders[i] ?? null }));
}

/** Les faits d'une ligne de commande, depuis `cwd`, le dossier où elle part : chaque commande se juge seule, partout où elle peut tourner. */
function shellFacts(line: string, workDir: string, cwd: string): Facts[] {
  return atMost(MAX_NAMES, () => commandsIn(line, workDir, cwd).flatMap(({ command, folders }) => {
    // `git commit` reste dans la copie : action à part entière, couverte par sa règle.
    const facts: Facts = { action: /^git commit( |$)/.test(command.text) ? "git.commit" : "shell", tool: "Bash", command: command.text };
    return folders?.every((folder) => staysInCopy(command, workDir, folder)) ? [facts] : unbounded(facts);
  }));
}

/**
 * Où tombe un chemin lu depuis `base` (la copie par défaut), liens suivis : relatif à la copie quand il y est, absolu
 * sinon, en barres obliques. Un `.git`, à toute profondeur et quelle que soit sa casse, est dans la copie mais n'est pas le
 * travail de l'agent : un hook ou un `core.fsmonitor` écrit là s'exécuterait au prochain commit.
 */
function locate(workDir: string, path: string, base: string = workDir): { path: string; bounded: boolean } {
  return bounded(place(resolve(base, path), workDir));
}

/** Là où tombe un chemin, en barres obliques, et s'il est le travail de l'agent : dans la copie, hors de son `.git`. */
function bounded(at: Place): { path: string; bounded: boolean } {
  return { path: at.path.split("\\").join("/"), bounded: at.inside && !/(^|\/)\.git(\/|$)/i.test(at.path) };
}

/** Un motif de recherche qui vise hors de la copie (`/home/**`, `~/.ssh/*`, `../**`). */
function escapes(pattern: string): boolean {
  return isAbsolute(pattern) || pattern.startsWith("~") || pattern.split(/[\\/]/).includes("..");
}

/** Les outils qui ne font que lire dans la copie : ce qu'ils portent ne part nulle part. */
const LOCAL_READS: ReadonlySet<string> = new Set(["Read", "Glob", "Grep"]);

/**
 * Ce qui part à TaskForce à la place d'un texte qui porte un secret : un fait, le texte de la chronologie ou d'une décision.
 * Un secret ne sort pas, pas même par le dossier (R157).
 */
export const WITHHELD = "[TaskForce withheld this text: it carries a secret]";

/** Un texte tel qu'il part à TaskForce : retenu entier s'il porte un secret d'un format reconnu, lui-même sinon. */
export function withhold(text: string): string {
  return secretIn(text) ? WITHHELD : text;
}

/** Ce que l'URL standard retire d'une adresse avant de la lire : les tabulations, les sauts de ligne, les retours chariot. */
const DROPPED_FROM_ADDRESS = /[\t\n\r]/;

/**
 * Une adresse du web porte un secret : telle qu'écrite, ou telle qu'elle part (R159 de #570, B1). L'URL standard, que
 * suivent les clients HTTP, retire tabulations et sauts de ligne avant de lire une adresse et met son hôte en forme : un
 * jeton coupé par une tabulation passerait la lecture du texte écrit, puis partirait entier. Une adresse qui porte un de
 * ces caractères se tient donc pour une adresse qui porte un secret (aucune adresse réelle n'en porte), et celle qui part,
 * `href`, se lit aussi.
 */
export function addressCarriesSecret(address: string): boolean {
  if (DROPPED_FROM_ADDRESS.test(address) || secretIn(address)) return true;
  const sent = parsedUrl(address)?.href;
  return sent !== undefined && secretIn(sent);
}

/** Une adresse du web telle qu'elle part à TaskForce : retenue entière si elle porte un secret ({@link addressCarriesSecret}). */
export function withholdAddress(address: string): string {
  return addressCarriesSecret(address) ? WITHHELD : address;
}

/**
 * Le fait `secret` du socle (R157 : aucun secret ne sort) : ce que l'appel enverrait ou écrirait (une commande, une
 * adresse, une requête, le contenu d'un fichier, les arguments d'un outil) porte un secret d'un format reconnu. Le moteur
 * compilé le reconnaît, comme le serveur. L'adresse d'une page se lit aussi telle qu'elle part ({@link addressCarriesSecret}).
 */
export function carriesSecret(toolName: string, toolInput: unknown): boolean {
  if (LOCAL_READS.has(toolName) || toolInput === undefined || toolInput === null) return false;
  const url = toolName === "WebFetch" && typeof toolInput === "object" ? (toolInput as Record<string, unknown>).url : undefined;
  if (typeof url === "string" && addressCarriesSecret(url)) return true;
  const text = outgoing(toolName, toolInput);
  return text.length > 0 && secretIn(text);
}

/**
 * Chaque texte d'une entrée d'outil, à toute profondeur : ses chemins, ses motifs, ses arguments, noms et valeurs, comme le
 * serveur les lit (ArgumentSecrets).
 */
function textsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => textsOf(item, out));
  else if (value !== null && typeof value === "object") {
    for (const [name, item] of Object.entries(value)) {
      out.push(name);
      textsOf(item, out);
    }
  }
  return out;
}

/**
 * L'entrée d'un appel, lue en entière, porte un secret : un chemin, un motif de recherche, un argument, ce qu'il écrit.
 * Son empreinte n'est alors pas gardée, pas même pour une lecture locale (R159 de #565, M2) : l'empreinte d'un texte court
 * confirmerait un secret qu'on devine.
 */
export function inputCarriesSecret(toolInput: unknown): boolean {
  return textsOf(toolInput).some((text) => secretIn(text));
}

/**
 * Ce qu'un appel écrit ou envoie : le texte nouveau d'une modification (pas celui qu'elle remplace, déjà dans le dépôt),
 * le contenu d'un fichier écrit ; pour tout autre outil, chacun des textes de son entrée, lus un par un.
 */
function outgoing(toolName: string, toolInput: unknown): string {
  if (typeof toolInput !== "object") return String(toolInput);
  const input = toolInput as Record<string, unknown>;
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  switch (toolName) {
    case "Edit":
      return text(input.new_string);
    case "MultiEdit":
      return (Array.isArray(input.edits) ? input.edits : [])
        .map((edit: unknown) => text((edit as Record<string, unknown> | null)?.new_string)).join("\n");
    case "Write":
      return text(input.content);
    case "NotebookEdit":
      return text(input.new_source);
    default:
      return textsOf(toolInput).join("\n");
  }
}

/**
 * Les faits d'un appel d'outil : plusieurs pour une commande composée (un par morceau) ou une action qu'on ne sait pas
 * borner, aucun pour un outil interne. Le plus strict l'emporte (`decideAll`). Ces faits partent au dossier, pour qu'un
 * tiers rejuge la décision : chaque valeur texte qui porte un secret y est retenue, avant même que la porte ne juge, chemins
 * et motifs compris (R159 de #565, M2). Un appel dont un fait est ainsi retenu, ou qui enverrait un secret, le dit dans
 * chacun de ses faits : le socle le refuse sur ces faits-là, que le dossier garde tels quels. La marque n'est saine que dans
 * ce refus, et le vérificateur n'en admet pas d'autre (M3).
 * `tool_input` vient de Claude Code : on n'en lit que ce qui sert à juger. `cwd` est le dossier où il est au moment de
 * l'appel : ses chemins relatifs et ses commandes partent de là. `sources` : les sources fournies de la mission, quand
 * TaskForce les a données ; une page lue dit alors si son adresse en est une (ADR-032). `missionIssue` : l'issue de la
 * mission, qu'une ligne cochée de sa checklist dit viser (`issue: "mission"`).
 */
export function toolFacts(
  toolName: string, toolInput: unknown, workDir: string, cwd: string = workDir, sources?: readonly ProvidedSource[],
  missionIssue?: number,
): Facts[] {
  if (INTERNAL_TOOLS.has(toolName)) return [];
  let withheld = false;
  const facts = describedFacts(toolName, toolInput, workDir, cwd, sources, missionIssue).map((f) => {
    const kept: Facts = {};
    for (const [key, value] of Object.entries(f)) {
      const shown = typeof value === "string" ? withhold(value) : value;
      // Un texte égal à la marque est un texte retenu : le socle le refuse, et le vérificateur l'admet (second tour, N2).
      if (shown !== value || value === WITHHELD) withheld = true;
      kept[key] = shown;
    }
    return kept;
  });
  if (!withheld && !carriesSecret(toolName, toolInput)) return facts;
  return facts.map((f) => ({ ...f, secret: "true" }));
}

/**
 * Les faits d'une lecture du web (ADR-032) : ce qui part de la machine, en entier. Une page : son adresse telle que
 * l'agent l'a écrite, son hôte tel que l'URL standard le lit, et si une personne l'a fournie ; une recherche : sa
 * requête. Le socle n'en fait une lecture que s'il voit ce qui part ; sans adresse ou sans requête, elle reste demandée.
 */
function webFacts(toolName: string, input: Record<string, unknown>, sources?: readonly ProvidedSource[]): Facts {
  if (toolName === "WebSearch") {
    const query = typeof input.query === "string" ? input.query : "";
    return query ? { action: "web.search", tool: toolName, query } : { action: "web.search", tool: toolName };
  }
  const url = typeof input.url === "string" ? input.url : "";
  const facts: Facts = { action: "web.fetch", tool: toolName };
  if (!url) return facts;
  // Une adresse qui porte un secret, telle qu'écrite ou telle qu'elle part, est retenue avec son hôte, qui peut le porter
  // une fois mis en forme (R159 de #570, B1).
  const withheld = addressCarriesSecret(url);
  facts.url = withheld ? WITHHELD : url;
  const host = hostOf(url);
  if (host) facts.host = withheld ? WITHHELD : host;
  if (sources) facts.source = sourceOf(url, sources);
  return facts;
}

/**
 * Les faits d'une ligne de la checklist cochée ou décochée : ce qu'elle devient (`done`, seulement pour un booléen) et,
 * pour l'issue de la mission, `issue: "mission"`. Le socle ne laisse partir sans demander que la coche de sa propre issue.
 */
function checklistFacts(toolName: string, input: Record<string, unknown>, missionIssue?: number): Facts {
  const facts: Facts = { action: "issue.update", tool: toolName, change: "checklist.done" };
  if (typeof input.done === "boolean") facts.done = String(input.done);
  if (missionIssue !== undefined && input.issueId === missionIssue) facts.issue = "mission";
  return facts;
}

function describedFacts(
  toolName: string, toolInput: unknown, workDir: string, cwd: string, sources?: readonly ProvidedSource[],
  missionIssue?: number,
): Facts[] {
  const input = (toolInput && typeof toolInput === "object" ? toolInput : {}) as Record<string, unknown>;

  const fileAction = FILE_TOOLS[toolName];
  if (fileAction) {
    if (toolName === "Glob" && typeof input.pattern === "string" && escapes(input.pattern)) {
      return unbounded({ action: fileAction, tool: toolName, path: input.pattern.split("\\").join("/") });
    }
    // Une recherche lit `path` ; sans lui, le dossier où Claude Code est. Un autre chemin de l'entrée se juge aussi, et un
    // autre outil sans chemin se demande : on ne sait pas quel fichier il vise.
    const search = fileAction === "file.search";
    const given = (search ? [input.path, input.file_path, input.notebook_path] : [input.file_path, input.path, input.notebook_path])
      .filter((v) => typeof v === "string");
    if (given.length === 0 && !search) return unbounded({ action: fileAction, tool: toolName });
    const places = (given.length > 0 ? given : [""]).flatMap((text) => {
      const used = toolPath(text, cwd);
      const other = toolName === "Read" ? otherScreenshot(used.path) : null;
      return [used.path, ...(other === null ? [] : [other])].map((file) => {
        const at = locate(workDir, file);
        return { path: at.path, bounded: at.bounded && used.sure };
      });
    });
    const path = places[0]?.path ?? ".";
    const facts: Facts = { action: fileAction, tool: toolName, ...(given.length > 0 || path !== "." ? { path } : {}) };
    return places.every((p) => p.bounded) ? [facts] : unbounded(facts);
  }

  if (toolName === "Bash") {
    const command = typeof input.command === "string" ? input.command : "";
    const facts = shellFacts(command, workDir, cwd);
    return facts.length > 0 ? facts : [{ tool: "Bash", command }];
  }

  if (toolName === "WebFetch" || toolName === "WebSearch") return [webFacts(toolName, input, sources)];

  const mcp = /^mcp__taskforce__([a-z_]+)$/.exec(toolName);
  if (mcp) {
    if (mcp[1] === "check_checklist_item") return [checklistFacts(toolName, input, missionIssue)];
    const action = TASKFORCE_TOOLS[mcp[1] ?? ""];
    return [action ? { action, tool: toolName } : { tool: toolName }];
  }
  // Un sous-agent travaille dans la session, et chacune de ses actions passe par le hook. Avec `isolation`, il travaille
  // dans un autre dossier ou sur un autre ordinateur : l'appel se demande.
  if ((toolName === "Agent" || toolName === "Task") && !("isolation" in input)) return [];
  return [{ tool: toolName }];
}
