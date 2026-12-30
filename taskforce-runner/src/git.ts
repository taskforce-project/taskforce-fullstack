import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Claim, DeliveryCommit } from "./api.js";
import { withoutTaskforce } from "./child-env.js";
import type { RepoConfig } from "./config.js";
import { run, runOrThrow } from "./proc.js";
import { codeBlock, inertInline, inertMarkdown, inertPlain, pullRequestTitle } from "./pr-text.js";
import { cut, cutEnd } from "./text.js";

/** `WEB-12` + « Fix the footer links! » + run 42 -> `tf/web-12-fix-the-footer-links-r42`. */
export function branchName(issueKey: string, title: string, runId: number): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "") // marques combinantes : « é » décomposé -> « e »
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  const key = issueKey.toLowerCase().replace(/[^a-z0-9-]+/g, "");
  return `tf/${[key, slug].filter(Boolean).join("-")}-r${runId}`;
}

export interface Worktree {
  path: string;
  branch: string;
  base: string;
  /** Le commit exact d'où part la mission : `origin/<base>` peut avancer pendant qu'elle travaille. */
  baseSha: string;
}

/**
 * `owner/name` tel que GitHub l'accepte. Le nom vient de TaskForce (le dépôt lié au projet) et devient un
 * chemin sur le disque puis un argument de commande : on n'accepte que la forme stricte, sans « .. ».
 */
export function isValidRepoFullName(fullName: string | null | undefined): fullName is string {
  return typeof fullName === "string"
    && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(fullName)
    && !fullName.includes("..");
}

/** Dossier du clone géré par le runner : `<home>/repos/<owner>/<name>` (en minuscules, comme la config). */
export function managedCheckoutDir(home: string, fullName: string): string {
  const [owner = "", name = ""] = fullName.toLowerCase().split("/");
  return join(home, "repos", owner, name);
}

