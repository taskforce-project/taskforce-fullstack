import { chainOf, NOT_EVIDENCE, readDossier, type Line, type SealState } from "./dossier.js";

/**
 * Vérifie un dossier de preuve exporté (`taskforce-evidence/1` ou `/2`, contracts/evidence) sans TaskForce : chaque empreinte
 * est recalculée et la racine doit être celle du dernier événement ; puis l'en-tête, les textes, le paquet de règles et
 * chaque décision rejugée, les trous, le sceau et le témoin ({@link readDossier}). Un verdict, jamais d'exception : la
 * première ligne dit si la chaîne tient et ce que vaut le sceau, les suivantes ce que le reste prouve ou ne prouve pas.
 */
export interface Verdict {
  /** Tout ce que le vérificateur lit tient. Faux aussi quand il ne peut pas conclure : {@link Verdict.state} dit lequel. */
  ok: boolean;
  /**
   * `holds`, `fails`, ou `cannot` : le dossier vient d'un TaskForce plus récent que ce vérificateur (son format, ou le socle
   * de ses règles). Rien ne dit qu'il est faux, rien ne dit qu'il tient : il faut un vérificateur plus récent.
   */
  state: "holds" | "fails" | "cannot";
  message: string;
  lines: Line[];
  /** Ce que vaut le sceau ; `none` aussi quand la chaîne ne tient pas. */
  seal: SealState;
}

export interface VerifyOptions {
  /** La clé que l'on croit : son identifiant `sha256:...`, ou sa clé publique. */
  key?: string;
  /** Quand la vérification se fait : maintenant, sauf dans les essais. */
  now?: () => Date;
}

const MARK: Record<Line["level"], string> = { ok: "[ok]", info: "[--]", warn: "[!!]", fail: "[KO]" };

/**
 * La clé à passer à --key, comme la ligne 3 de la consigne de la page la nomme (R159 de #552, sixième tour) : celle que
 * montre le commentaire de TaskForce dans la pull request de la mission, daté par GitHub, quand le dossier en nomme un ;
 * sinon, celle que l'exploitant publie.
 */
const keyToPass = (inComment: boolean): string => (inComment
  ? "the key that TaskForce's comment in its pull request shows" : "the key the operator publishes");

/** Ce que la première ligne dit du sceau. */
const sealWords = (seal: SealState, inComment: boolean): string => ({
  trusted: "Sealed by the key you trust.",
  self: `Signed by a key the file carries itself: anyone can make this seal. Check it with --key and ${keyToPass(inComment)}.`,
  none: "Not sealed.",
  broken: "The seal does not hold.",
  unchecked: "The seal was not checked: this platform has no Ed25519.",
})[seal];

/**
 * Ce qu'elle en dit quand il a été posé tard (R159, second tour, N5) : sur un dossier fini avant que TaskForce ne scelle,
 * il ne prouve que la chaîne telle qu'elle était ce jour-là.
 */
const lateWords = (seal: SealState, on: string, inComment: boolean): string => seal === "trusted"
  ? `Sealed late, on ${on}, by the key you trust: it proves the chain as it was on that date, not what happened before.`
  : `Sealed late, on ${on}, by a key the file carries itself: anyone can make this seal. Check it with --key and ${keyToPass(inComment)}.`;

/**
 * Ce que la première ligne dit des décisions qu'elle n'a pas pu rejuger (R159, troisième tour, c-b) : prises sur un fait
 * coupé pour tenir au dossier, ou sans leurs faits ; celles que le runner prend lui-même, qu'aucune règle du paquet ne
 * juge (quatrième tour, d-f) ; et les accords pour la mission, que le runner écrit sans faits (R159 de #555, e-c). Rien
 * quand il n'y en a pas.
 */
function notJudgedWords({ cut, noFacts, runner, allowedForMission }: { cut: number; noFacts: number; runner: number; allowedForMission: number }): string {
  const total = cut + noFacts + runner + allowedForMission;
  if (total === 0) return "";
  const parts = [
    cut > 0 ? `${cut} on ${cut === 1 ? "a fact" : "facts"} cut to fit the record` : null,
    noFacts > 0 ? `${noFacts} without ${noFacts === 1 ? "its facts" : "their facts"}` : null,
    runner > 0 ? `${runner} made by the runner itself, which no rule judges` : null,
    allowedForMission > 0 ? `${allowedForMission} allowed by a person for this mission` : null,
  ].filter((part): part is string => part !== null);
  return ` ${total === 1 ? "1 recorded decision was" : `${total} recorded decisions were`} not judged again: ${parts.join(", ")}.`;
}

export async function verifyEvidence(text: string, options: VerifyOptions = {}): Promise<Verdict> {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return { ok: false, state: "fails", message: "Not a JSON file.", lines: [], seal: "none" };
  }
  if (!file || typeof file !== "object" || Array.isArray(file)) {
    return { ok: false, state: "fails", message: NOT_EVIDENCE, lines: [], seal: "none" };
  }
  const record = file as Record<string, unknown>;
  const chain = chainOf(record);
  if (!chain.ok) return { ok: false, state: chain.reason === "newer" ? "cannot" : "fails", message: chain.message, lines: [], seal: "none" };
  const { lines, seal, lateOn, notJudged, newerFloor, keyInComment } = await readDossier(record, options);
  // Une faute trouvée reste une faute, même là où les décisions ne se rejugent pas.
  const state = lines.some((line) => line.level === "fail") ? "fails" : newerFloor ? "cannot" : "holds";
  const head = `Every hash holds: ${chain.events.length} events, root ${String(record.root)}. `
    + `${lateOn ? lateWords(seal, lateOn, keyInComment) : sealWords(seal, keyInComment)}${notJudgedWords(notJudged)}`
    + (state === "cannot" ? " This check cannot conclude: it takes a newer verifier." : "");
  return {
    ok: state === "holds",
    state,
    message: [head, ...lines.map((line) => `${MARK[line.level]} ${line.text}`)].join("\n"),
    lines,
    seal,
  };
}
