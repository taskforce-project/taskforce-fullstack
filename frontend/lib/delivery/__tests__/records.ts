import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { readFileSync } from "node:fs"
import path from "node:path"

import type { MissionEvidence, MissionEvidenceEvent } from "@/lib/api/delivery-service"
import { canonicalJson, chain, type ChainedEvent, type EventInput, type Json } from "@/lib/evidence/engine/rules-engine"
import { headerOf, pae, PAYLOAD_TYPE, PREDICATE_TYPE, STATEMENT_TYPE } from "@/lib/evidence/verifier/dossier"

/**
 * Les dossiers d'état de la revue des écrans de #552 (R161), gardés comme essais de la page : l'exemple d'une mission
 * entière (contracts/evidence, écrit et scellé par le serveur), puis, tirés de lui ou écrits avec le moteur du runner, une
 * chaîne cassée, un texte changé, une mission en cours, une mission d'avant la 1.18 finie en échec, des coches héritées.
 */
export const EXAMPLE_PATH = path.resolve(__dirname, "../../../../contracts/evidence/example-mission.json")
export const example = (): MissionEvidence => JSON.parse(readFileSync(EXAMPLE_PATH, "utf8")) as MissionEvidence

/** La clé qui a scellé l'exemple : celle que l'instance dirait sienne. */
export function exampleKey(): string {
  const seal = example().seal as { payload: string }
  const statement = JSON.parse(Buffer.from(seal.payload, "base64").toString("utf8")) as { predicate: { key: { id: string } } }
  return statement.predicate.key.id
}

/** Une décision de l'exemple changée sans refaire la chaîne : elle casse à cet événement (le cas du runner). */
export function brokenChain(): { file: MissionEvidence; at: number } {
  const file = example()
  const decided = file.events.find((e) => e.type === "action.decided") as MissionEvidenceEvent
  decided.data = { ...(decided.data ?? {}), effect: "deny" }
  return { file, at: decided.seq }
}

/** Le titre de la demande changé à côté de la chaîne : son empreinte ne tient plus. */
export function tamperedTitle(): { file: MissionEvidence; hash: string } {
  const file = example()
  const started = file.events[0]?.data as { request: { title: { sha256: string } } }
  const hash = started.request.title.sha256
  const texts = file.texts as Record<string, { salt: string; text: string }>
  texts[hash] = { ...(texts[hash] as { salt: string; text: string }), text: "Fix the header links" }
  return { file, hash }
}

/**
 * La sonde x-a de la relecture du troisième tour de #552 (T21, T21b) : le nom d'Ada, ou son nom et son courriel, changés à
 * côté de la chaîne. La chaîne et le sceau tiennent ; leurs empreintes ne tiennent plus.
 */
export function personChanged(fields: ReadonlyArray<"name" | "email">): MissionEvidence {
  const file = example()
  const note = file.events.find((e) => e.type === "note" && (e.data as { kind?: unknown } | null)?.kind === "person")
  const refs = (note?.data ?? {}) as Record<string, { sha256?: string } | undefined>
  const texts = file.texts as Record<string, { salt: string; text: string }>
  for (const field of fields) {
    const hash = refs[field]?.sha256
    const kept = hash ? texts[hash] : undefined
    if (hash && kept) texts[hash] = { ...kept, text: field === "name" ? "Mallory" : "mallory@example.com" }
  }
  return file
}

/** Une mission en cours : les seize premiers événements de l'exemple, sans fin ni sceau, comme le serveur les exporte. */
export function running(): MissionEvidence {
  const file = example()
  const events = file.events.slice(0, 16)
  const named = new Set(JSON.stringify(events).match(/sha256:[0-9a-f]{64}/g) ?? [])
  const texts = Object.fromEntries(Object.entries(file.texts ?? {}).filter(([hash]) => named.has(hash)))
  return { format: file.format, mission: file.mission, events, root: events.at(-1)?.hash ?? "", rules: file.rules, texts }
}

/** Des événements chaînés par le moteur du runner, en dossier exporté. */
export function chained(events: ReadonlyArray<{ type: string; data: Record<string, unknown>; actor?: { kind: string; id: string }; at?: string }>,
                        extra: Partial<MissionEvidence> = {}): MissionEvidence {
  const inputs: EventInput[] = events.map((e, i) => ({ seq: i + 1, at: e.at ?? "2026-11-22T08:00:00.000Z",
    type: e.type, actor: e.actor ?? { kind: "server", id: "taskforce" }, data: e.data as { [key: string]: Json } }))
  const list = chain(inputs) as unknown as MissionEvidenceEvent[]
  return { format: "taskforce-evidence/1", events: list, root: list.at(-1)?.hash ?? "", ...extra }
}

/** Un texte gardé à côté de la chaîne, salé comme le serveur le garde : sa référence dans la chaîne, et son entrée. */
export function salted(text: string, salt = "0".repeat(32)): { ref: { sha256: string; chars: number }; entry: [string, { salt: string; text: string }] } {
  const sha256 = `sha256:${createHash("sha256").update(salt + text).digest("hex")}`
  return { ref: { sha256, chars: text.length }, entry: [sha256, { salt, text }] }
}