/** `origin/main` -> `main`. Branche par défaut du dépôt, telle que le clone la connaît. */
async function defaultBranch(path: string): Promise<string> {
  const head = await run("git", ["-C", path, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const branch = head.code === 0 ? head.stdout.trim().replace(/^origin\//, "") : "";
  return /^[\w./-]+$/.test(branch) ? branch : "main";
}

/**
 * Le dépôt où travailler pour une tâche : l'entrée de `repos` si la personne en a déclaré une, sinon un
 * clone que le runner gère lui-même. Dans ce second cas il n'y a <b>rien à configurer</b> : le projet et
 * son dépôt se créent dans TaskForce, le runner clone à la première tâche avec le `gh` de la personne (donc
 * ses droits GitHub, dépôts privés compris), puis réutilise ce clone.
 */
export async function resolveRepo(
  repos: Record<string, RepoConfig>, autoClone: boolean, home: string, fullName: string,
): Promise<RepoConfig> {
  if (!isValidRepoFullName(fullName)) {
    throw new Error(`The repository linked to this project is not a valid GitHub "owner/name": ${String(fullName).slice(0, 80)}`);
  }
  const declared = repos[fullName.toLowerCase()];
  if (declared) return declared;
  if (!autoClone) {
    throw new Error(`No local checkout is configured for ${fullName} on this runner (runner.config.json > repos), and autoClone is off.`);
  }

  const path = managedCheckoutDir(home, fullName);
  if (!existsSync(join(path, ".git"))) {
    mkdirSync(join(path, ".."), { recursive: true });
    await runOrThrow("gh", ["repo", "clone", fullName, path], { timeoutMs: 10 * 60_000 });
  }
  return { path, baseBranch: await defaultBranch(path), setup: [], managed: true };
}

/**
 * Clone géré par le runner : fetch et push passent par les identifiants de GitHub CLI, comme le clone et la pull
 * request. Sinon git les demanderait à un autre gestionnaire, qui peut ouvrir une fenêtre en pleine tâche. La
 * configuration git de la personne n'est pas modifiée : ces réglages ne valent que pour la commande. La valeur vide
 * écarte d'abord les gestionnaires configurés pour github.com, comme `gh auth setup-git`. Le checkout d'un dépôt
 * déclaré garde la configuration de la personne.
 */
export function ghCredentialArgs(repo: RepoConfig): string[] {
  return repo.managed
    ? ["-c", "credential.https://github.com.helper=", "-c", "credential.https://github.com.helper=!gh auth git-credential"]
    : [];
}

/**
 * `.lfsconfig`, à la racine du dépôt, donne l'adresse où Git LFS envoie les fichiers et celle d'où il les prend. Quand la
 * mission l'a changé, le runner ne la suit pas : la personne relit ce fichier et pousse la branche elle-même. De même quand un
 * réglage de git pourrait envoyer les fichiers LFS de la branche ailleurs que dans le dépôt de la tâche ({@link lfsSentElsewhere}).
 */
export class LfsConfigChangedError extends Error {
  constructor({ path, branch }: Pick<Worktree, "path" | "branch">, cause: "file" | "settings" = "file") {
    super((cause === "file"
      ? "Nothing was pushed: this task changes .lfsconfig, the file that says where Git LFS sends your files. "
        + `Read it in ${path}, then push the branch yourself from that folder: `
      : "Nothing was pushed: git's settings on this computer could send this task's Git LFS files elsewhere than its "
        + `repository. Check them in ${path} (git config --list --show-origin), then push the branch yourself from that folder: `)
      + `git lfs push origin ${branch}, then git push -u origin ${branch}.`);
  }
}

/** Les réglages qui donnent à Git LFS une adresse à lui, pour lire ou pour envoyer. */
const LFS_ADDRESS: readonly RegExp[] = [/^lfs\.(?:url|pushurl)$/s, /^remote\..*\.(?:lfsurl|lfspushurl)$/s];

/**
 * Un réglage de git pourrait envoyer les fichiers LFS ailleurs que dans le dépôt de la tâche : une adresse LFS à part, ou,
 * avec l'adresse vérifiée de la branche, une règle de réécriture qui vise son adresse LFS et mène ailleurs. Strict, comme
 * {@link addressSentElsewhere} ; sans réglages lus, oui.
 */
export function lfsSentElsewhere(settings: GitSettings | null, address?: string, repoName?: string): boolean {
  if (settings === null) return true;
  if (settings.names.some((name) => LFS_ADDRESS.some((lfs) => lfs.test(name)))) return true;
  if (address === undefined || !repoName) return false;
  const repo = repoName.toLowerCase();
  // Git LFS ajoute `.git` à une adresse qui ne l'a pas.
  const ends = ["/info/lfs", ...(address.endsWith(".git") ? [] : [".git/info/lfs"])];
  return ends.some((end) => {
    const lfs = address + end;
    return settings.rewrites.filter((rule) => lfs.startsWith(rule.value)).some((rule) => {
      const url = rule.base + lfs.slice(rule.value.length);
      return !url.endsWith(end) || repoOfRemote(url.slice(0, -end.length))?.toLowerCase() !== repo;
    });
  });
}

/** Le début d'un pointeur, sous chacune des formes que Git LFS lit encore ; un pointeur tient en moins de 1024 octets. */
const LFS_POINTER = /(?:^|\n)version (?:https:\/\/(?:git-lfs|hawser)\.github\.com\/spec\/v1|http:\/\/git-media\.io\/v\/2)/;

/**
 * Les commits de `head` qui ne sont pas dans `base` portent-ils un fichier LFS, un pointeur dans l'un de leurs fichiers ? Lu
 * sur ce poste, sans rien appeler. Une lecture qui échoue répond oui.
 */
export async function carriesLfsFiles(dir: string, head: string, base: string): Promise<boolean> {
  const listed = await run("git", ["-C", dir, "rev-list", "--objects", "--no-object-names", head, "--not", base, "--"], { timeoutMs: 5 * 60_000 });
  if (listed.code !== 0) return true;
  const ids = listed.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  if (ids.length === 0) return false;
  const sized = await run("git", ["-C", dir, "cat-file", "--batch-check=%(objecttype) %(objectsize) %(objectname)"],
    { input: `${ids.join("\n")}\n`, timeoutMs: 5 * 60_000 });
  if (sized.code !== 0) return true;
  const small = sized.stdout.split("\n").flatMap((line) => {
    const [type, size, id] = line.trim().split(" ");
    return type === "blob" && Number(size) <= 1024 && id ? [id] : [];
  });
  if (small.length === 0) return false;
  const read = await run("git", ["-C", dir, "cat-file", "--batch"], { input: `${small.join("\n")}\n`, timeoutMs: 5 * 60_000 });
  return read.code !== 0 || LFS_POINTER.test(read.stdout);
}

/** Le `.lfsconfig` d'un commit, tel que `git ls-tree` le rend : vide s'il n'y est pas, null si le commit n'existe pas. */
async function lfsConfigIn(dir: string, commit: string): Promise<string | null> {
  const root = await run("git", ["-C", dir, "ls-tree", "--full-tree", commit]);
  // Sans la casse : sous Windows et macOS, Git LFS ouvre aussi `.LFSCONFIG`.
  return root.code === 0 ? root.stdout.split("\n").filter((entry) => /\t\.lfsconfig$/i.test(entry)).join("\n") : null;
}

/** Le dossier d'une mission a-t-il un autre `.lfsconfig` qu'au départ ? Git LFS le lit là, sinon dans l'index, sinon dans le commit. */
async function lfsConfigChanged(dir: string, baseSha: string): Promise<boolean> {
  const at = async (commit: string): Promise<string | null> => {
    const blob = await run("git", ["-C", dir, "cat-file", "blob", `${commit}:.lfsconfig`]);
    return blob.code === 0 ? blob.stdout : null;
  };
  const file = join(dir, ".lfsconfig");
  const now = existsSync(file) ? readFileSync(file, "utf8") : await at("") ?? await at("HEAD");
  const lines = (text: string | null): string => (text ?? "").replace(/\r\n/g, "\n");
  return lines(now) !== lines(await at(baseSha));
}

/** Git sans le téléchargement des fichiers LFS : le dossier en garde les pointeurs. */
function withoutLfsDownload(): NodeJS.ProcessEnv {
  return { ...withoutTaskforce(process.env), GIT_LFS_SKIP_SMUDGE: "1" };
}

/**
 * Les fichiers LFS de la branche, envoyés avant elle : les hooks sont coupés, celui de Git LFS aussi. Sans Git LFS, rien de
 * plus ne part ni n'échoue : il n'a rien rangé dans ce clone, ou il n'est plus installé. Sans fichier LFS dans les commits de
 * la mission, rien ne part par lui : même sans fichier à envoyer, `git lfs push` appelle son adresse. Avec `address`, ils
 * partent à cette adresse, celle de la branche : par le nom `origin`, Git LFS refait l'adresse à sa façon.
 */
async function pushLfsFiles(worktree: Worktree, repo: RepoConfig, head?: string, address?: string, repoName?: string): Promise<void> {
  // Le fichier `.git` d'un worktree nomme `<.git du clone>/worktrees/<nom>` ; Git LFS range ses fichiers dans `<.git du clone>/lfs`,
  // ou dans le dossier que `lfs.storage` nomme.
  const gitDir = readFileSync(join(worktree.path, ".git"), "utf8").replace(/^gitdir:/, "").trim();
  if (!existsSync(resolve(worktree.path, gitDir, "..", "..", "lfs"))
    && (await run("git", ["-C", worktree.path, "config", "--get", "lfs.storage"])).code !== 0) return;
  if ((await run("git", ["lfs", "version"])).code !== 0) return;
  if (await lfsConfigChanged(worktree.path, worktree.baseSha)) throw new LfsConfigChangedError(worktree);
  if (!(await carriesLfsFiles(worktree.path, head ?? worktree.branch, worktree.baseSha))) return;
  if (lfsSentElsewhere(await gitSettings(worktree.path), address, repoName)) throw new LfsConfigChangedError(worktree, "settings");
  await runOrThrow("git", [...ghCredentialArgs(repo), "-C", worktree.path, "lfs", "push", address ?? "origin", head ?? worktree.branch], {
    timeoutMs: 5 * 60_000,
  });
}

/**
 * Prépare un worktree isolé sur une branche neuve, tirée de `origin/<base>` à jour. Le checkout de
 * l'utilisateur n'est jamais modifié : ni sa branche courante, ni ses fichiers en cours.
 */
export async function prepareWorktree(repo: RepoConfig, claim: Claim, home: string): Promise<Worktree> {
  const branch = branchName(claim.issueKey, claim.title, claim.runId);
  const dir = join(home, "worktrees", `run-${claim.runId}`);
  mkdirSync(join(home, "worktrees"), { recursive: true });

  await runOrThrow("git", ["-C", repo.path, "rev-parse", "--is-inside-work-tree"]);
  await runOrThrow("git", [...ghCredentialArgs(repo), "-C", repo.path, "fetch", "origin", repo.baseBranch]);
  await runOrThrow("git", ["-C", repo.path, "worktree", "add", "-b", branch, dir, `origin/${repo.baseBranch}`]);
  const baseSha = await runOrThrow("git", ["-C", dir, "rev-parse", "HEAD"]);
  return { path: dir, branch, base: `origin/${repo.baseBranch}`, baseSha };
}

/** La branche d'une mission n'existe plus, ni sur ce poste, ni sur GitHub : rien à reprendre, rien à remettre. */
export class BranchGoneError extends Error {}

/** Branche et commit tels que le runner les a écrits : ce sont des arguments de git, venus du serveur. */
export function isMissionBranch(branch: unknown): branch is string {
  return typeof branch === "string" && /^tf\/[a-z0-9-]{1,200}$/.test(branch);
}

export function isCommitSha(sha: unknown): sha is string {
  return typeof sha === "string" && /^[0-9a-f]{40,64}$/.test(sha);
}

/** Le dossier de travail d'une mission : une reprise revient au même, Claude Code range ses sessions par dossier. */
export function worktreeDir(home: string, runId: number): string {
  if (!Number.isSafeInteger(runId) || runId <= 0) throw new Error("Not a mission number.");
  return join(home, "worktrees", `run-${runId}`);
}

/** Rend le worktree sur la branche demandée, ou lève {@link BranchGoneError}. Rend aussi s'il vient d'être créé. */
async function openBranch(repo: RepoConfig, dir: string, branch: string, baseSha: string): Promise<boolean> {
  if (existsSync(join(dir, ".git"))) {
    const current = await run("git", ["-C", dir, "branch", "--show-current"]);
    if (current.code === 0 && current.stdout.trim() === branch) return false;
    throw new Error(`The folder of this mission is on another branch: ${dir}`);
  }
  // Une entrée d'un dossier supprimé à la main bloquerait `worktree add`.
  await run("git", ["-C", repo.path, "worktree", "prune"]);
  // Sans --force : une branche locale en avance (jamais poussée) garde son travail, le fetch la laisse. Qu'il échoue ne dit
  // rien d'elle : la lire ensuite dit si elle existe encore, et quel `.lfsconfig` elle porte.
  await run("git", [...ghCredentialArgs(repo), "-C", repo.path, "fetch", "origin", `refs/heads/${branch}:refs/heads/${branch}`], { timeoutMs: 5 * 60_000 });
  const lfsConfig = await lfsConfigIn(repo.path, `refs/heads/${branch}`);
  if (lfsConfig === null) throw new BranchGoneError(`The branch ${branch} is neither on this computer nor on GitHub any more.`);
  const asBefore = lfsConfig === "" || lfsConfig === await lfsConfigIn(repo.path, baseSha);
  mkdirSync(join(dir, ".."), { recursive: true });
  rmSync(dir, { recursive: true, force: true });
  await runOrThrow("git", ["-C", repo.path, "worktree", "add", dir, branch], asBefore ? {} : { env: withoutLfsDownload() });
  return true;
}

/**
 * Revient sur la branche d'une mission finie, pour une reprise (R139) : au même dossier, sinon Claude Code ne retrouve pas
 * sa session. Le worktree a été retiré à la fin de la mission : la branche, elle, est restée (ou se relit sur GitHub).
 */
export async function reopenWorktree(repo: RepoConfig, worktreeRun: number, branch: string, baseSha: string, home: string): Promise<Worktree> {
  if (!isMissionBranch(branch)) throw new Error(`Not a mission branch: ${String(branch).slice(0, 80)}`);
  if (!isCommitSha(baseSha)) throw new Error("The mission has no known starting point.");
  const dir = worktreeDir(home, worktreeRun);
  await openBranch(repo, dir, branch, baseSha);
  return { path: dir, branch, base: baseSha, baseSha };
}

/**
 * Un chemin que TaskForce demande de remettre : relatif au dépôt, sans remonter, hors de `.git`. Il vient du serveur et
 * devient un argument de git (derrière `--`, jamais une option).
 */
export function isSafeRepoPath(path: unknown): path is string {
  if (typeof path !== "string" || !path || path.length > 1000 || path.includes("\0") || path.includes("\\")) return false;
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path)) return false;
  const parts = path.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== "..") && parts[0]?.toLowerCase() !== ".git";
}

