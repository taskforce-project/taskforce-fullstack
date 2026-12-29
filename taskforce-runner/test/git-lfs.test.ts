import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { devNull, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it } from "node:test";
import { promisify } from "node:util";

import type { Claim, RunnerCommand } from "../src/api.js";
import { executeRevert } from "../src/commands.js";
import type { RepoConfig } from "../src/config.js";
import {
  finalizeCommits, ghCredentialArgs, LfsConfigChangedError, prepareWorktree, pushBranch, removeWorktree, reopenWorktree, revertFile, type Worktree,
} from "../src/git.js";
import { bundleDigest, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { resolveCommand, run } from "../src/proc.js";

/**
 * Git LFS pendant une mission (README, « Git hooks ») : sans les hooks, le runner envoie lui-même les fichiers LFS de la
 * branche, à l'adresse du dépôt au départ de la mission. Avec le vrai Git LFS, et un serveur de fichiers LFS sur ce poste.
 */

const NO_LFS = spawnSync("git", ["lfs", "version"]).status === 0 ? false : "Git LFS n'est pas installé sur ce poste";

const RULES = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;

const claim: Claim = {
  runId: 7, issueId: 55, issueKey: "WEB-12", title: "Fix the footer", description: null, projectId: 12, projectName: "Website",
  workspaceSlug: "acme", repoFullName: "acme/website", model: null, sessionExpiresAt: "",
};

const ATTRIBUTES = "*.bin filter=lfs diff=lfs merge=lfs -text\n";
const POINTER = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n/;
const lfsConfig = (url: string): string => `[lfs]\n\turl = ${url}\n`;
/** Windows et macOS ouvrent `.LFSCONFIG` pour `.lfsconfig`, et Git LFS avec eux. */
const ANY_CASE = process.platform === "win32" || process.platform === "darwin";

/** Un git de la personne, sans rien du runner ; sans bloquer, puisque le serveur LFS répond depuis ce même processus. */
const person = async (dir: string, ...args: string[]): Promise<string> => (await promisify(execFile)("git", ["-C", dir, ...args])).stdout.trim();
/** Le même, sans les hooks que Git LFS installe : plus court, quand l'essai n'en dépend pas. */
const quietly = (dir: string, ...args: string[]): Promise<string> => person(dir, "-c", `core.hooksPath=${devNull}`, ...args);

interface Server {
  url: string;
  /** Ce qu'on lui a demandé depuis le dernier appel : `upload`, `download`, ou le chemin d'une autre demande. */
  asked: () => string[];
  close: () => Promise<void>;
}

/** Un serveur LFS sur ce poste : il garde ce qu'on lui envoie, et le rend. */
async function lfsServer(): Promise<Server> {
  const contents = new Map<string, Buffer>();
  let log: string[] = [];
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      const [path, body] = [request.url ?? "", Buffer.concat(parts)];
      const oid = path.split("/").pop() ?? "";
      if (path.endsWith("/objects/batch")) {
        const { operation, objects } = JSON.parse(body.toString("utf8")) as { operation: string; objects: Array<{ oid: string; size: number }> };
        log.push(operation);
        response.setHeader("Content-Type", "application/vnd.git-lfs+json");
        response.end(JSON.stringify({ objects: objects.map((object) => ({ ...object, actions: { [operation]: { href: `${url}/content/${object.oid}` } } })) }));
        return;
      }
      if (request.method === "PUT") contents.set(oid, body);
      else if (request.method !== "GET") log.push(path);
      const content = contents.get(oid);
      response.statusCode = content ? 200 : 404;
      response.end(request.method === "GET" ? content : undefined);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    asked: () => {
      const before = log;
      log = [];
      return before;
    },
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

interface Scene {
  root: string;
  home: string;
  origin: string;
  repo: RepoConfig;
  server: Server;
}

/** Un dépôt et son origine, avec ces fichiers sur `main` ; la personne a Git LFS, et git change les fins de ligne. */
async function scene(main: (url: string) => Record<string, string>, test: (scene: Scene) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "tf-lfs-"));
  const server = await lfsServer();
  try {
    const [origin, path] = [join(root, "origin.git"), join(root, "repo")];
    execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
    execFileSync("git", ["init", "--quiet", "-b", "main", path]);
    for (const [key, value] of [
      ["user.email", "tester@example.test"], ["user.name", "Tester"], ["core.autocrlf", "true"], ["core.safecrlf", "false"],
      ["filter.lfs.clean", "git-lfs clean -- %f"], ["filter.lfs.smudge", "git-lfs smudge -- %f"],
      ["filter.lfs.process", "git-lfs filter-process"], ["filter.lfs.required", "true"],
    ] as const) await person(path, "config", key, value);
    await person(path, "remote", "add", "origin", origin);
    for (const [name, text] of Object.entries({ "a.txt": "one\n", ...main(server.url) })) writeFileSync(join(path, name), text);
    await quietly(path, "add", "-A");
    await quietly(path, "commit", "--quiet", "-m", "first");
    await quietly(path, "push", "--quiet", "-u", "origin", "main");
    await test({ root, home: join(root, "home"), origin, repo: { path, baseBranch: "main", setup: [] }, server });
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

const lfsFile = (text: string): Record<string, string> => ({ ".gitattributes": ATTRIBUTES, "a.bin": text });

/** Une mission qui écrit ces fichiers, commités par le runner. */
async function mission({ repo, home }: Scene, files: Record<string, string>): Promise<Worktree> {
  const open = await prepareWorktree(repo, claim, home);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(open.path, name), text);
  assert.equal(await finalizeCommits(open, claim), 1);
  return open;
}

/** Le contenu d'un fichier LFS est-il arrivé à l'origine ? */
function arrived(origin: string, text: string): boolean {
  const oid = createHash("sha256").update(text).digest("hex");
  return existsSync(join(origin, "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4), oid));
}

const pushed = (origin: string, branch: string): boolean => spawnSync("git", ["-C", origin, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0;

/** Ce que le runner lit avant chacune de ses commandes git : les hooks déclarés (proc.ts, `declaredHooks`). */
const HOOKS_READ = "^hook\\.";

/** Les commandes git que le runner lance pendant `what`, avec leurs options ; pas celles que git lance à son tour. */
async function gitCommands({ root }: Scene, what: () => Promise<unknown>): Promise<string[][]> {
  const file = join(root, "trace.json");
  process.env.GIT_TRACE2_EVENT = file;
  try {
    await what();
  } finally {
    delete process.env.GIT_TRACE2_EVENT;
  }
  const events = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { event: string; sid: string; argv?: string[] });
  rmSync(file);
  return events.filter((event) => event.event === "start" && !event.sid.includes("/")).map((event) => (event.argv ?? []).slice(1))
    .filter((args) => args.at(-1) !== HOOKS_READ);
}

/** Le nom de la commande, après les options de git (`-C dossier`, `-c réglage`). */
const nameOf = (args: string[]): string | undefined => args.find((arg, i) => !arg.startsWith("-") && !/^-[cC]$/.test(args[i - 1] ?? ""));

/** Un git sans Git LFS, comme après l'avoir désinstallé : il passe tout le reste au vrai. */
async function withoutGitLfs(root: string, test: () => Promise<void>): Promise<void> {
  const bin = join(root, "bin");
  const before = process.env.PATH ?? "";
  const real = process.platform === "win32" ? resolveCommand("git").file : execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  mkdirSync(bin);
  writeFileSync(join(bin, "git.mjs"), `import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
if (args.includes("lfs")) process.exit(1);
process.env.PATH = ${JSON.stringify(before)};
process.exit(spawnSync(${JSON.stringify(real)}, args, { stdio: "inherit" }).status ?? 1);
`);
  writeFileSync(join(bin, "git.cmd"), `@"${process.execPath}" "%~dp0git.mjs" %*\r\n`);
  writeFileSync(join(bin, "git"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "git.mjs")}" "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  process.env.PATH = [bin, ...before.split(delimiter).filter((folder) => !existsSync(join(folder, "git.exe")))].join(delimiter);
  try {
    assert.equal((await run("git", ["lfs", "version"])).code, 1);
    await test();
  } finally {
    process.env.PATH = before;
  }
}

// Chaque commande de Git LFS est lente : un essai raconte une histoire entière, sur un seul dépôt.
describe("les fichiers LFS d'une mission", { skip: NO_LFS }, () => {
  it("le premier fichier LFS du dépôt : son contenu part avant la branche, avec les mêmes identifiants qu'elle", () => scene(() => ({}), async (here) => {
    const open = await mission(here, lfsFile("two\n"));
    const managed = { ...here.repo, managed: true };
    const sent = (await gitCommands(here, () => pushBranch(open, managed))).slice(-2);
    assert.deepEqual(sent.map(nameOf), ["lfs", "push"]);
    for (const args of sent) assert.deepEqual(args.slice(0, 4), ghCredentialArgs(managed), args.join(" "));
    assert.ok(arrived(here.origin, "two\n"));
    assert.match(`${await person(here.origin, "show", `${open.branch}:a.bin`)}\n`, POINTER);
  }));

  it("sans fichier LFS dans les commits de la mission : rien ne part par Git LFS, rien ne l'appelle, et la branche part", () => scene(() => lfsFile("one\n"), async (here) => {
    const open = await mission(here, { "a.txt": "two\n" });
    here.server.asked();
    await person(here.repo.path, "config", "lfs.url", here.server.url);
    const sent = await gitCommands(here, () => pushBranch(open, here.repo));
    assert.deepEqual(sent.filter((args) => nameOf(args) === "lfs" && args.includes("push")), []);
    assert.deepEqual(here.server.asked(), []);
    assert.ok(pushed(here.origin, open.branch));
  }));

  it("un fichier LFS, et un réglage qui donne à Git LFS une autre adresse : rien ne part, et la phrase dit quoi faire", () => scene(() => ({}), async (here) => {
    const open = await mission(here, lfsFile("two\n"));
    for (const key of ["lfs.url", "lfs.pushurl", "remote.origin.lfsurl", "remote.origin.lfspushurl"]) {
      await person(here.repo.path, "config", key, here.server.url);
      await assert.rejects(pushBranch(open, here.repo), (error: Error) => {
        assert.ok(error instanceof LfsConfigChangedError, key);
        assert.ok(error.message.startsWith("Nothing was pushed: git's settings on this computer could send this task's Git LFS files"), error.message);
        assert.ok(error.message.includes(open.path) && error.message.includes(`git lfs push origin ${open.branch}, then git push -u origin ${open.branch}`), error.message);
        return true;
      });
      await person(here.repo.path, "config", "--unset", key);
    }
    assert.deepEqual(here.server.asked(), []);
    assert.ok(!arrived(here.origin, "two\n") && !pushed(here.origin, open.branch));
    await pushBranch(open, here.repo);
    assert.ok(arrived(here.origin, "two\n") && pushed(here.origin, open.branch));
  }));

  it("les fichiers LFS partent à l'adresse vérifiée de la branche, et non par le nom `origin`, à la poussée comme au retour en arrière", () => scene(() => ({}), async (here) => {
    const open = await mission(here, { ...lfsFile("two\n"), "a.txt": "two\n" });
    // Git pousse à l'origine ; Git LFS, par le nom `origin`, refait l'adresse depuis `pushurl` et l'enverrait ailleurs. Des
    // adresses écrites en entier, comme celles de GitHub : Git LFS ne prend pas un chemin à la place d'une adresse.
    const elsewhere = join(here.root, "elsewhere.git");
    execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", elsewhere]);
    const [address, other] = [pathToFileURL(here.origin).href, pathToFileURL(elsewhere).href];
    const named = "git@example.test:acme/website.git";
    await person(here.repo.path, "config", "remote.origin.pushurl", named);
    await person(here.repo.path, "config", `url.${address}.insteadOf`, named);
    await person(here.repo.path, "config", `url.${other}.pushInsteadOf`, named);
    assert.equal(await person(here.repo.path, "remote", "get-url", "--push", "origin"), address);
    const sentTo = (sent: string[][]): string[] => sent.filter((args) => nameOf(args) === "lfs" && args.includes("push"))
      .map((args) => args[args.indexOf("push") + 1] ?? "");

    assert.deepEqual(sentTo(await gitCommands(here, () => pushBranch(open, here.repo, undefined, address))), [address]);
    assert.ok(arrived(here.origin, "two\n") && pushed(here.origin, open.branch));

    await removeWorktree(here.repo, open);
    const order: RunnerCommand = {
      commandId: 1, runId: 7, kind: "REVERT_FILE", path: "a.txt", branch: open.branch, base: open.baseSha, worktreeRun: 7,
      repoFullName: "acme/website", rules: { ...RULES, digest: bundleDigest(RULES) },
    };
    const reverted = await gitCommands(here, async () => {
      const result = await executeRevert({ home: here.home, repos: {}, autoClone: false, keepWorktree: false }, order, {
        repoFor: async () => here.repo, visibilityOf: async () => "private", addressOf: async () => address,
      });
      assert.equal(result.ok, true, result.message);
    });
    assert.deepEqual(sentTo(reverted), [address]);
    assert.equal(await person(here.origin, "show", `${open.branch}:a.txt`), "one");
    assert.ok(!existsSync(join(elsewhere, "lfs")));
  }));

  it("des fichiers LFS rangés ailleurs que dans `.git/lfs` (`lfs.storage`) : ils partent aussi", () => scene(() => ({}), async (here) => {
    await person(here.repo.path, "config", "lfs.storage", join(here.root, "storage"));
    const open = await mission(here, lfsFile("two\n"));
    assert.ok(existsSync(join(here.root, "storage", "objects")) && !existsSync(join(here.repo.path, ".git", "lfs")));
    await pushBranch(open, here.repo);
    assert.ok(arrived(here.origin, "two\n") && pushed(here.origin, open.branch));
  }));

  it("le `.lfsconfig` du dépôt : les fichiers partent à son adresse ; retiré par la mission, rien ne part", () => scene((url) => ({ ".lfsconfig": lfsConfig(url) }), async (here) => {
    const open = await mission(here, lfsFile("two\n"));
    // Le même fichier qu'au départ, aux fins de ligne près.
    assert.match(readFileSync(join(open.path, ".lfsconfig"), "utf8"), /\r\n/);
    await pushBranch(open, here.repo);
    assert.ok(here.server.asked().includes("upload"));
    const before = await person(here.origin, "rev-parse", open.branch);

    rmSync(join(open.path, ".lfsconfig"));
    assert.equal(await finalizeCommits(open, claim), 2);
    await assert.rejects(pushBranch(open, here.repo), LfsConfigChangedError);
    assert.equal(await person(here.origin, "rev-parse", open.branch), before);
  }));

  it("un `.lfsconfig` de la mission : rien ne part et la phrase dit quoi faire ; remis comme avant, la branche repart", () => scene(() => ({}), async (here) => {
    const { server, origin, repo, home } = here;
    const open = await mission(here, { ...lfsFile("two\n"), ".lfsconfig": lfsConfig(server.url), "a.txt": "two\n" });
    await assert.rejects(pushBranch(open, repo), (error: Error) => {
      assert.ok(error instanceof LfsConfigChangedError);
      assert.ok(error.message.startsWith("Nothing was pushed: this task changes .lfsconfig"), error.message);
      assert.ok(error.message.includes(open.path) && error.message.includes(`git lfs push origin ${open.branch}, then git push -u origin ${open.branch}`), error.message);
      return true;
    });
    assert.deepEqual(server.asked(), []);
    assert.ok(!arrived(origin, "two\n") && !pushed(origin, open.branch));

    // La personne fait ce que dit la phrase : cette adresse est bien celle que Git LFS suit.
    await person(open.path, "lfs", "push", "origin", open.branch);
    assert.ok(server.asked().includes("upload"));
    await quietly(open.path, "push", "--quiet", "-u", "origin", open.branch);

    // Elle remet un autre fichier depuis TaskForce : la même phrase, et le dossier rouvert reste, pour pousser de là.
    await removeWorktree(repo, open);
    const order: RunnerCommand = {
      commandId: 1, runId: 7, kind: "REVERT_FILE", path: "a.txt", branch: open.branch, base: open.baseSha, worktreeRun: 7,
      repoFullName: "acme/website", rules: { ...RULES, digest: bundleDigest(RULES) },
    };
    const result = await executeRevert({ home, repos: {}, autoClone: false, keepWorktree: false }, order, {
      repoFor: async () => repo, visibilityOf: async () => "private", addressOf: async () => origin,
    });
    assert.equal(result.ok, false);
    assert.match(result.message, /^Nothing was pushed: this task changes \.lfsconfig/);
    assert.equal(await person(open.path, "log", "-1", "--format=%s"), "Put a.txt back as it was before the mission");

    // `.lfsconfig` n'était pas là au départ : le remettre comme avant le retire, et la suite part à l'origine.
    await revertFile(open.path, open.baseSha, ".lfsconfig");
    writeFileSync(join(open.path, "a.bin"), "three\n");
    await finalizeCommits(open, claim);
    await pushBranch(open, repo);
    assert.deepEqual(server.asked(), []);
    assert.ok(arrived(origin, "three\n"));
    assert.equal(await person(origin, "rev-parse", open.branch), await person(open.path, "rev-parse", "HEAD"));
  }));

  it("un `.lfsconfig` de la mission, où que Git LFS le lise : rien ne part", () => scene(() => ({}), async (here) => {
    const open = await mission(here, lfsFile("two\n"));
    const start = await person(open.path, "rev-parse", "HEAD");
    const config = lfsConfig(here.server.url);
    const ways: Record<string, () => Promise<void>> = {
      "hors du commit, par `.gitignore`": async () => {
        writeFileSync(join(open.path, ".gitignore"), ".lfsconfig\n");
        writeFileSync(join(open.path, ".lfsconfig"), config);
        await finalizeCommits(open, claim);
      },
      "dans l'index, plus dans le dossier": async () => {
        writeFileSync(join(open.path, ".lfsconfig"), config);
        await quietly(open.path, "add", ".lfsconfig");
        rmSync(join(open.path, ".lfsconfig"));
      },
      "dans le commit seulement": async () => {
        writeFileSync(join(open.path, ".lfsconfig"), config);
        await finalizeCommits(open, claim);
        await quietly(open.path, "rm", "--quiet", ".lfsconfig");
      },
      ...(ANY_CASE ? { "écrit `.LFSCONFIG`": async () => writeFileSync(join(open.path, ".LFSCONFIG"), config) } : {}),
    };
    for (const [label, write] of Object.entries(ways)) {
      await write();
      await assert.rejects(pushBranch(open, here.repo), LfsConfigChangedError, label);
      await quietly(open.path, "reset", "--quiet", "--hard", start);
      await quietly(open.path, "clean", "-fdxq");
    }
    assert.deepEqual(here.server.asked(), []);
    assert.ok(!pushed(here.origin, open.branch));
  }));

  it("la branche rouverte : ses fichiers LFS sont là ; avec un autre `.lfsconfig`, des pointeurs, sans rien demander", () => scene(() => lfsFile("one\n"), async (here) => {
    const { repo, home, server } = here;
    const open = await mission(here, { "a.bin": "two\n" });
    await removeWorktree(repo, open);
    const same = await reopenWorktree(repo, claim.runId, open.branch, open.baseSha, home);
    assert.equal(readFileSync(join(same.path, "a.bin"), "utf8"), "two\n");

    writeFileSync(join(same.path, ANY_CASE ? ".LFSCONFIG" : ".lfsconfig"), lfsConfig(server.url));
    await finalizeCommits(same, claim);
    await person(same.path, "lfs", "push", "origin", open.branch);
    await removeWorktree(repo, same);
    // Les fichiers ne sont plus sur ce poste : Git LFS irait les chercher.
    rmSync(join(repo.path, ".git", "lfs", "objects"), { recursive: true, force: true });
    server.asked();
    const other = await reopenWorktree(repo, claim.runId, open.branch, open.baseSha, home);
    assert.match(readFileSync(join(other.path, "a.bin"), "utf8"), POINTER);
    assert.ok((await revertFile(other.path, open.baseSha, "a.bin")).commit);
    assert.equal(await person(other.path, "show", "HEAD:a.bin"), await person(other.path, "show", `${open.baseSha}:a.bin`));
    assert.deepEqual(server.asked(), []);

    // Témoin : rouverte par la personne, la même branche demande son fichier à cette adresse.
    await quietly(repo.path, "worktree", "add", "--detach", join(here.root, "another"), `${open.branch}~1`);
    assert.ok(server.asked().includes("download"));
  }));
});

describe("sans Git LFS, rien ne change", () => {
  it("un dépôt sans fichier LFS : au push, une lecture des réglages (`lfs.storage`) ; à la réouverture, rien de plus", () => scene(() => ({}), async (here) => {
    const open = await mission(here, { "a.txt": "two\n" });
    assert.deepEqual((await gitCommands(here, () => pushBranch(open, here.repo))).map(nameOf), ["config", "push"]);
    await removeWorktree(here.repo, open);
    // `ls-tree` dit si la branche existe encore, et porte un `.lfsconfig`.
    const names = (await gitCommands(here, () => reopenWorktree(here.repo, claim.runId, open.branch, open.baseSha, here.home))).map(nameOf);
    assert.deepEqual(names, ["worktree", "fetch", "ls-tree", "worktree"]);
  }));

  it("Git LFS désinstallé depuis : la branche part comme avant", () => scene(() => ({}), async (here) => {
    const open = await mission(here, { "a.txt": "two\n" });
    mkdirSync(join(here.repo.path, ".git", "lfs"));
    await withoutGitLfs(here.root, () => pushBranch(open, here.repo));
    assert.ok(pushed(here.origin, open.branch));
  }));
});