/** Une grosse mission : douze fichiers changés et un long résumé, pour les replis de la page (R161 M1 et M2). */
export function large(): MissionEvidence {
  const summary = salted(["## What I did", ...Array.from({ length: 8 }, (_, i) => `- Step ${i + 1}`)].join("\n"))
  const files = Array.from({ length: 12 }, (_, i) => ({ path: `src/file-${i}.ts`, status: "modified", added: 1, removed: 0 }))
  return chained([
    { type: "mission.started", data: { mission: 9, workspace: "acme", issue: "WEB-60", runnerFacts: "agent-machine" } },
    { type: "note", actor: { kind: "runner", id: "r" }, data: { kind: "changes", files, added: 12, removed: 0, more: 0, mode: "repo" } },
    { type: "mission.ended", data: { status: "DONE", commits: 1, summary: summary.ref } },
  ], { texts: Object.fromEntries([summary.entry]) })
}

/**
 * Une mission qui change plus de fichiers que son dossier n'en nomme : `listed` fichiers nommés, `more` comptés dans les
 * totaux sans leur nom (R161 N7 du second tour de #552).
 */
export function manyFiles(listed: number, more: number): MissionEvidence {
  const files = Array.from({ length: listed }, (_, i) => ({ path: `src/file-${i}.ts`, status: "modified", added: 1, removed: 0 }))
  return chained([
    { type: "mission.started", data: { mission: 9, workspace: "acme", issue: "WEB-61", runnerFacts: "agent-machine" } },
    { type: "note", actor: { kind: "runner", id: "r" }, data: { kind: "changes", files, added: listed + more, removed: 0, more, mode: "repo" } },
    { type: "mission.ended", data: { status: "DONE", commits: 1 } },
  ])
}

/** Une mission d'avant la 1.18, finie en échec : ni la demande, ni le modèle, ni le sceau ne sont dans son dossier. */
export function olderFailed(): MissionEvidence {
  return chained([
    { type: "mission.started", data: { issue: "WEB-12", requestedBy: "ada@example.com", agent: { kind: "claude-code", model: null },
      rules: { version: 1, digest: `sha256:${"a".repeat(64)}` } } },
    { type: "mission.ended", data: { status: "FAILED", error: "Runner lost" } },
  ], { mission: { id: 3, workspace: "acme", issue: "WEB-12", requestedBy: "ada@example.com" } })
}

/**
 * Un dossier fini avant que TaskForce ne scelle, scellé tard par le passage au démarrage (R159, second tour de #551, N5) :
 * l'exemple jusqu'à sa fin, sans témoin, la chaîne refaite, puis un sceau `late: true` d'une clé tirée ici.
 */
export function lateSealed(): { file: MissionEvidence; key: string } {
  const file = example()
  const kept = file.events.filter((e) => e.seq <= 23 && !(e.type === "note" && (e.data as { kind?: unknown } | null)?.kind === "witness"))
  const events = chain(kept.map((e, i) => ({ seq: i + 1, at: e.at, type: e.type, actor: e.actor, data: e.data as { [key: string]: Json } }))) as unknown as MissionEvidenceEvent[]
  const root = events.at(-1)?.hash ?? ""
  const pair = generateKeyPairSync("ed25519")
  const spki = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" }))
  const key = `sha256:${createHash("sha256").update(spki).digest("hex")}`
  const predicate = { format: "taskforce-evidence/1", mission: file.mission, root, seq: events.length, sealedAt: "2026-11-25T08:00:00.000Z",
    key: { id: key, algorithm: "ed25519", publicKey: spki.toString("base64"), custody: "same-machine", kept: true }, late: true }
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: `taskforce-mission-${String(file.mission?.id)}`, digest: { sha256: root.slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate }
  const payload = Buffer.from(canonicalJson(statement as unknown as Json), "utf8")
  const sig = sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), pair.privateKey).toString("base64")
  const named = new Set(JSON.stringify(events).match(/sha256:[0-9a-f]{64}/g) ?? [])
  const texts = Object.fromEntries(Object.entries(file.texts ?? {}).filter(([hash]) => named.has(hash)))
  return {
    key,
    file: { format: file.format, mission: file.mission, events, root, rules: file.rules, texts,
      seal: { payload: payload.toString("base64"), payloadType: PAYLOAD_TYPE, signatures: [{ keyid: key, sig }] } },
  }
}

/** Un dossier exporté, ses événements refaits par le moteur du runner, avec seulement les textes qu'ils nomment. */
export function rechained(file: MissionEvidence, events: readonly MissionEvidenceEvent[]): MissionEvidence {
  const list = chain(events.map((e, i) => ({ seq: i + 1, at: e.at, type: e.type, actor: e.actor, data: e.data as { [key: string]: Json } }))) as unknown as MissionEvidenceEvent[]
  const named = new Set(JSON.stringify(list).match(/sha256:[0-9a-f]{64}/g) ?? [])
  const texts = Object.fromEntries(Object.entries(file.texts ?? {}).filter(([hash]) => named.has(hash)))
  return { format: file.format, mission: file.mission, events: list, root: list.at(-1)?.hash ?? "", rules: file.rules, texts }
}

/**
 * Le dossier signé de nouveau, à sa tête, par une clé tirée ici, avec cette garde : la clé qu'une instance listerait, si
 * qui tient sa base y avait écrit un sceau (R159 de #552, second tour, V1 et v-c).
 */