export interface RevertOutcome {
  /** Le commit du retour en arrière ; null si le fichier était déjà comme avant. */
  commit: string | null;
}

/** Un chemin de git pris à la lettre : `[ab].js` ou `*` ne nomment qu'eux-mêmes, jamais d'autres fichiers. */
const LITERAL = "--literal-pathspecs";

/** Les chemins qui diffèrent du dernier commit, dans l'index ou sur le disque ; null s'ils ne se lisent pas. */
async function pendingPaths(dir: string): Promise<Set<string> | null> {
  const staged = await run("git", ["-C", dir, LITERAL, "-c", "core.quotePath=false", "diff", "--cached", "--name-only", "-z", "--no-renames", "HEAD", "--"]);
  const unstaged = await run("git", ["-C", dir, LITERAL, "-c", "core.quotePath=false", "diff", "--name-only", "-z", "--no-renames", "--"]);
  if (staged.code !== 0 || unstaged.code !== 0) return null;
  return new Set([...staged.stdout.split("\0"), ...unstaged.stdout.split("\0")].filter(Boolean));
}

/**
 * Remet ces chemins comme au dernier commit, dans l'index et sur le disque ; rend ceux qui en diffèrent encore. Un chemin qui
 * diffère, c'est un geste qui n'est pas défait : le message ne le dit pas défait.
 */
async function putBackAsCommitted(dir: string, paths: readonly string[], before: ReadonlySet<string>): Promise<string[]> {
  for (const path of paths) {
    const committed = (await run("git", ["-C", dir, LITERAL, "ls-tree", "--name-only", "HEAD", "--", path])).stdout.trim() !== "";
    await run("git", committed
      ? ["-C", dir, LITERAL, "checkout", "HEAD", "--", path]
      : ["-C", dir, LITERAL, "rm", "-f", "-q", "--ignore-unmatch", "--", path]);
  }
  const now = await pendingPaths(dir);
  return now === null ? [...paths] : paths.filter((path) => now.has(path) && !before.has(path));
}

/** Ce que dit un retour en arrière arrêté parce qu'il aurait touché d'autres fichiers : défait, ou ce qui ne l'est pas. */
function stoppedRevert(left: readonly string[]): Error {
  return new Error(left.length === 0
    ? "The revert would have touched other files, so nothing was changed."
    : `The revert would have touched other files, and ${left.length === 1 ? "1 file still differs" : `${left.length} files still differ`} from the mission's last commit.`);
}

/**
 * Remet un fichier dans son état d'avant la mission (R139), sur la branche de la mission, et rien d'autre : un commit qui
 * ne porte que ce chemin. Un fichier créé par la mission est retiré ; un fichier qu'elle a retiré revient. Le chemin se
 * prend à la lettre ; avant le commit, seul ce chemin a changé, sinon rien ne se commite et le reste est remis. Un chemin
 * qui porte un travail non commité ne se remet pas : ce travail serait perdu.
 */
