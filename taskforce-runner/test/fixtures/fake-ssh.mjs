#!/usr/bin/env node
/**
 * Un faux `ssh` pour les essais d'une mission qui pousse : git le lance pour `git@github.com:acme/web.git`
 * (`core.sshCommand`), et il ne se connecte à rien. Il sert le dépôt nu de l'essai, son premier argument, par
 * `git upload-pack` ou `git receive-pack`, et refuse tout autre dépôt ou toute autre commande.
 */
import { spawnSync } from "node:child_process";

const bare = process.argv[2];
const command = process.argv.at(-1) ?? "";
const served = /^git-(upload-pack|receive-pack) '\/?acme\/web\.git'$/.exec(command);
if (!bare || !served) {
  process.stderr.write("fake ssh: refused\n");
  process.exit(128);
}
const done = spawnSync("git", [served[1], bare], { stdio: "inherit" });
process.exit(done.status ?? 1);