export function resealed(file: MissionEvidence, custody: "same-machine" | "separate-machine",
                         options: { readonly kept?: boolean; readonly drawn?: DrawnKey; readonly late?: boolean } = {}): { file: MissionEvidence; key: string } {
  const { pair, id: key } = options.drawn ?? drawKey()
  const spki = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" }))
  // `late` : un sceau tardif, comme le serveur en pose sur un dossier fini avant qu'il ne scelle, ou ouvert à la décision.
  const predicate = { format: "taskforce-evidence/1", mission: file.mission, root: file.root, seq: file.events.length,
    sealedAt: "2026-11-25T08:00:00.000Z",
    key: { id: key, algorithm: "ed25519", publicKey: spki.toString("base64"), custody, kept: options.kept ?? true },
    ...(options.late ? { late: true } : {}) }
  const statement = { _type: STATEMENT_TYPE, subject: [{ name: `taskforce-mission-${String(file.mission?.id)}`, digest: { sha256: file.root.slice(7) } }],
    predicateType: PREDICATE_TYPE, predicate }
  const payload = Buffer.from(canonicalJson(statement as unknown as Json), "utf8")
  const sig = sign(null, pae(PAYLOAD_TYPE, new Uint8Array(payload)), pair.privateKey).toString("base64")
  return { key, file: { ...file, seal: { payload: payload.toString("base64"), payloadType: PAYLOAD_TYPE, signatures: [{ keyid: key, sig }] } } }
}

/** Une clé Ed25519 tirée ici, et son identifiant : à nommer dans une note de témoin avant de sceller avec elle. */
export interface DrawnKey {
  readonly pair: ReturnType<typeof generateKeyPairSync>
  readonly id: string
}

export function drawKey(): DrawnKey {
  const pair = generateKeyPairSync("ed25519")
  const spki = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" }))
  return { pair, id: `sha256:${createHash("sha256").update(spki).digest("hex")}` }
}

/** La note du témoin d'un dossier, s'il en a une. */
const isWitnessNote = (e: MissionEvidenceEvent) => e.type === "note" && (e.data as { kind?: unknown } | null)?.kind === "witness"

/**
 * La sonde X1 de la relecture du troisième tour de #552 (T20a, T24b) : la décision finale de l'exemple (événement 25, après
 * la tête du témoin à 23) réécrite, la chaîne refaite, puis re-signée par une clé que l'instance liste. Le témoin tient
 * encore, et nomme la clé de l'exemple.
 */
export function finalRewritten(options: { readonly kept?: boolean } = {}): { file: MissionEvidence; key: string } {
  const file = example()
  const events = file.events.map((e) => (e.type === "human.decision" && (e.data as { decision?: unknown } | null)?.decision === "APPLY"
    ? { ...e, data: { ...(e.data ?? {}), reason: "Approved by the security team." } } : e))
  return resealed(rechained(file, events), "separate-machine", options)
}

/**
 * La sonde Y1 de la relecture du quatrième tour de #552 (T27) : la raison de la décision finale (événement 25) et la clé
 * que nomme la note du témoin (événement 24) réécrites, la chaîne refaite à partir de là, puis re-signée par cette clé,
 * que l'instance liste. La tête 23 ne change pas : le témoin tient encore, et le vrai commentaire nomme la clé de l'exemple.
 */
export function forgedWitnessKey(options: { readonly kept?: boolean } = {}): { file: MissionEvidence; key: string } {
  const drawn = drawKey()
  const file = example()
  const events = file.events.map((e) => {
    if (isWitnessNote(e)) return { ...e, data: { ...(e.data ?? {}), key: drawn.id } }
    if (e.type === "human.decision" && (e.data as { decision?: unknown } | null)?.decision === "APPLY") {
      return { ...e, data: { ...(e.data ?? {}), reason: "Approved by the security team." } }
    }
    return e
  })
  return resealed(rechained(file, events), "separate-machine", { kept: options.kept, drawn })
}

/**
 * La sonde Z1 de la relecture du cinquième tour de #552 (T28) : comme T27, et le lien du commentaire dans la note du témoin
 * réécrit vers un dépôt que tient le faussaire. La pull request de la mission, que nomme `mission.ended` sous la tête du
 * témoin, ne change pas.
 */
export function witnessElsewhere(): { file: MissionEvidence; key: string } {
  const drawn = drawKey()
  const file = example()
  const events = file.events.map((e) => {
    if (isWitnessNote(e)) {
      return { ...e, data: { ...(e.data ?? {}), key: drawn.id, comment: "https://github.com/attacker/mirror/pull/1#issuecomment-99" } }
    }
    if (e.type === "human.decision" && (e.data as { decision?: unknown } | null)?.decision === "APPLY") {
      return { ...e, data: { ...(e.data ?? {}), reason: "Approved by the security team." } }
    }
    return e
  })
  return resealed(rechained(file, events), "separate-machine", { kept: true, drawn })
}

/**
 * Les sondes Z2 et z-a du cinquième tour (T29b à T29d) : la note écrite du témoin remplacée par celle-ci, la chaîne refaite
 * après la tête du témoin, que rien ne change, puis re-signée par une clé que l'instance liste.
 */
export function witnessNoteReplaced(note: Record<string, unknown>): { file: MissionEvidence; key: string } {
  const file = example()
  const events = file.events.map((e) => (isWitnessNote(e) ? { ...e, data: { kind: "witness", where: "github-pull-request",
    pullRequest: "https://github.com/acme/website/pull/212", root: file.events[22]?.hash, seq: 23, ...note } } : e))
  return resealed(rechained(file, events), "separate-machine")
}

