import { decide, type Facts, type Rule, type RulesBundle } from "../engine/rules-engine.js";

/** Les classes qui gardent une commande dans la copie de l'agent : une lecture, une écriture dans la copie. */
const IN_COPY: ReadonlySet<string> = new Set(["read", "sandbox-write"]);

/**
 * Les outils de Claude Code connus pour rester dans la copie de l'agent, chacun à sa condition. Tout autre outil sort : ce
 * qu'il rend compte comme un contenu du dehors dès que l'agent le reçoit, comme partout ailleurs chez TaskForce dans le doute.
 * Un outil qui part en arrière-plan sort dès l'accusé de son lancement : ce que ses sorties rendent ensuite a été jugé là.
 * Une seule liste, que la porte du runner et le vérificateur lisent ici, dans le runner comme dans les copies de l'app et du
 * site.
 */
export const STAYS_IN_COPY = {
  // Les fichiers, seulement quand leurs faits sont bornés dans la copie : jamais sur le nom seul, un chemin réseau sort.
  files: ["Read", "Glob", "Grep", "Write", "Edit", "MultiEdit", "NotebookEdit"],
  // Les commandes, morceau par morceau ({@link partLeavesCopy}).
  commands: ["Bash", "PowerShell"],
  // La tenue de la session, sur ce poste.
  session: ["TodoWrite", "TaskCreate", "TaskGet", "TaskUpdate", "TaskList", "TaskStop", "KillShell", "EnterPlanMode", "ExitPlanMode",
    "ToolSearch"],
  // Ce qu'une tâche en arrière-plan a rendu : son lancement a été jugé.
  background: ["TaskOutput", "BashOutput"],
  // Un sous-agent sans isolation : chacune de ses actions passe par la porte. Isolé, il travaille ailleurs : il sort.
  agents: ["Agent", "Task"],
  // Le web et TaskForce ont leur propre chemin : une lecture du web compte dès qu'elle part, une réponse de TaskForce par
  // l'origine que son serveur écrit.
  own: ["WebFetch", "WebSearch", "mcp__taskforce__*"],
} as const satisfies Record<string, readonly string[]>;

/** Les outils par lesquels l'agent lance une commande. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(STAYS_IN_COPY.commands);
const FILE_TOOLS: ReadonlySet<string> = new Set(STAYS_IN_COPY.files);
const LOCAL_TOOLS: ReadonlySet<string> = new Set([...STAYS_IN_COPY.session, ...STAYS_IN_COPY.background]);
/** Un outil qui a son propre chemin ; `mcp__taskforce__*` : tous les outils du serveur de TaskForce. */
function ownPath(tool: string): boolean {
  return STAYS_IN_COPY.own.some((name) => (name.endsWith("*") ? tool.startsWith(name.slice(0, -1)) : name === tool));
}

/**
 * Les programmes dont TaskForce sait qu'ils sortent de la copie, par famille : ce qu'ils rapportent vient du dehors, quelle
 * que soit la classe qu'une règle de l'espace leur donne. La règle décide si la commande passe, jamais qu'elle n'est pas
 * sortie. Chaque entrée : le programme, et les sous-commandes qui sortent (`null` : toutes). Une seule liste, que la porte
 * du runner et le vérificateur lisent ici, dans le runner comme dans les copies de l'app et du site.
 */
export const KNOWN_TO_LEAVE: Readonly<Record<string, ReadonlyArray<readonly [string, ReadonlyArray<string> | null]>>> = {
  // GitHub, par sa CLI.
  github: [["gh", null]],
  // Une adresse du web, lue par la ligne de commande.
  fetch: [["curl", null], ["wget", null]],
  // Un autre ordinateur.
  remote: [["ssh", null], ["scp", null], ["sftp", null]],
  // Un dépôt distant, par Git.
  git: [["git", ["fetch", "pull", "clone", "ls-remote", "submodule", "lfs", "push"]]],
  // Les installations de paquets : ce que le registre rend, et les scripts que le paquet lance.
  packages: [
    ["npm", ["install", "i", "ci", "add", "update", "up", "upgrade", "create", "init", "view", "info", "show", "audit", "outdated"]],
    ["pnpm", ["install", "i", "add", "update", "up", "dlx", "create"]],
    ["yarn", ["", "install", "add", "upgrade", "up", "dlx", "create"]],
    ["bun", ["add", "install", "i", "update", "x"]], ["bunx", null],
    ["pip", ["install", "download"]], ["pip3", ["install", "download"]],
    ["uv", ["add", "sync", "pip"]], ["uvx", null], ["pipx", ["install", "run"]],
    ["cargo", ["install", "add", "fetch", "update"]],
    ["go", ["get", "install", "mod"]],
    ["gem", ["install"]], ["bundle", ["install", "update"]],
    ["composer", ["install", "require", "update"]],
    ["apt", ["install", "update"]], ["apt-get", ["install", "update"]],
    ["brew", ["install"]], ["winget", ["install"]], ["choco", ["install"]], ["scoop", ["install"]],
  ],
  // Les clients d'un service distant : ce qu'ils lisent est écrit par d'autres, même quand ils ne changent rien.
  services: [
    ["kubectl", null], ["aws", null], ["az", null], ["gcloud", null], ["glab", null],
    ["psql", null], ["mysql", null], ["sqlcmd", null], ["mongosh", null], ["redis-cli", null],
  ],
  // Une image, tirée d'un registre ou lancée depuis lui.
  containers: [["docker", ["pull", "run"]], ["podman", ["pull", "run"]]],
};