export async function revertFile(dir: string, baseSha: string, path: string): Promise<RevertOutcome> {
  if (!isSafeRepoPath(path)) throw new Error("This file can't be put back: its path is not one of the repository.");
  if (!isCommitSha(baseSha)) throw new Error("The mission has no known starting point.");
  const before = await pendingPaths(dir);
  if (before === null) throw new Error("This file can't be put back: the state of the mission's copy can't be read.");
  // Un travail non commité sur ce chemin, ou sous lui, serait perdu : le retour ne se fait pas, et le message dit pourquoi.
  if ([...before].some((pending) => pending === path || pending.startsWith(`${path}/`))) throw new Error("This file can't be put back: it has changes in the mission's copy that are not committed, and putting it back would lose them.");
  const existedBefore = (await run("git", ["-C", dir, LITERAL, "ls-tree", "--name-only", baseSha, "--", path])).stdout.trim() !== "";
  if (existedBefore) {
    const otherLfsConfig = existsSync(join(dir, ".lfsconfig")) && await lfsConfigChanged(dir, baseSha);
    await runOrThrow("git", ["-C", dir, LITERAL, "checkout", baseSha, "--", path], otherLfsConfig ? { env: withoutLfsDownload() } : {});
  } else await runOrThrow("git", ["-C", dir, LITERAL, "rm", "-f", "-q", "--ignore-unmatch", "--", path]);
  // Avant le commit : seul ce chemin a changé, dans l'index et sur le disque.
  const after = await pendingPaths(dir);
  const others = after === null ? null : [...after].filter((other) => other !== path && !before.has(other));
  if (others === null || others.length > 0) throw stoppedRevert(await putBackAsCommitted(dir, [path, ...(others ?? [])], before));
  const unchanged = await run("git", ["-C", dir, LITERAL, "diff", "--cached", "--quiet", "HEAD", "--", path]);
  if (unchanged.code === 0) return { commit: null };
  await runOrThrow("git", ["-C", dir, LITERAL, "commit", "-m", `Put ${path} back as it was before the mission`.slice(0, 200), "--", path]);
  // La garantie du geste, vérifiée sur ce qui vient d'être écrit : ce commit ne touche que ce fichier (R139).
  const touched = (await runOrThrow("git", ["-C", dir, "-c", "core.quotePath=false", "show", "--no-show-signature", "--name-only", "-z", "--no-renames", "--format=", "HEAD", "--"])).split("\0").filter(Boolean);
  if (touched.length !== 1 || touched[0] !== path) {
    await runOrThrow("git", ["-C", dir, "reset", "--soft", "HEAD~1", "--"]);
    throw stoppedRevert(await putBackAsCommitted(dir, touched, before));
  }
  return { commit: await runOrThrow("git", ["-C", dir, "rev-parse", "HEAD"]) };
}

/** La branche existe-t-elle sur GitHub ? Elle n'y est pas quand la mission n'a rien poussé : le retour reste local. */
export async function branchIsPushed(worktree: Pick<Worktree, "path" | "branch">, repo: RepoConfig): Promise<boolean> {
  const out = await run("git", [...ghCredentialArgs(repo), "-C", worktree.path, "ls-remote", "--heads", "origin", `refs/heads/${worktree.branch}`], { timeoutMs: 60_000 });
  return out.code === 0 && out.stdout.trim() !== "";
}

/**
 * Commandes `setup` de la configuration (ex. `["npm", "ci"]`), lancées dans le worktree avant l'agent. Leur usage de git
 * est l'affaire du projet : il garde ses hooks.
 */
export async function runSetup(worktree: Worktree, commands: string[][]): Promise<void> {
  for (const [file, ...args] of commands) {
    if (!file) continue;
    const result = await run(file, args, { cwd: worktree.path, timeoutMs: 15 * 60_000, keepGitHooks: true });
    if (result.code !== 0) {
      throw new Error(`Setup command failed ("${[file, ...args].join(" ")}", code ${result.code})`);
    }
  }
}

/**
 * Valide ce que l'agent aurait laissé non commité, puis compte les commits de la branche. Un agent qui
 * oublie de commiter ne doit pas faire perdre son travail, ni produire une PR vide.
 */
export async function finalizeCommits(worktree: Worktree, claim: Claim, attribution = false, identity?: GitIdentity,
  remote: string | null = null): Promise<number> {
  const status = await runOrThrow("git", ["-C", worktree.path, "status", "--porcelain"]);
  if (status) {
    await runOrThrow("git", ["-C", worktree.path, "add", "-A"]);
    await runOrThrow("git", ["-C", worktree.path, "commit", "-m", pullRequestTitle(claim.issueKey, claim.title)]);
  }
  await inertCommits(worktree, attribution, identity, remote);
  return missionCommits(worktree, remote);
}

/**
 * Combien de commits de la mission partent : depuis son départ jusqu'à `tip`, le commit qui part, sans ce que `remote`, la
 * base du dépôt, a déjà.
 */
export async function missionCommits(worktree: Pick<Worktree, "path" | "baseSha">, remote: string | null = null, tip = "HEAD"): Promise<number> {
  const count = await runOrThrow("git", ["-C", worktree.path, "rev-list", "--count", ...missionRange(worktree, tip, remote), "--"]);
  return Number.parseInt(count, 10) || 0;
}

/**
 * Les messages des commits de la mission, que l'agent écrit, rendus inertes avant de quitter le poste (pr-text.ts,
 * {@link inertPlain}) : à la fusion, aucun ne ferme une issue, et aucun ne cite une issue d'un commit qu'une personne n'a
 * pas écrit. Une ligne `Co-authored-by:` que l'agent écrit tombe : elle attribuerait le commit à quelqu'un qui n'y est
 * pour rien ; seule reste celle de Claude Code quand la personne l'a réglé (`agent.attribution`). L'auteur et le
 * committeur sont l'identité git de la personne, et rien d'autre : un auteur que l'agent a écrit (`--author`) attribuerait
 * le commit de même. `identity` est celle relue avant que l'agent travaille ({@link gitIdentity}) : un réglage qu'il
 * changerait dans le dépôt ne compte pas ; sans elle, elle se relit ici. Rien n'est réécrit quand aucun commit ne change ;
 * sinon chaque commit est refait sur le même arbre, avec les dates qu'il avait, et la branche avance sur le dernier. Rend
 * le nombre de commits changés.
 */
export async function inertCommits(worktree: Pick<Worktree, "path" | "baseSha">, attribution = false, identity?: GitIdentity,
  remote: string | null = null): Promise<number> {
  const head = await runOrThrow("git", ["-C", worktree.path, "rev-parse", "HEAD"]);
  const done = await rewriteInert(worktree, head, attribution, identity, remote);
  if (done === null) throw new Error("The branch moved while TaskForce rewrote its commits");
  return done.changed;
}