/** La pull request de l'exemple, et un sosie que n'importe quel compte peut y poster sur un dépôt public (A1). */
export const EXAMPLE_PR = "https://github.com/acme/website/pull/212"
export const SOSIE = `${EXAMPLE_PR}#issuecomment-987654321`

/**
 * Les sondes A1 de la relecture du sixième tour de #552 (L20) : la note du témoin réécrite, sa clé celle du faussaire et son
 * lien vers ce commentaire de la vraie pull request, la décision finale réécrite, re-signé par la clé du faussaire, listée.
 */
export function witnessLinkedTo(comment: string): { file: MissionEvidence; key: string } {
  const drawn = drawKey()
  const file = example()
  const events = file.events.map((e) => {
    if (isWitnessNote(e)) return { ...e, data: { ...(e.data ?? {}), key: drawn.id, comment } }
    if (e.type === "human.decision" && (e.data as { decision?: unknown } | null)?.decision === "APPLY") {
      return { ...e, data: { ...(e.data ?? {}), reason: "Approved by the security team." } }
    }
    return e
  })
  return resealed(rechained(file, events), "separate-machine", { kept: true, drawn })
}

/**
 * Une note de témoin ajoutée après la décision finale, la vraie note gardée (W2a, W2b de la relecture du sixième tour) : ses
 * champs par défaut ceux de la note de l'exemple, sur la tête 23. Re-signé par la clé que nomme la note, ou une clé tirée ici.
 */
export function witnessAdded(note: Record<string, unknown>, options: { readonly forgerKey?: boolean } = {}): { file: MissionEvidence; key: string } {
  const drawn = drawKey()
  const file = example()
  const last = file.events.at(-1)
  const added = { seq: file.events.length + 1, at: "2026-11-26T09:00:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
    data: { kind: "witness", where: "github-pull-request", pullRequest: EXAMPLE_PR, root: file.events[22]?.hash, seq: 23,
      ...(options.forgerKey ? { key: drawn.id } : {}), ...note },
    prev: last?.hash ?? "", hash: "" }
  return resealed(rechained(file, [...file.events, added]), "separate-machine", { kept: true, drawn })
}

/**
 * La tête elle-même réécrite sous la même pull request (L20b) : le texte du trou (événement 15) changé, la chaîne refaite,
 * la note du témoin qui suit la tête neuve avec la clé du faussaire et ceci, re-signé par cette clé.
 */
export function headRewritten(note: Record<string, unknown>): { file: MissionEvidence; key: string } {
  const drawn = drawKey()
  const file = example()
  const once = rechained(file, file.events.map((e) => (e.seq === 15 ? { ...e, data: { ...(e.data ?? {}), text: "Event 9 from the runner arrived late." } } : e)))
  const head = once.events[22]?.hash
  const events = once.events.map((e) => (isWitnessNote(e) ? { ...e, data: { ...(e.data ?? {}), root: head, key: drawn.id, ...note } } : e))
  return resealed(rechained(file, events), "separate-machine", { kept: true, drawn })
}

/**
 * Les sondes F1 à F3 de la relecture du sixième tour de #552 (c-b), des dossiers que le serveur peut écrire : l'adresse de
 * la fin (la tête, événement 23) telle que `gh` l'aurait rendue, la note du témoin qui suit la tête neuve et nomme la clé
 * qui scelle, avec ceci ; re-signé par cette clé, que l'instance liste.
 */
export function endUrlRewritten(resultUrl: string, note: Record<string, unknown> = {}): { file: MissionEvidence; key: string } {
  const drawn = drawKey()
  const file = example()
  const once = rechained(file, file.events.map((e) => (e.type === "mission.ended" ? { ...e, data: { ...(e.data ?? {}), resultUrl } } : e)))
  const head = once.events[22]?.hash
  const events = once.events.map((e) => (isWitnessNote(e) ? { ...e, data: { ...(e.data ?? {}), root: head, key: drawn.id, ...note } } : e))
  return resealed(rechained(file, events), "separate-machine", { kept: true, drawn })
}

/**
 * La sonde H2 de la relecture du sixième tour (c-a) : une seconde fin, qui nomme la pull request du faussaire, et une note de
 * témoin écrite qui la nomme, ajoutées après la décision finale, la vraie note gardée ; re-signé par une clé listée.
 */
export function endAndWitnessAdded(): { file: MissionEvidence; key: string } {
  const file = example()
  const end = file.events.find((e) => e.type === "mission.ended")
  if (!end) throw new Error("the example has no end")
  const forged = "https://github.com/forger/website/pull/7"
  const once = rechained(file, [...file.events, { ...end, seq: file.events.length + 1, at: "2026-11-26T09:00:00.000Z",
    data: { ...(end.data ?? {}), resultUrl: forged } }])
  const head = once.events.at(-1)
  const note = { seq: once.events.length + 1, at: "2026-11-26T09:00:01.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
    data: { kind: "witness", where: "github-pull-request", pullRequest: forged, root: head?.hash, seq: head?.seq, written: true,
      comment: `${forged}#issuecomment-1` }, prev: head?.hash ?? "", hash: "" }
  return resealed(rechained(file, [...once.events, note]), "separate-machine")
}