/**
 * Les programmes qui peuvent sortir de la copie : `npx` (et `npm exec`, `npm x`, le même programme) va chercher un paquet
 * qui manque au projet. Ils sortent quand aucune règle ne les garde dans la copie ; une règle de l'espace qui les y garde est
 * crue, et la page dit ce qu'elle couvre.
 */
export const CAN_LEAVE: ReadonlyArray<readonly [string, ReadonlyArray<string> | null]> = [["npx", null], ["npm", ["exec", "x"]]];

/** Ce qui précède le programme sans le changer : une variable (`A=1`), un lanceur et ses options. */
const WRAPPERS: ReadonlySet<string> = new Set(["sudo", "env", "command", "exec", "nohup", "time", "nice", "timeout", "xargs"]);
/** Les options de Git qui prennent la valeur suivante, avant sa sous-commande. */
const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--attr-source"]);

function programOf(word: string): string {
  const name = word.replace(/^["']|["']$/g, "").split(/[\\/]/).pop() ?? "";
  return name.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
}

/**
 * La famille d'une commande que TaskForce sait sortir de la copie, ou null. La commande telle que les faits la donnent, un
 * morceau d'une ligne (`git -C web fetch origin`, `sudo apt-get install jq`, `A=1 curl -s …`).
 */
export function knownToLeave(command: string): string | null {
  const words = command.trim().split(/\s+/).filter((w) => w !== "");
  let i = 0;
  for (;;) {
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i] ?? "")) i++;
    const word = words[i];
    if (word === undefined || !WRAPPERS.has(programOf(word))) break;
    i++;
    // Les options du lanceur, et la durée de `timeout` ou la priorité de `nice`.
    while (i < words.length && (/^-/.test(words[i] ?? "") || /^\d+[smhd]?$/.test(words[i] ?? ""))) i++;
  }
  const named = programAndSub(command);
  if (named === null) return null;
  for (const [family, programs] of Object.entries(KNOWN_TO_LEAVE)) {
    if (programs.some(([name, subs]) => name === named.program && (subs === null || subs.includes(named.sub)))) return family;
  }
  return null;
}

/**
 * Un morceau de commande qui lance `git config`, après ses variables, ses lanceurs et les options de Git
 * (`git -C web config …`) : ses mots tels que le shell les lit, guillemets ôtés.
 */
export function runsGitConfig(words: readonly string[]): boolean {
  const named = programAndSubOf(words);
  return named !== null && named.program === "git" && named.sub === "config";
}

/** Un programme qui peut sortir de la copie ({@link CAN_LEAVE}) : `npx tsc`, `npm exec vitest`. */
export function canLeave(command: string): boolean {
  const named = programAndSub(command);
  return named !== null && CAN_LEAVE.some(([name, subs]) => name === named.program && (subs === null || subs.includes(named.sub)));
}

/** Le programme d'un morceau de commande, après ses variables et ses lanceurs, et sa sous-commande ; null sans programme. */
function programAndSub(command: string): { program: string; sub: string } | null {
  return programAndSubOf(command.trim().split(/\s+/).filter((w) => w !== ""));
}

function programAndSubOf(words: readonly string[]): { program: string; sub: string } | null {
  let i = 0;
  for (;;) {
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i] ?? "")) i++;
    const word = words[i];
    if (word === undefined || !WRAPPERS.has(programOf(word))) break;
    i++;
    // Les options du lanceur, et la durée de `timeout` ou la priorité de `nice`.
    while (i < words.length && (/^-/.test(words[i] ?? "") || /^\d+[smhd]?$/.test(words[i] ?? ""))) i++;
  }
  const program = programOf(words[i] ?? "");
  if (program === "") return null;
  let rest = words.slice(i + 1);
  if (program === "git") {
    let j = 0;
    while (j < rest.length && (rest[j] ?? "").startsWith("-")) j += GIT_VALUE_OPTIONS.has(rest[j] ?? "") ? 2 : 1;
    rest = rest.slice(j);
  }
  // `python -m pip install …` : le module dit le programme.
  if (/^(python|python3|py)$/.test(program) && rest[0] === "-m" && /^(pip|pip3)$/.test(rest[1] ?? "")) return programAndSubOf(rest.slice(1));
  return { program, sub: (rest.find((w) => !w.startsWith("-")) ?? "").toLowerCase() };
}