/**
 * {@link inertCommits} depuis un commit nommé, `tip`, celui que TaskForce a lu et testé, jamais depuis HEAD relu : rend le
 * commit qui part, réécrit ou non. La branche n'avance sur la réécriture que si elle est encore à `tip` ; sinon rien ne
 * bouge, et `null` : un commit venu entre-temps, même au même arbre, ne part pas.
 */
export async function inertCommitsAt(worktree: Pick<Worktree, "path" | "baseSha">, tip: string, attribution = false,
  identity?: GitIdentity, remote: string | null = null): Promise<string | null> {
  if (!isCommitSha(tip)) return null;
  return (await rewriteInert(worktree, tip, attribution, identity, remote))?.tip ?? null;
}

/** La réécriture, depuis `tip` : combien de commits ont changé, et le commit qui part ; `null` si la branche n'est plus à `tip`. */
async function rewriteInert(worktree: Pick<Worktree, "path" | "baseSha">, tip: string, attribution: boolean, identity: GitIdentity | undefined,
  remote: string | null): Promise<{ changed: number; tip: string } | null> {
  const dir = worktree.path;
  const listed = await runOrThrow("git", ["-C", dir, "rev-list", "--reverse", "--topo-order", "--parents", ...missionRange(worktree, tip, remote), "--"]);
  const commits = listed.split(/\r?\n/).filter(Boolean).map((line) => line.trim().split(/\s+/));
  const { author, committer } = identity ?? await gitIdentity(dir);
  const kept = new Map<string, { message: string; authorDate: string; committerDate: string; tree: string }>();
  let changed = 0;
  for (const [sha] of commits) {
    if (!sha) continue;
    const message = await runOrThrow("git", ["-C", dir, "log", "--no-show-signature", "-1", "--format=%B", sha, "--"], { raw: true });
    const [an, ae, ad, cn, ce, cd, tree] = (await runOrThrow("git", ["-C", dir, "log", "--no-show-signature", "-1", "--format=%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%T", sha, "--"]))
      .split("\0");
    const inert = inertPlain(withoutCoAuthors(message, attribution));
    const someoneElse = an !== author.name || ae !== author.email || cn !== committer.name || ce !== committer.email;
    if (inert !== message || someoneElse) changed++;
    kept.set(sha, { message: inert, authorDate: ad ?? "", committerDate: cd ?? "", tree: tree ?? "" });
  }
  if (changed === 0) return { changed: 0, tip };
  const remade = new Map<string, string>();
  for (const [sha, ...parents] of commits) {
    const commit = sha ? kept.get(sha) : undefined;
    if (!sha || !commit) continue;
    const env = {
      ...withoutTaskforce(process.env),
      GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_AUTHOR_DATE: commit.authorDate,
      GIT_COMMITTER_NAME: committer.name, GIT_COMMITTER_EMAIL: committer.email, GIT_COMMITTER_DATE: commit.committerDate,
    };
    const parentArgs = parents.flatMap((p) => ["-p", remade.get(p) ?? p]);
    // Le message passe sur stdin, jamais sur la ligne de commande : il y tient entier, quelle que soit sa longueur.
    const made = await runOrThrow("git", ["-C", dir, "commit-tree", commit.tree, ...parentArgs, "-F", "-"], { env, input: commit.message });
    remade.set(sha, made);
  }
  const last = commits.at(-1)?.[0];
  const newHead = last ? remade.get(last) : undefined;
  if (!newHead) return { changed: 0, tip };
  // La branche n'avance que si elle est encore à `tip` : la comparaison et le déplacement se font d'un seul geste de git.
  const moved = await run("git", ["-C", dir, "update-ref", "-m", "TaskForce: inert commit messages", "HEAD", newHead, tip]);
  return moved.code === 0 ? { changed, tip: newHead } : null;
}

/** Qui signe un commit : l'auteur et le committeur, chacun un nom et une adresse. */
export interface GitIdentity {
  author: { name: string; email: string };
  committer: { name: string; email: string };
}

/**
 * L'identité git de la personne, comme git la prendrait pour un commit d'elle dans ce dépôt : ses réglages et son
 * environnement, sans ce que TaskForce y ajoute. Sans identité, git refuse, et le runner avec lui.
 */
export async function gitIdentity(dir: string): Promise<GitIdentity> {
  return { author: await identOf(dir, "GIT_AUTHOR_IDENT"), committer: await identOf(dir, "GIT_COMMITTER_IDENT") };
}

async function identOf(dir: string, which: "GIT_AUTHOR_IDENT" | "GIT_COMMITTER_IDENT"): Promise<{ name: string; email: string }> {
  const ident = await runOrThrow("git", ["-C", dir, "var", which], { env: withoutTaskforce(process.env) });
  const found = /^(.*) <([^<>]*)> \d+ [+-]\d{4}$/.exec(ident.trim());
  if (!found) throw new Error("Git did not give your identity for this repository: set user.name and user.email, then try again");
  return { name: found[1] ?? "", email: found[2] ?? "" };
}

/** Une ligne qui attribue le commit sur GitHub, quelle que soit sa casse. */
const CO_AUTHOR = /^\s*co-authored-by\s*:/i;
/**
 * Celle que Claude Code écrit quand la personne le règle (`agent.attribution`) : une seule adresse sur la ligne, la sienne.
 * Une ligne qui en nomme une autre avant elle tombe comme les autres.
 */
const OWN_ATTRIBUTION = /^\s*co-authored-by\s*:[^<>]*<noreply@anthropic\.com>\s*$/i;

/** Le message sans les lignes `Co-authored-by:`, sauf celle que le réglage de la personne demande ; tel quel sans elles. */
export function withoutCoAuthors(message: string, attribution: boolean): string {
  const lines = message.split("\n");
  const kept = lines.filter((line) => !CO_AUTHOR.test(line) || (attribution && OWN_ATTRIBUTION.test(line)));
  return kept.length === lines.length ? message : `${kept.join("\n").replace(/\s+$/, "")}\n`;
}

/** L'arbre d'un commit : ce qu'il contient, quels que soient son message et ses parents. Null s'il ne se lit pas. */
export async function treeOf(dir: string, commit: string): Promise<string | null> {
  if (!isCommitSha(commit)) return null;
  const out = await run("git", ["-C", dir, "rev-parse", "--verify", "-q", `${commit}^{tree}`]);
  return out.code === 0 && /^[0-9a-f]{40,64}$/.test(out.stdout.trim()) ? out.stdout.trim() : null;
}

/** Le commit où est la branche de la mission. */
export async function headSha(dir: string): Promise<string> {
  return runOrThrow("git", ["-C", dir, "rev-parse", "HEAD"]);
}

/** `owner/name` d'une adresse de dépôt GitHub (https, ssh ou `git@`), sinon null. */
export function repoOfRemote(url: string): string | null {
  const found = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i
    .exec(url.trim());
  return found?.[1] ?? null;
}