/**
 * Les sondes U1 de la relecture du sixième tour (c-a) : une note de témoin ajoutée après le dernier sceau, sans re-sceller ;
 * tout détenteur du fichier peut le faire. `alone` : la note de l'exemple ôtée et le dossier re-signé d'abord, pour que la note
 * ajoutée soit la seule, et son seul défaut d'être hors du sceau (U1b).
 */
export function witnessAfterSeal(note: Record<string, unknown>, options: { readonly alone?: boolean } = {}): { file: MissionEvidence; key: string } {
  const source = example()
  const base = options.alone ? resealed(rechained(source, source.events.filter((e) => !isWitnessNote(e))), "separate-machine")
    : { file: source, key: exampleKey() }
  const last = base.file.events.at(-1)
  const added = { seq: base.file.events.length + 1, at: "2026-11-26T09:00:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
    data: { kind: "witness", where: "github-pull-request", pullRequest: EXAMPLE_PR, root: source.events[22]?.hash, seq: 23, ...note },
    prev: last?.hash ?? "", hash: "" }
  const unsealed = rechained(base.file, [...base.file.events, added])
  return { file: { ...unsealed, seal: base.file.seal }, key: base.key }
}

/**
 * Les sondes U2 et U2b du huitième tour de #552 : une décision ajoutée après le dernier sceau, sans re-sceller, la chaîne
 * prolongée ; tout détenteur du fichier peut le faire, sans clé. Par défaut, de la personne qui a pris la décision finale.
 */
export function decisionAfterSeal(data: Record<string, unknown>, actor?: { kind: string; id: string }): MissionEvidence {
  const source = example()
  const last = source.events.at(-1)
  const added = { seq: source.events.length + 1, at: "2026-11-26T09:00:00.000Z", type: "human.decision",
    actor: actor ?? last?.actor ?? { kind: "person", id: "unknown" }, data, prev: last?.hash ?? "", hash: "" }
  return { ...rechained(source, [...source.events, added]), seal: source.seal }
}

/**
 * Les sondes H3b et H5 de la relecture du septième tour de #552 (c-d-bis) : l'exemple sans ces événements, la chaîne refaite,
 * re-signé par une clé listée, d'un sceau qui n'est pas tardif.
 */
export function withoutEvents(drop: (e: MissionEvidenceEvent) => boolean): { file: MissionEvidence; key: string } {
  const source = example()
  return resealed(rechained(source, source.events.filter((e) => !drop(e))), "separate-machine")
}

/**
 * L'audit du neuvième tour de #552 : ce champ ôté du début ou de la fin de l'exemple, la chaîne refaite ; la note du témoin
 * suit la tête neuve (la fin, événement 23) ; re-signé par une clé listée.
 */
export function fieldRemoved(type: "mission.started" | "mission.ended", field: string): { file: MissionEvidence; key: string } {
  const source = example()
  const once = rechained(source, source.events.map((e) => (e.type === type
    ? { ...e, data: Object.fromEntries(Object.entries((e.data ?? {}) as Record<string, unknown>).filter(([k]) => k !== field)) } : e)))
  const head = once.events[22]
  const events = once.events.map((e) => (isWitnessNote(e) ? { ...e, data: { ...(e.data ?? {}), root: head?.hash } } : e))
  return resealed(rechained(source, events), "separate-machine")
}

/**
 * La sonde H2b de la relecture du septième tour (d-b) : la vraie note du témoin ôtée, puis une seconde fin, qui nomme la pull
 * request du faussaire, et une note écrite qui la nomme pour tête ; re-signé par une clé listée.
 */
export function endAndWitnessReplaced(): { file: MissionEvidence; key: string } {
  const file = example()
  const end = file.events.find((e) => e.type === "mission.ended")
  if (!end) throw new Error("the example has no end")
  const forged = "https://github.com/forger/website/pull/7"
  const once = rechained(file, [...file.events.filter((e) => !isWitnessNote(e)), { ...end, at: "2026-11-26T09:00:00.000Z",
    data: { ...(end.data ?? {}), resultUrl: forged } }])
  const head = once.events.at(-1)
  const note = { seq: once.events.length + 1, at: "2026-11-26T09:00:01.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
    data: { kind: "witness", where: "github-pull-request", pullRequest: forged, root: head?.hash, seq: head?.seq, written: true,
      comment: `${forged}#issuecomment-1` }, prev: head?.hash ?? "", hash: "" }
  return resealed(rechained(file, [...once.events, note]), "separate-machine")
}

/**
 * La sonde H4 de la relecture du septième tour : le début ôté seul, la chaîne refaite ; la note du témoin suit la tête neuve
 * (la fin, devenue l'événement 22) ; re-signé.
 */
export function startRemoved(): { file: MissionEvidence; key: string } {
  const source = example()
  const once = rechained(source, source.events.filter((e) => e.type !== "mission.started"))
  const end = once.events.find((e) => e.type === "mission.ended")
  const events = once.events.map((e) => (isWitnessNote(e) ? { ...e, data: { ...(e.data ?? {}), seq: end?.seq, root: end?.hash } } : e))
  return resealed(rechained(source, events), "separate-machine")
}

