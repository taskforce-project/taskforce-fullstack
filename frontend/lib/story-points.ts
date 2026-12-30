import { CONSTANTS_EN } from "@/lib/constants_en"
import { fillText } from "@/lib/delivery/result-card"

/** Les points d'une issue, accordés : « 1 pt », « 3 pts ». */
export function pointsText(points: number): string {
  const t = CONSTANTS_EN.storyPoints
  return points === 1 ? t.one : fillText(t.many, { count: points })
}