/**
 * Le dépôt où `origin` pousse vraiment, tel que git le lit (`pushurl`, `insteadOf` compris) : la pull request s'ouvre
 * sur le dépôt de la tâche, la branche doit y aller. Null quand il ne se lit pas comme un dépôt GitHub.
 */
export async function originRepo(dir: string): Promise<string | null> {
  const url = await runOrThrow("git", ["-C", dir, "remote", "get-url", "--push", "origin"]).catch(() => "");
  return repoOfRemote(url);
}

/**
 * `origin` lit et pousse sur un seul et même dépôt GitHub, chacune de ses adresses comprise (`url`, `pushurl`, `insteadOf`) :
 * la base et la branche se relisent là où la branche part. Faux sinon, et rien ne part.
 */
export async function originReadsWhereItPushes(dir: string): Promise<boolean> {
  const urls = async (...flags: string[]): Promise<string[]> =>
    (await runOrThrow("git", ["-C", dir, "remote", "get-url", ...flags, "--all", "origin"]).catch(() => ""))
      .split(/\r?\n/).map((url) => url.trim()).filter(Boolean);
  const all = [...await urls(), ...await urls("--push")];
  const repos = new Set(all.map((url) => repoOfRemote(url)?.toLowerCase() ?? null));
  return all.length > 0 && repos.size === 1 && !repos.has(null);
}

/**
 * L'adresse où `origin` pousse, telle que git la lit, quand elle et chacune des autres adresses d'`origin` nomment le dépôt de
 * la tâche ({@link originReadsWhereItPushes}) : le runner relit la base, pousse et relit la branche à cette adresse même, et
 * non par le nom `origin`, qu'un processus pourrait faire pointer ailleurs entre le contrôle et l'envoi. Null sinon : rien
 * ne se relit sur le dépôt, et rien ne part.
 */
export async function originAddress(dir: string, repoName: string | null | undefined): Promise<string | null> {
  if (!repoName || !(await originReadsWhereItPushes(dir))) return null;
  const url = (await runOrThrow("git", ["-C", dir, "remote", "get-url", "--push", "origin"]).catch(() => "")).trim();
  return url !== "" && repoOfRemote(url)?.toLowerCase() === repoName.toLowerCase() ? url : null;
}

/**
 * Les réglages que git, l'outil de GitHub, ou la préparation d'une autre mission du même clone écrivent d'eux-mêmes pendant
 * une mission, sans effet sur l'envoi : le runner pousse vers une adresse et une référence écrites en entier, et ouvre la pull
 * request en nommant le dépôt et la branche.
 */
const WRITTEN_ALONE: readonly RegExp[] = [/^branch\./s, /^remote\..*\.gh-resolved$/s, /^lfs\..*\.access$/s, /^lfs\.repositoryformatversion$/s];

/** Ce que git lit pour ce dossier, includes compris. */
export interface GitSettings {
  /** Chaque réglage, tel que `git config --null --list` le donne (`remote.origin.url\n<valeur>`), dans son ordre. */
  entries: readonly string[];
  /** Chaque règle `url.<base>.insteadOf` ou `url.<base>.pushInsteadOf` : la base, et le début d'adresse qu'elle remplace. */
  rewrites: ReadonlyArray<{ base: string; value: string }>;
  /** Le nom de chaque réglage, tel que git le donne (`remote.origin.url`). */
  names: readonly string[];
}

/** Les réglages tels que `git config --null --list` les donne : un par entrée, jamais coupés aux lignes. */
export function readSettings(listed: string): GitSettings {
  const entries = listed.split("\0").filter((entry) => entry !== "");
  const names = entries.map((entry) => entry.split("\n", 1)[0] ?? "");
  const rewrites = entries.flatMap((entry) => {
    const cut = entry.indexOf("\n");
    const found = /^url\.(.*)\.(?:insteadof|pushinsteadof)$/is.exec(cut < 0 ? entry : entry.slice(0, cut));
    // Une règle sans valeur vise toute adresse.
    return found ? [{ base: found[1] ?? "", value: cut < 0 ? "" : entry.slice(cut + 1) }] : [];
  });
  return { entries, rewrites, names };
}

/**
 * Les réglages de git pour ce dossier ({@link GitSettings}) ; null quand git ne les donne pas. Relevés à la préparation, avant
 * l'agent, puis comparés avant la carte, avant la poussée, avant la relecture et avant l'ouverture de la pull request.
 */
export async function gitSettings(dir: string): Promise<GitSettings | null> {
  const list = await run("git", ["-C", dir, "config", "--null", "--list"], { timeoutMs: 60_000 });
  return list.code === 0 ? readSettings(list.stdout) : null;
}

/**
 * Les réglages sont ceux du début de la mission, entrée par entrée, sauf ceux qui s'écrivent d'eux-mêmes
 * ({@link WRITTEN_ALONE}). Une commande de préparation d'une autre mission du même clone qui écrit un autre réglage pendant
 * celle-ci la retient : rien ne part, dans le sens sûr.
 */
export function sameSettings(before: GitSettings, now: GitSettings): boolean {
  const kept = (settings: GitSettings): string[] => settings.entries.filter((entry) => {
    const name = entry.split("\n", 1)[0] ?? "";
    return !WRITTEN_ALONE.some((alone) => alone.test(name));
  });
  const was = kept(before);
  const is = kept(now);
  return was.length === is.length && was.every((entry, i) => entry === is[i]);
}

/** Ce que dit le runner quand les réglages de git ont changé depuis le début de la mission. */
export const GIT_SETTINGS_CHANGED = "git's settings for this repository changed during the mission";

/** Ce que dit le runner quand il ne lit pas les réglages de git. */
export const GIT_SETTINGS_UNREAD = "TaskForce could not read git's settings for this repository";

/**
 * La branche ne part que si aucun réglage de git n'envoie l'adresse vérifiée ailleurs. Volontairement plus simple que la
 * lecture de git, et plus stricte ; la règle courante (`url.git@github.com:.insteadOf = https://github.com/`) passe. Null
 * quand rien ne l'envoie ailleurs ; sinon, pourquoi, dans le ton d'{@link originRefusal}.
 */
export function addressSentElsewhere(settings: GitSettings | null, address: string, repoName: string): string | null {
  if (settings === null) return GIT_SETTINGS_UNREAD;
  const repo = repoName.toLowerCase();
  const rewritten = settings.rewrites.filter((rule) => address.startsWith(rule.value))
    .map((rule) => rule.base + address.slice(rule.value.length));
  const own = `remote.${address}.`;
  const named = settings.names.some((name) => name.startsWith(own) && !name.slice(own.length).includes("."));
  return named || rewritten.some((url) => repoOfRemote(url)?.toLowerCase() !== repo)
    ? `git's settings on this computer could send the address TaskForce checked elsewhere than ${repoName}`
    : null;
}

