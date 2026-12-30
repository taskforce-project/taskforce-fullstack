#!/usr/bin/env node
/**
 * Un faux GitHub CLI pour les essais d'une mission qui pousse : aucun réseau, rien n'est créé sur GitHub. Il connaît un seul
 * dépôt, `acme/web`, privé, servi par le dépôt nu de l'essai. Son premier argument est le fichier de l'essai (`case.json` :
 * le dépôt nu, le faux `ssh`, l'état des pull requests) ; les suivants, ceux que le runner donne à `gh`.
 * - `repo clone` clone le dépôt nu, puis donne à `origin` l'adresse de GitHub, que le faux `ssh` sert ;
 * - `pr create` rend une adresse et garde la branche ; `pr view` rend la tête de cette branche dans le dépôt nu.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const { origin, ssh, state } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const REPO = "acme/web";
const a = process.argv.slice(3);
const opt = (name) => {
  const i = a.indexOf(name);
  return i >= 0 ? a[i + 1] : undefined;
};
const prs = existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : {};
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

if (a[0] === "--version") console.log("gh version 2.80.0 (test stand-in)");
else if (a[0] === "auth" && a[1] === "token") console.log("test-signed-in-without-a-token");
else if (a[0] === "repo" && a[1] === "clone" && a[2] === REPO && a[3]) {
  git("clone", "-q", origin, a[3]);
  git("-C", a[3], "remote", "set-url", "origin", `git@github.com:${REPO}.git`);
  git("-C", a[3], "config", "core.sshCommand", ssh);
  git("-C", a[3], "config", "ssh.variant", "ssh");
  git("-C", a[3], "config", "user.name", "Ada Example");
  git("-C", a[3], "config", "user.email", "ada@example.test");
} else if (a[0] === "repo" && a[1] === "view" && a[2] === REPO) console.log("PRIVATE");
else if (a[0] === "pr" && a[1] === "create" && opt("--repo") === REPO) {
  const url = `https://github.com/${REPO}/pull/${Object.keys(prs).length + 1}`;
  prs[url] = { head: opt("--head"), base: opt("--base") };
  writeFileSync(state, JSON.stringify(prs));
  console.log(url);
} else if (a[0] === "pr" && a[1] === "view" && prs[a[2]] && a.includes("headRefOid")) {
  console.log(git("--git-dir", origin, "rev-parse", `refs/heads/${prs[a[2]].head}`));
} else {
  process.stderr.write(`fake gh: not available (${a.slice(0, 3).join(" ")})\n`);
  process.exit(1);
}