/**
 * H3d de la relecture du septième tour, la forme saine d'un dossier ouvert à la décision : une mission sans dossier (un autre
 * fournisseur) dont le premier geste sur le résultat en ouvre un, avec les notes des personnes ; puis le sceau tardif et sa
 * note, comme le serveur les pose sur un dossier sans sceau.
 */
export function openedAtDecision(): { file: MissionEvidence; key: string } {
  const source = example()
  const kept = source.events.filter((e) => (e.type === "note" && (e.data as { kind?: unknown } | null)?.kind === "person")
    || (e.type === "human.decision" && (e.data as { decision?: unknown } | null)?.decision === "APPLY"))
  const late = { seq: kept.length + 1, at: "2026-11-25T08:00:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
    data: { kind: "late-seal", text: "TaskForce sealed this record late, on 2026-11-25T08:00:00.000Z, after its mission had ended: the seal proves "
      + "the chain as it was on that date, not what happened before." }, prev: "", hash: "" }
  return resealed(rechained(source, [...kept, late]), "separate-machine", { late: true })
}

/**
 * Les sondes B1 de la relecture du sixième tour (R0, R1, R1b) : la note écrite du témoin remplacée par une note de reprise,
 * sur la tête 23, re-signé ; `laterEndAt` ajoute une fin après la tête, sur la même pull request.
 */
export function retryNote(options: { readonly kept?: boolean; readonly laterEndAt?: string; readonly headless?: boolean } = {}): { file: MissionEvidence; key: string } {
  const file = example()
  const end = file.events.find((e) => e.type === "mission.ended")
  // `headless` : la note sans sa tête, `seq` et `root` ôtés (R2, R2b de la relecture du septième tour, B1-bis).
  const head = options.headless ? {} : { root: file.events[22]?.hash, seq: 23 }
  const events = file.events.map((e) => (isWitnessNote(e) ? { ...e, data: { kind: "witness", where: "github-pull-request", pullRequest: EXAMPLE_PR,
    ...head, written: false, retrying: true, reason: "GitHub can't be reached: nothing changed. Try again in a moment." } } : e))
  if (options.laterEndAt && end) events.push({ ...end, seq: events.length + 1, at: options.laterEndAt })
  return resealed(rechained(file, events), "separate-machine", { kept: options.kept ?? true })
}

/**
 * Le sixième tour de #552, la rubrique 2 : l'exemple et une seconde fin de mission après la tête de son témoin, qui nomme
 * cette pull request, la chaîne refaite, re-signé par une clé que l'instance liste. Le serveur n'en écrit qu'une, mais
 * `end()` n'a pas de garde contre un second appel.
 */
export function laterEnd(resultUrl: string, options: { readonly firstResultUrl?: string | null } = {}): { file: MissionEvidence; key: string } {
  const file = example()
  const end = file.events.find((e) => e.type === "mission.ended")
  if (!end) throw new Error("the example has no end")
  const last = file.events.at(-1)
  const second = { ...end, seq: file.events.length + 1, at: "2026-11-25T09:00:00.000Z",
    data: { ...(end.data ?? {}), resultUrl, status: "DONE" } }
  // La première fin, sous la tête, peut ne nommer aucune pull request.
  const events = file.events.map((e) => (e === end && options.firstResultUrl !== undefined
    ? { ...e, data: { ...(e.data ?? {}), resultUrl: options.firstResultUrl } } : e))
  return resealed(rechained(file, [...events, { ...second, prev: last?.hash ?? "" }]), "separate-machine")
}

/** L'exemple dont la note du témoin nomme la clé tirée ici, la chaîne refaite, scellé par cette clé : les deux s'accordent. */
export function witnessedAndSealed(custody: "same-machine" | "separate-machine"): { file: MissionEvidence; key: string } {
  const drawn = drawKey()
  const file = example()
  const events = file.events.map((e) => (isWitnessNote(e) ? { ...e, data: { ...(e.data ?? {}), key: drawn.id } } : e))
  return resealed(rechained(file, events), custody, { drawn })
}

/**
 * La sonde Y2 de la relecture du quatrième tour de #552 (T26) : l'exemple sans son témoin, la raison de la décision finale
 * réécrite, la chaîne refaite, puis re-signée par une clé gardée que l'instance liste.
 */
export function rewrittenWithoutWitness(): { file: MissionEvidence; key: string } {
  const file = example()
  const events = file.events.filter((e) => !isWitnessNote(e)).map((e) => (e.type === "human.decision"
    && (e.data as { decision?: unknown } | null)?.decision === "APPLY" ? { ...e, data: { ...(e.data ?? {}), reason: "Approved by the security team." } } : e))
  return resealed(rechained(file, events), "separate-machine", { kept: true })
}

/**
 * L'exemple sans son témoin ni son sceau, la chaîne refaite : un dossier d'aujourd'hui que rien ne dit scellé. Sans le
 * témoin, dont la note dit la tête scellée, un sceau ôté se voit (R159 de #552, quatrième tour, y-b).
 */
export function unsealedWithoutWitness(): MissionEvidence {
  const file = example()
  return rechained(file, file.events.filter((e) => !isWitnessNote(e)))
}

/** L'exemple sans son témoin, la chaîne refaite, scellé par une clé tirée ici (T25). */
export function sealedWithoutWitness(): { file: MissionEvidence; key: string } {
  const file = example()
  return resealed(rechained(file, file.events.filter((e) => !isWitnessNote(e))), "separate-machine")
}