/**
 * Pourquoi la branche ne part pas, ou ne se relit pas, à l'adresse vérifiée, au moment même : les réglages de git ont changé
 * depuis le début de la mission ({@link sameSettings}), ou l'un d'eux l'envoie ailleurs ({@link addressSentElsewhere}). Sans
 * `since`, seulement le second : un geste hors d'une mission n'a pas de début à comparer. Null quand rien ne l'en empêche.
 */
export async function addressHeld(
  dir: string, address: string, repoName: string, since?: GitSettings | null,
): Promise<string | null> {
  const now = await gitSettings(dir);
  if (now === null || since === null) return GIT_SETTINGS_UNREAD;
  if (since !== undefined && !sameSettings(since, now)) return GIT_SETTINGS_CHANGED;
  return addressSentElsewhere(now, address, repoName);
}

/**
 * Pourquoi la branche ne part pas vers le dépôt de la tâche, d'après ce qu'`origin` donne : d'abord l'adresse où il pousse,
 * puis celles où il lit. Null quand `origin` lit et pousse sur ce seul dépôt.
 */
export function originRefusal(pushesTo: string | null, readsWherePushes: boolean, repoName: string): string | null {
  if (pushesTo === null) return `the worktree pushes to an address that TaskForce does not read as a repository on GitHub, not to ${repoName}`;
  if (pushesTo.toLowerCase() !== repoName.toLowerCase()) return `the worktree pushes to ${pushesTo}, not to ${repoName}`;
  if (!readsWherePushes) {
    return `the worktree reads its repository at another address than the one it pushes to, so TaskForce cannot read what ${repoName} already has`;
  }
  return null;
}

/**
 * Le commit qu'`origin` a pour une référence, sur la ligne de cette référence exactement : `ls-remote` prend une référence par
 * sa fin, et `refs/heads/a/refs/heads/main` répond aussi à `refs/heads/main`. Null quand le dépôt ne répond pas ou ne l'a pas.
 */
async function originRef(dir: string, repo: RepoConfig, ref: string, address: string): Promise<string | null> {
  const out = await runOrThrow("git", [...ghCredentialArgs(repo), "-C", dir, "ls-remote", address, ref], { timeoutMs: 2 * 60_000 })
    .catch(() => "");
  const line = out.split(/\r?\n/).map((row) => row.trim().split(/\s+/)).find((row) => row[1] === ref);
  const sha = line?.[0] ?? "";
  return isCommitSha(sha) ? sha : null;
}

/**
 * Les commits d'une mission jusqu'à `head` : depuis le commit d'où elle part, retenu au départ (`baseSha`), sans ce que le
 * dépôt a déjà sur sa branche de base ({@link remoteBase}). Jamais depuis `origin/<base>` : tout git du dépôt peut déplacer
 * cette référence, et un commit qu'elle couvrirait sortirait de la liste et de la réécriture, puis partirait quand même.
 */
export function missionRange(worktree: Pick<Worktree, "baseSha">, head: string, remote: string | null = null): string[] {
  return [head, "--not", worktree.baseSha, ...(remote && remote !== worktree.baseSha ? [remote] : [])];
}

/**
 * La tête de la branche de base telle que le dépôt la donne au moment de partir, quand ce poste a ce commit : ce qu'elle
 * couvre est déjà sur le dépôt et ne part pas. Null quand le dépôt ne répond pas ou que ce poste ne l'a pas : les commits
 * se comptent alors depuis `baseSha` seul. `address` : où lire, l'adresse vérifiée d'`origin` ({@link originAddress}).
 */
export async function remoteBase(worktree: Pick<Worktree, "path">, repo: RepoConfig, address = "origin"): Promise<string | null> {
  const sha = await originRef(worktree.path, repo, `refs/heads/${repo.baseBranch}`, address);
  if (sha === null) return null;
  const here = await run("git", ["-C", worktree.path, "cat-file", "-e", `${sha}^{commit}`]);
  return here.code === 0 ? sha : null;
}

/** Le commit de la branche sur le dépôt, relu après la poussée ; null quand le dépôt ne l'a pas. */
export async function remoteHead(worktree: Pick<Worktree, "path" | "branch">, repo: RepoConfig, address = "origin"): Promise<string | null> {
  return originRef(worktree.path, repo, `refs/heads/${worktree.branch}`, address);
}

/** La tête d'une pull request, relue sur GitHub après son ouverture ; null quand elle ne se lit pas. */
export async function pullRequestHead(url: string): Promise<string | null> {
  const out = await runOrThrow("gh", ["pr", "view", url, "--json", "headRefOid", "--jq", ".headRefOid"], { timeoutMs: 60_000 })
    .catch(() => "");
  return isCommitSha(out.trim()) ? out.trim() : null;
}

/**
 * Pousse la branche d'une mission, ses fichiers LFS d'abord. Lève {@link LfsConfigChangedError} si c'est à la personne de le
 * faire. Avec `head`, c'est ce commit qui part (`<head>:refs/heads/<branche>`), celui que la carte a montré, et non la
 * branche telle qu'elle est au moment de pousser. Avec `address`, la branche part à cette adresse, l'adresse vérifiée
 * d'`origin` ({@link originAddress}), et non par le nom `origin`, ses fichiers LFS aussi ; avec `repoName`, ils ne partent que si
 * aucune règle de réécriture n'envoie leur adresse ailleurs ({@link lfsSentElsewhere}).
 */
export async function pushBranch(worktree: Worktree, repo: RepoConfig, head?: string, address = "origin", repoName?: string): Promise<void> {
  await pushLfsFiles(worktree, repo, head, address === "origin" ? undefined : address, repoName);
  const what = head ? `${head}:refs/heads/${worktree.branch}` : worktree.branch;
  // Jamais de --force : la branche est neuve, un refus ici est un vrai problème à remonter. Elle seule part : pas celle d'un
  // dépôt imbriqué, même si la personne a réglé `push.recurseSubmodules` ou `submodule.recurse`.
  await runOrThrow("git", [...ghCredentialArgs(repo), "-C", worktree.path, "push", "--no-recurse-submodules", "-u", address, what], {
    timeoutMs: 5 * 60_000,
  });
}

/**
 * Pousse la branche à l'adresse vérifiée ({@link pushBranch}), seulement si rien ne l'en empêche au moment même
 * ({@link addressHeld}) : sinon rien ne part, et dit pourquoi. Null quand elle est partie.
 */
export async function pushChecked(
  worktree: Worktree, repo: RepoConfig, head: string, address: string, repoName: string, since?: GitSettings | null,
): Promise<string | null> {
  const held = await addressHeld(worktree.path, address, repoName, since);
  if (held !== null) return held;
  await pushBranch(worktree, repo, head, address, repoName);
  return null;
}

