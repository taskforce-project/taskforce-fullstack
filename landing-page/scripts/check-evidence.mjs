// Refuse un dossier de preuve que le site montrerait avec un chemin personnel, une adresse e-mail ou un jeton. Une
// preuve signée ne se nettoie pas après coup (effacer un nom casserait son sceau) : elle doit naître propre, et ce
// contrôle, lancé par la CI du site, dit laquelle ne l'est pas. Seules les adresses des domaines réservés aux exemples
// (example.com, .test, .invalid...) passent : elles ne sont à personne.
//
//   node scripts/check-evidence.mjs [fichier ou dossier...]   (par défaut : src/lib/evidence)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const RESERVED = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/i;
// Tout ce qui a la forme d'une adresse se refuse, quoi qu'il suive son domaine, une adresse IP comprise. Seul passe un paquet
// et sa version (`demo@0.1.0`, la ligne de npm dans la sortie des tests) : une version semver entière, trois nombres et une
// étiquette au plus.
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const PERSONAL_PATH = [
  /[A-Za-z]:[\\/]+Users[\\/]+[^\\/"\s]+/g, // C:\Users\nom
  /(?<![\w.~-])\/Users\/+[^/"\s]+/g, // /Users/nom (macOS), pas src/Users/
  /(?<![\w.~-])\/home\/+[^/"\s]+/g, // /home/nom, pas app/home/
  /(?<![\w.~-])\/root\//g,
];
const TOKEN = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g, // Anthropic, OpenAI
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, // JWT
  /\b[Bb]earer\s+[A-Za-z0-9._~+/=-]{20,}/g,
];

/** Ce qu'un texte porte de personnel : une ligne par trouvaille, sans la valeur entière. */
export function findings(text) {
  const found = [];
  for (const [, domain] of text.matchAll(EMAIL)) {
    if (!RESERVED.test(domain) && !VERSION.test(domain)) found.push(`an email address at ${domain}`);
  }
  for (const re of PERSONAL_PATH) for (const [hit] of text.matchAll(re)) found.push(`a personal path (${hit.slice(0, 12)}...)`);
  for (const re of TOKEN) for (const [hit] of text.matchAll(re)) found.push(`a token (${hit.slice(0, 6)}...)`);
  return found;
}

function dossiers(path) {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path)
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(path, name));
}

function main() {
  const paths = process.argv.slice(2);
  const files = (paths.length > 0 ? paths : ["src/lib/evidence"]).flatMap(dossiers);
  let bad = 0;
  for (const file of files) {
    const found = findings(readFileSync(file, "utf8"));
    for (const what of new Set(found)) console.error(`${relative(process.cwd(), file)}: ${what}`);
    if (found.length > 0) bad += 1;
  }
  if (bad > 0) {
    console.error(`${bad} evidence file(s) carry something personal: record the mission again with neutral names.`);
    process.exit(1);
  }
  console.log(`${files.length} evidence file(s) carry no personal path, address or token`);
}

// Lancé, il contrôle ; importé (par son essai), il ne fait rien.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