/**
 * La sonde de la relecture : l'exemple dont on retire un événement (la note du runner), dont on refait la chaîne, puis
 * qu'on re-signe par une clé que l'instance liste. La note du témoin garde sa racine d'origine.
 */
export function rewrittenResealed(custody: "same-machine" | "separate-machine"): { file: MissionEvidence; key: string } {
  const file = example()
  const kept = file.events.filter((e) => !(e.type === "note" && (e.data as { kind?: unknown } | null)?.kind === "runner"))
  return resealed(rechained(file, kept), custody)
}

/** Des coches héritées : la liste dit deux lignes cochées à la fin, que l'agent de cette mission n'a pas cochées. */
export function inheritedTicks(): MissionEvidence {
  return chained([
    { type: "mission.started", data: { mission: 8, workspace: "acme", issue: "WEB-9", runner: "tf-runner-ada", runnerFacts: "agent-machine" } },
    { type: "note", data: { kind: "checklist", items: [{ id: 1, done: true }, { id: 2, done: true }, { id: 3, done: false }] } },
    { type: "mission.ended", data: { status: "DONE", commits: 0 } },
  ])
}

/**
 * V1c et V1d de la relecture du neuvième tour de #552 (A) : une chaîne écrite par `v1.9` à `v1.35`, déléguée par un compte dont
 * le courriel n'a pas de point dans son domaine, que `@Email` accepte à l'inscription ; son début sans `accountable`, une fin
 * en échec dont l'erreur nomme ce compte, la note du sceau tardif, puis le sceau tardif ; `gesture` : un geste APPLY de ce
 * compte. L'en-tête est celui que la chaîne donne, comme le serveur l'écrit.
 */
export function legacyChain(by: string, gesture: boolean): { file: MissionEvidence; key: string } {
  const file = chained([
    { type: "mission.started", at: "2026-10-01T08:00:00.000Z", data: { issue: "WEB-12", requestedBy: by, agent: { kind: "claude-code", model: null },
      rules: { version: 1, digest: `sha256:${"a".repeat(64)}` } } },
    { type: "mission.ended", at: "2026-10-01T09:00:00.000Z", data: { status: "FAILED", summary: null, resultUrl: null, error: `Stopped by ${by}.` } },
    ...(gesture ? [{ type: "human.decision", at: "2026-10-01T10:00:00.000Z", actor: { kind: "person", id: by },
      data: { decision: "APPLY", reason: `Applied by ${by}.` } }] : []),
    { type: "note", at: "2026-11-25T08:00:00.000Z", data: { kind: "late-seal", text: "TaskForce sealed this record late, on "
      + "2026-11-25T08:00:00.000Z, after its mission had ended: the seal proves the chain as it was on that date, not what happened before." } },
  ])
  const mission = { id: 3, workspace: "acme", ...headerOf(file.events as unknown as ChainedEvent[]).header }
  return resealed({ ...file, mission }, "separate-machine", { late: true })
}

/** Le commentaire que nomme la note écrite de l'exemple. */
export const EXAMPLE_COMMENT = `${EXAMPLE_PR}#issuecomment-1`
/** Pourquoi le témoin manque quand GitHub n'a pas dit s'il a écrit le commentaire (`MissionWitness.UNANSWERED`). */
export const UNANSWERED = "GitHub did not say whether it wrote the comment (no answer in time, or an error on its side): TaskForce looks for it "
  + "before trying again"

/** Un pas après la fin : la décision APPLY de l'exemple, ou une note du témoin sur cette tête (la fin, la décision, ou ce numéro). */
export type AfterEndStep = "apply" | { readonly head: "end" | "apply" | number; readonly retry?: boolean; readonly note?: Record<string, unknown> }

/**
 * Les sondes du dixième tour de #552 (R159, relecture du neuvième tour, B et C) : l'exemple jusqu'à sa fin, la tête 23, puis ces
 * pas, dans l'ordre. Chaque note nomme sa tête, l'empreinte que la chaîne lui donne, et la clé tirée ici, qui scelle le tout : la
 * note écrite, son commentaire ; la note de reprise, un envoi resté sans réponse.
 */
export function afterEnd(steps: readonly AfterEndStep[]): { file: MissionEvidence; key: string } {
  const drawn = drawKey()
  const file = example()
  const apply = file.events.find((e) => e.type === "human.decision" && (e.data as { decision?: unknown } | null)?.decision === "APPLY")
  let events = rechained(file, file.events.filter((e) => e.seq <= 23)).events
  let applied = 0
  for (const step of steps) {
    if (step === "apply") {
      if (apply) events = rechained(file, [...events, apply]).events
      applied = events.length
      continue
    }
    const seq = step.head === "end" ? 23 : step.head === "apply" ? applied : step.head
    const note = { seq: events.length + 1, at: "2026-11-24T13:40:00.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
      data: { kind: "witness", where: "github-pull-request", pullRequest: EXAMPLE_PR, root: events[seq - 1]?.hash, seq, key: drawn.id, pageLinked: true,
        ...(step.retry ? { written: false, retrying: true, reason: UNANSWERED } : { written: true, comment: EXAMPLE_COMMENT }), ...step.note },
      prev: "", hash: "" }
    events = rechained(file, [...events, note]).events
  }
  return resealed(rechained(file, events), "separate-machine", { kept: true, drawn })
}