/** `gh repo view --json visibility` -> la visibilité que les règles connaissent ; `INTERNAL` ou illisible : null. */
export function visibilityOf(output: string): "public" | "private" | null {
  const value = output.trim().toUpperCase();
  return value === "PUBLIC" ? "public" : value === "PRIVATE" ? "private" : null;
}

/**
 * Visibilité du dépôt sur GitHub, pour juger les sorties. Inconnue (dépôt `internal`, `gh` sans réponse), elle n'est
 * pas devinée : aucune règle qui la demande ne s'applique, et la sortie est demandée.
 */
export async function repoVisibility(fullName: string): Promise<"public" | "private" | null> {
  const out = await runOrThrow("gh", ["repo", "view", fullName, "--json", "visibility", "--jq", ".visibility"], { timeoutMs: 60_000 })
    .catch(() => "");
  return visibilityOf(out);
}

/**
 * Ce que porte la pull request (R49, séance n°8) : les faits du runner d'abord, chacun tiré de ce qu'il a vraiment fait,
 * puis le résumé de l'agent sous son nom. Le récit de l'agent, écrit avant le push, ne dit plus « nothing pushed » au
 * dessus d'une branche poussée.
 */
export interface PullRequestReport {
  /** Ce que TaskForce a fait : la branche poussée, la pull request ouverte et par quelle règle, les tests. */
  facts: string[];
  /** Le résumé de l'agent, tel qu'il l'a écrit. */
  summary: string;
  /** La fin de la sortie des tests, quand ils ont tourné. */
  testOutput?: string;
}

/** Au-delà, la carte ne montrerait pas tout ce qui part : la poussée se demande seule (`DeliveryAgreements`). */
export const MAX_COMMITS = 100;
export const MAX_COMMIT_TEXT = 60_000;

/**
 * Les commits que la pull request portera, du plus ancien au plus récent, chacun son SHA et son message entier, déjà
 * inerte ({@link inertCommits}) : la personne les lit sur la carte, car la pull request les montre (B2). Null quand ils
 * dépassent ce qu'une carte montre : la poussée se demande alors seule.
 */
export async function commitsOf(worktree: Pick<Worktree, "path" | "baseSha">, head: string, remote: string | null = null): Promise<DeliveryCommit[] | null> {
  const listed = await runOrThrow("git", ["-C", worktree.path, "log", "--no-show-signature", "--reverse", "--format=%H%x00%B%x1e",
    ...missionRange(worktree, head, remote), "--"],
    { raw: true });
  const commits = listed.split("\x1e").map((entry) => entry.replace(/^\r?\n/, "")).filter((entry) => entry.includes("\0"))
    .map((entry) => {
      const at = entry.indexOf("\0");
      return { sha: entry.slice(0, at).trim(), message: entry.slice(at + 1).replace(/\s+$/, "") };
    });
  const chars = commits.reduce((sum, c) => sum + [...c.message].length, 0);
  return commits.length === 0 || commits.length > MAX_COMMITS || chars > MAX_COMMIT_TEXT ? null : commits;
}

/** Le titre et le corps d'une pull request, composés avant de demander : la personne accorde ce texte-là (B2). */
export interface PullRequestText {
  title: string;
  body: string;
}

/** Le titre et le corps de la pull request d'une mission, inertes (pr-text.ts). */
export function pullRequestText(claim: Claim, report: PullRequestReport): PullRequestText {
  return { title: pullRequestTitle(claim.issueKey, claim.title), body: pullRequestBody(claim, report) };
}

/** Ouvre la pull request avec `gh`, avec ce titre et ce corps tels quels, et rend son URL. Aucune fusion : la revue reste humaine. */
export async function openPullRequest(
  worktree: Worktree, repo: RepoConfig, claim: Claim, text: PullRequestText, home: string,
): Promise<string> {
  const bodyFile = join(home, "tmp", `run-${claim.runId}-pr.md`);
  mkdirSync(join(home, "tmp"), { recursive: true });
  writeFileSync(bodyFile, text.body, "utf8");
  try {
    const out = await runOrThrow("gh", [
      "pr", "create",
      "--repo", claim.repoFullName ?? "",
      "--base", repo.baseBranch,
      "--head", worktree.branch,
      "--title", text.title,
      "--body-file", bodyFile,
    ], { cwd: worktree.path, timeoutMs: 2 * 60_000 });
    const url = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^https?:\/\//.test(l)).pop();
    if (!url) throw new Error(`gh pr create returned no URL: ${out.slice(-200)}`);
    return url;
  } finally {
    rmSync(bodyFile, { force: true });
  }
}

/**
 * Le corps de la pull request. Les faits sont de TaskForce ; le titre de l'issue, le nom du projet, le résumé de l'agent
 * et la sortie des tests sont rendus inertes (pr-text.ts) : aucune balise, image, mention ni référence n'agit sur GitHub.
 * Le numéro du run s'écrit sans `#`, qui citerait l'issue de même numéro du dépôt. Le corps tient en
 * {@link MAX_PR_BODY} caractères : la personne le lit en entier avant d'accorder, et TaskForce le garde tel quel.
 */
export function pullRequestBody(claim: Claim, report: PullRequestReport): string {
  const tests = report.testOutput ? cutEnd(report.testOutput, MAX_TEST_OUTPUT) : undefined;
  for (let budget = MAX_SUMMARY; ; budget = Math.floor(budget / 2)) {
    const body = composedBody(claim, report.facts, cut(report.summary.trim(), budget), tests);
    if (body.length <= MAX_PR_BODY || budget < 500) return body;
  }
}

/** Le plus long corps de pull request que TaskForce compose : le serveur en refuse un plus long, GitHub s'arrête à 65 536. */
export const MAX_PR_BODY = 60_000;
const MAX_SUMMARY = 30_000;
const MAX_TEST_OUTPUT = 10_000;

function composedBody(claim: Claim, facts: string[], summary: string, testOutput: string | undefined): string {
  const lines = [
    `## ${inertInline(`${claim.issueKey}: ${claim.title}`)}`,
    "",
    "### What TaskForce did",
    ...facts.map((fact) => `- ${fact}`),
    "",
    "### The agent's summary",
    "",
    inertMarkdown(summary),
  ];
  if (testOutput) {
    lines.push("", "<details><summary>Test output</summary>", "", codeBlock(testOutput), "", "</details>");
  }
  lines.push(
    "",
    "---",
    `Delegated from TaskForce (${inertInline(claim.projectName)}, run ${claim.runId}) and produced by a coding agent.`,
    "Review before merging: nothing is merged automatically.",
    "",
  );
  return lines.join("\n");
}

export async function removeWorktree(repo: RepoConfig, worktree: Pick<Worktree, "path">): Promise<void> {
  await run("git", ["-C", repo.path, "worktree", "remove", "--force", worktree.path]);
}
