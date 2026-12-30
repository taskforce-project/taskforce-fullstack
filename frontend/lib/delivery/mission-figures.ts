import type { CONSTANTS_EN } from "@/lib/constants_en"
import type { DeliveryRun, DeliveryRunApproval, MissionChanges } from "@/lib/api/delivery-service"
import type { MissionSequence, MissionStepKey } from "@/lib/delivery/mission-sequence"

type FigureTexts = (typeof CONSTANTS_EN)["missionSequence"]["figures"]
type Counted = keyof FigureTexts

/** Le nombre d'une étape, tel que le moyeu de la roue le montre, et ce qu'il compte. */
export interface MissionFigure {
  readonly value: string
  readonly caption: string
  /** Le même compte en un mot (« requests »), pour une roue trop petite pour la légende : la phrase est à côté. */
  readonly unit: string
}

/** Ce qu'on sait de la mission : ce que le serveur et le runner ont relevé, jamais ce que l'agent dit de son travail. */
export interface FigureFacts {
  readonly run: Pick<DeliveryRun, "tests" | "outcome" | "status">
  readonly sequence: Pick<MissionSequence, "steps" | "filesRead">
  readonly changes: Pick<MissionChanges, "mode" | "files" | "more"> | undefined
  readonly pending: readonly Pick<DeliveryRunApproval, "canDecide">[]
}

const counted = (count: number, what: Counted, t: FigureTexts): MissionFigure =>
  ({ value: String(count), ...(count === 1 ? { caption: t[what].one, unit: t[what].unitOne } : { caption: t[what].many, unit: t[what].unitMany }) })

/** Les fichiers relevés par le runner, au-delà du plafond de la liste compris ; null quand il n'a rien relevé. */
function changedFiles(changes: FigureFacts["changes"]): number | null {
  if (!changes || changes.mode === null) return null
  return changes.files.length + changes.more
}

/**
 * Les tests passés, sur combien : seulement quand ils ont réussi et que leur sortie donne les deux nombres. Un essai en échec
 * n'a pas de nombre : « 45/48 tests passed » démentirait la ligne d'à côté, et ce qui manque n'a pas toujours échoué (des tests
 * sautés comptent aussi). Des tests d'avant un fichier remis en arrière ne disent rien de ce qui reste : pas de nombre non plus.
 */
function testsPassed(tests: FigureFacts["run"]["tests"], t: FigureTexts): MissionFigure | null {
  if (!tests?.ran || !tests.passed || tests.stale || tests.passedCount == null || tests.total == null || tests.total === 0) return null
  if (tests.passedCount === tests.total) return counted(tests.total, "tests", t)
  return { value: `${tests.passedCount}/${tests.total}`, caption: t.tests.many, unit: t.tests.unitMany }
}

/**
 * Le nombre vrai d'une étape, ou null : ce qu'on ne sait pas ne s'affiche pas. L'étape qui attend une réponse compte ses
 * demandes ; les autres, les fichiers lus, les fichiers changés, les tests passés. Une étape qui n'a pas eu lieu n'a pas
 * de nombre, et zéro n'en est pas un.
 */
export function missionFigure(key: MissionStepKey, { run, sequence, changes, pending }: FigureFacts, t: FigureTexts): MissionFigure | null {
  const step = sequence.steps.find((candidate) => candidate.key === key)
  if (!step || step.state === "not-started" || step.state === "skipped") return null
  if (step.state === "waiting" && pending.length > 0) {
    return counted(pending.length, pending.every((approval) => approval.canDecide) ? "requestsForYou" : "requestsWaiting", t)
  }
  const files = changedFiles(changes)
  switch (key) {
    case "understand": return sequence.filesRead ? counted(sequence.filesRead, "filesRead", t) : null
    case "do": return files ? counted(files, "filesChanged", t) : null
    // La mission s'est arrêtée à cette étape : sa ligne dit un échec, la roue ne dit pas de tests passés.
    case "check": return step.state === "failed" ? null : testsPassed(run.tests, t)
    case "handover": return files && run.status === "DONE" ? counted(files, run.outcome ? "filesChanged" : "filesToReview", t) : null
    default: return null
  }
}