function isCommand(part: Facts): boolean {
  return COMMAND_TOOLS.has(String(part.tool ?? "")) && (part.action === undefined || part.action === "shell");
}

/**
 * Un morceau d'une action sort de la copie. Pour une commande : c'est un programme que TaskForce sait sortir
 * ({@link knownToLeave}), quelle que soit sa règle ; ou la règle qui le juge ne le classe ni en lecture ni en écriture dans la
 * copie ; ou aucune règle ne le classe. Le socle de l'état léger (`RulesFloor.goesOut`) ne lit que la classe : il décide si
 * la commande passe ; la liste dit seulement qu'elle est sortie. Une règle du socle, qui ne juge une commande que quand elle
 * sort, a la classe d'une porte qui ne se referme pas. `git commit`, que TaskForce classe lui-même dans la copie, n'en est
 * pas un. Pour un fichier : son chemin n'est pas borné dans la copie (le morceau sans action). Pour tout autre outil : il
 * n'est pas connu pour rester dans la copie ({@link STAYS_IN_COPY}). Un morceau sans outil est une action de TaskForce pour
 * l'agent (pousser, ouvrir la pull request), jugée ailleurs.
 */
export function partLeavesCopy(rules: RulesBundle | undefined, part: Facts): boolean {
  const tool = typeof part.tool === "string" ? part.tool : null;
  if (tool === null) return false;
  if (COMMAND_TOOLS.has(tool)) {
    if (!isCommand(part)) return false;
    if (knownToLeave(String(part.command ?? "")) !== null) return true;
    if (!rules) return true;
    const rule = decide(rules, part).rule;
    return !rule || !IN_COPY.has(String(rule.class));
  }
  if (FILE_TOOLS.has(tool)) return part.action === undefined;
  if (ownPath(tool) || LOCAL_TOOLS.has(tool)) return false;
  // Tout autre outil sort, et un sous-agent isolé (`agents`) : il n'a de faits que s'il l'est (facts.ts), et travaille alors
  // dans un autre dossier ou sur un autre ordinateur.
  return true;
}

/**
 * Une action sort de la copie quand l'un de ses morceaux en sort (une commande composée se juge morceau par morceau) : ce
 * qu'elle rapporte est un contenu du dehors, que son résultat dise la réussite ou l'échec, qu'une règle ou une personne l'ait
 * laissée partir. Une seule définition : la porte du runner l'applique (approvals.ts), et le vérificateur la rejuge
 * (dossier.ts), dans le runner comme dans les copies de l'app et du site.
 */
export function leavesCopy(rules: RulesBundle | undefined, parts: readonly Facts[]): boolean {
  return parts.some((part) => partLeavesCopy(rules, part));
}

/**
 * Les règles de la table de TaskForce qui gardent une commande dans la copie, telles que `contracts/rules/default.rules.json`
 * les écrit (un essai du runner les compare) : une commande qu'elles gardent est un programme que TaskForce connaît.
 */
export const TASKFORCE_IN_COPY: Readonly<Record<string, string>> = {
  "run-git-reads": "git {status,diff,log,show,add}{, **}",
  "run-git-info": "git {rev-parse **,ls-files,ls-files **,blame **,branch,branch --show-current,branch -a,branch -r,branch -v,branch -vv,branch --list,branch --list **,remote -v}",
  "run-reads": "{cd,pwd,ls,cat,head,tail,wc,grep,stat,diff,echo}{, **}",
};

function taskForceKeeps(rule: Rule): boolean {
  return rule.layer === undefined && Object.hasOwn(TASKFORCE_IN_COPY, rule.id) && rule.when.command === TASKFORCE_IN_COPY[rule.id]
    && rule.when.action === "shell" && IN_COPY.has(String(rule.class));
}

/**
 * Une commande qui reste dans la copie parce qu'une règle de l'espace la classe ainsi, pour un programme que TaskForce ne
 * sait pas sortir : TaskForce croit la règle, et la page de vérification le dit. Les identifiants de ces règles ; vide quand
 * la commande sort, ou que la table de TaskForce seule la garde dans la copie.
 */
export function keptByTheirRules(rules: RulesBundle | undefined, parts: readonly Facts[]): string[] {
  if (!rules || leavesCopy(rules, parts)) return [];
  const ids = new Set<string>();
  for (const part of parts) {
    if (!isCommand(part)) continue;
    const rule = decide(rules, part).rule;
    if (rule && !taskForceKeeps(rule)) ids.add(rule.id);
  }
  return [...ids];
}

/** Une commande qu'une règle de l'espace garde dans la copie, pour un programme qui peut en sortir ({@link CAN_LEAVE}). */
export function mayFetch(parts: readonly Facts[]): boolean {
  return parts.some((part) => isCommand(part) && canLeave(String(part.command ?? "")));
}
