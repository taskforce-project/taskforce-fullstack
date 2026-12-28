#!/usr/bin/env node
// Bump la version PRODUIT unique de TaskForce, dans frontend/product-version.json (lu par next.config,
// puis par l'app, et par release.yml pour le tag taskforce-v<version>). Le site ne la montre plus : son
// pied de page dit la version de l'app desktop qu'on telecharge (landing-page/src/lib/release.ts).
//
// Usage :
//   node scripts/bump-product-version.mjs <major|minor|patch>   (bump relatif depuis la valeur courante)
//   node scripts/bump-product-version.mjs set <x.y.z>           (fixe une version exacte)
//
// Au release, la version PRODUIT monte du **plus fort bump parmi les services touches** (major > minor
// > patch), calcule depuis les labels de la PR. C'est desormais **automatique** : le workflow
// `.github/workflows/sync-product-version.yml` calcule la cible et appelle ce script en mode `set` sur
// la branche de la PR vers main (jamais de regression). La CI `release.yml` tague ensuite taskforce-v<version>.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const arg = (process.argv[2] || "").toLowerCase();
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FRONT_JSON = join(root, "frontend", "product-version.json");

const json = JSON.parse(readFileSync(FRONT_JSON, "utf8"));
const m = String(json.version).match(/^(\d+)\.(\d+)\.(\d+)$/);
if (!m) {
  console.error(`Version invalide dans ${FRONT_JSON} : ${json.version}`);
  process.exit(1);
}

let next;
if (arg === "set") {
  next = process.argv[3] || "";
  if (!/^\d+\.\d+\.\d+$/.test(next)) {
    console.error("Usage: node scripts/bump-product-version.mjs set <x.y.z>");
    process.exit(1);
  }
} else if (["major", "minor", "patch"].includes(arg)) {
  let [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (arg === "major") { major += 1; minor = 0; patch = 0; }
  else if (arg === "minor") { minor += 1; patch = 0; }
  else { patch += 1; }
  next = `${major}.${minor}.${patch}`;
} else {
  console.error("Usage: node scripts/bump-product-version.mjs <major|minor|patch> | set <x.y.z>");
  process.exit(1);
}

writeFileSync(FRONT_JSON, JSON.stringify({ version: next }, null, 2) + "\n");

console.log(`Version produit : ${json.version} -> ${next} (${arg})`);
