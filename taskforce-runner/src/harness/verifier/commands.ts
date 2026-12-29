import { decide, type Facts, type Rule, type RulesBundle } from "../engine/rules-engine.js";

/** Les classes qui gardent une commande dans la copie de l'agent : une lecture, une écriture dans la copie. */
const IN_COPY: ReadonlySet<string> = new Set(["read", "sandbox-write"]);

/** Les outils par lesquels l'agent lance une commande. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);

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
  git: [["git", ["fetch", "pull", "clone", "ls-remote"]]],
  // Les installations de paquets : ce que le registre rend, et les scripts que le paquet lance.
  packages: [
    ["npm", ["install", "i", "ci", "add", "update", "up", "upgrade"]],
    ["pnpm", ["install", "i", "add", "update", "up", "dlx"]],
    ["yarn", ["", "install", "add", "upgrade", "up", "dlx"]],
    ["pip", ["install", "download"]], ["pip3", ["install", "download"]],
    ["uv", ["add", "sync", "pip"]],
    ["cargo", ["install", "add", "fetch", "update"]],
    ["go", ["get", "install", "mod"]],
    ["gem", ["install"]], ["bundle", ["install", "update"]],
    ["composer", ["install", "require", "update"]],
    ["apt", ["install", "update"]], ["apt-get", ["install", "update"]],
    ["brew", ["install"]], ["winget", ["install"]], ["choco", ["install"]],
  ],
};

/** Ce qui précède le programme sans le changer : une variable (`A=1`), un lanceur et ses options. */
const WRAPPERS: ReadonlySet<string> = new Set(["sudo", "env", "command", "exec", "nohup", "time", "nice", "timeout", "xargs"]);
/** Les options de Git qui prennent la valeur suivante, avant sa sous-commande. */
const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);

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
  const program = programOf(words[i] ?? "");
  if (program === "") return null;
  let rest = words.slice(i + 1);
  if (program === "git") {
    let j = 0;
    while (j < rest.length && (rest[j] ?? "").startsWith("-")) j += GIT_VALUE_OPTIONS.has(rest[j] ?? "") ? 2 : 1;
    rest = rest.slice(j);
  }
  // `python -m pip install …` : le module dit le programme.
  if (/^(python|python3|py)$/.test(program) && rest[0] === "-m" && /^(pip|pip3)$/.test(rest[1] ?? "")) return knownToLeave(rest.slice(1).join(" "));
  const sub = (rest.find((w) => !w.startsWith("-")) ?? "").toLowerCase();
  for (const [family, programs] of Object.entries(KNOWN_TO_LEAVE)) {
    for (const [name, subs] of programs) {
      if (name === program && (subs === null || subs.includes(sub))) return family;
    }
  }
  return null;
}

function isCommand(part: Facts): boolean {
  return COMMAND_TOOLS.has(String(part.tool ?? "")) && (part.action === undefined || part.action === "shell");
}

/**
 * Un morceau d'une commande sort de la copie : c'est un programme que TaskForce sait sortir ({@link knownToLeave}), quelle
 * que soit sa règle ; ou la règle qui le juge ne le classe ni en lecture ni en écriture dans la copie ; ou aucune règle ne le
 * classe. Le socle de l'état léger (`RulesFloor.goesOut`) ne lit que la classe : il décide si la commande passe ; la liste dit
 * seulement qu'elle est sortie. Une règle du socle, qui ne juge une commande que quand elle sort, a la classe d'une porte
 * qui ne se referme pas. `git commit`, que TaskForce classe lui-même dans la copie, n'en est pas un.
 */
export function partLeavesCopy(rules: RulesBundle | undefined, part: Facts): boolean {
  if (!isCommand(part)) return false;
  if (knownToLeave(String(part.command ?? "")) !== null) return true;
  if (!rules) return true;
  const rule = decide(rules, part).rule;
  return !rule || !IN_COPY.has(String(rule.class));
}

/**
 * Une commande sort de la copie quand l'un de ses morceaux en sort (une commande composée se juge morceau par morceau) : ce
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