/**
 * D1 à D5 de la relecture du dixième tour de #552 (R159) : un événement d'avant la fin réécrit (le texte du trou, l'événement
 * 15), la chaîne refaite, scellé par une clé que l'instance liste, celle que tient le faussaire ; la note du témoin ôtée
 * (`null`), ou remplacée par celle-ci, sur la tête 23 de la chaîne neuve, ou sur celle d'avant la réécriture (`keepRoot`).
 */
export function rewrittenUnder(note: Record<string, unknown> | null, options: { readonly keepRoot?: boolean } = {}): { file: MissionEvidence; key: string } {
  const file = example()
  const before = file.events[22]?.hash
  const once = rechained(file, file.events.map((e) => (e.seq === 15
    ? { ...e, data: { ...(e.data ?? {}), text: "Event 9 from the runner arrived late." } } : e)))
  const head = once.events[22]?.hash
  const events = once.events.flatMap((e) => (!isWitnessNote(e) ? [e] : note === null ? []
    : [{ ...e, data: { kind: "witness", where: "github-pull-request", pullRequest: EXAMPLE_PR, root: options.keepRoot ? before : head, seq: 23,
      ...note } }]))
  return resealed(rechained(file, events), "separate-machine", { kept: true })
}

/**
 * A2 de la relecture du dixième tour de #552 : un dossier récent déguisé en dossier d'avant la 1.18, `requestedBy` réécrit en
 * adresse et `accountable` ôté ; le début garde `request`, `delegatedAt` et `origin`, l'en-tête et la note suivent ; re-signé.
 * `strip` ôte aussi ces champs du début (A2b) ; `withoutWitness` ôte la note (A3, relecture du onzième tour).
 */
export function disguisedAsLegacy(options: { readonly strip?: readonly string[]; readonly withoutWitness?: boolean } = {}): { file: MissionEvidence; key: string } {
  const source = example()
  const strip = new Set(["accountable", ...(options.strip ?? [])])
  const file = { ...source, mission: { ...source.mission, requestedBy: "ada@example.com" } }
  const once = rechained(file, file.events.map((e) => (e.type !== "mission.started" ? e : { ...e, data: Object.fromEntries(Object.entries({
    ...(e.data ?? {}), requestedBy: "ada@example.com" }).filter(([field]) => !strip.has(field))) })))
  const head = once.events[22]?.hash
  return resealed(rechained(file, once.events.flatMap((e) => (!isWitnessNote(e) ? [e] : options.withoutWitness ? []
    : [{ ...e, data: { ...(e.data ?? {}), root: head } }]))), "separate-machine")
}

/**
 * SPAN1 à SPAN3 de la relecture du onzième tour de #552 (R159) : une mission que la mise à jour de la 1.35 vers la 1.36 a
 * trouvée en cours. Le début qu'écrit le runner sous backend-v1.35.2 (`issue`, `requestedBy` en adresse, `agent`, `rules`,
 * `runner`), une note du runner, un accord par cet acteur (un `who:` après la mise à jour, une adresse avant), la fin qu'écrit
 * `end()` sous backend-v1.36.0-rc1 (`branch` et `commits` compris), puis la note écrite du témoin sur la fin, sauf sans témoin
 * (`witness`), et le sceau. L'en-tête est celui que la chaîne donne, comme le serveur l'écrit.
 */
export function spanningUpgrade(approvedBy: string, options: { readonly witness?: boolean } = {}): { file: MissionEvidence; key: string } {
  const drawn = drawKey()
  const ended = chained([
    { type: "mission.started", at: "2026-11-21T08:00:00.000Z", data: { issue: "WEB-7", requestedBy: "ada@example.com",
      agent: { kind: "claude-code", model: "sonnet" }, rules: { version: 1, digest: `sha256:${"a".repeat(64)}` }, runner: "tf-runner-ada" } },
    { type: "note", at: "2026-11-21T08:01:00.000Z", actor: { kind: "runner", id: "tf-runner-ada" }, data: { kind: "runner", head: "2".repeat(40) } },
    { type: "human.decision", at: "2026-11-21T08:02:00.000Z", actor: { kind: "person", id: approvedBy },
      data: { action: "web.search", approval: 1, decision: "ALLOWED" } },
    { type: "mission.ended", at: "2026-11-22T09:00:00.000Z", data: { status: "DONE", summary: null, resultUrl: EXAMPLE_PR, error: null,
      branch: "tf/web-7-fix-the-footer", commits: 1 } },
  ])
  const end = ended.events.at(-1)
  const witness = { seq: ended.events.length + 1, at: "2026-11-22T09:00:02.000Z", type: "note", actor: { kind: "server", id: "taskforce" },
    data: { kind: "witness", where: "github-pull-request", pullRequest: EXAMPLE_PR, root: end?.hash, seq: end?.seq, key: drawn.id, pageLinked: false,
      pageLeftOut: "turned-off", written: true, comment: EXAMPLE_COMMENT }, prev: "", hash: "" }
  const file = options.witness === false ? ended : rechained(ended, [...ended.events, witness])
  const mission = { id: 7, workspace: "acme", ...headerOf(file.events as unknown as ChainedEvent[]).header }
  return resealed({ ...file, mission }, "separate-machine", { kept: true, drawn })
}
