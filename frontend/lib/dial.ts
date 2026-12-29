/**
 * Le dessin d'une roue : des secteurs arrondis autour d'un moyeu, dans un repère de -150 à 150. Le secteur désigné
 * s'élargit et sort un peu de la roue ; les autres se resserrent. Tout se calcule ici, rien n'y est affiché.
 */

/** Le rayon intérieur et extérieur de la couronne, et celui de ses coins arrondis. */
const INNER = 70
const OUTER = 122
export const DIAL_CORNER = 9
/** Le jour entre deux secteurs, en radians. */
const GAP = 0.035
/** Le poids d'un secteur désigné, et ce dont il sort de la roue. */
const WIDE = 1.75
const PUSH = 7

export interface DialShape {
  /** Le contour du secteur ; ses coins s'arrondissent par un trait de `2 * DIAL_CORNER`. */
  readonly path: string
  /** Le centre de son icône. */
  readonly x: number
  readonly y: number
}

const round = (value: number): number => Math.round(value * 100) / 100
const point = (radius: number, angle: number): string => `${round(Math.cos(angle) * radius)} ${round(Math.sin(angle) * radius)}`

/** Les poids d'une roue au repos : le secteur désigné prend plus de place. Sans secteur désigné, tous se valent. */
export const dialWeights = (count: number, active: number): readonly number[] =>
  Array.from({ length: count }, (_, index) => (index === active ? WIDE : 1))

/** Les secteurs d'une roue, le premier centré en haut, puis dans le sens des aiguilles d'une montre. */
export function dialShapes(weights: readonly number[]): readonly DialShape[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  let from = -Math.PI / 2 - (weights[0] ?? 0) / total * Math.PI
  return weights.map((weight) => {
    const span = weight / total * Math.PI * 2
    const pushed = (weight - 1) * PUSH
    const inner = INNER + DIAL_CORNER
    const outer = OUTER - DIAL_CORNER + pushed
    const innerPad = (DIAL_CORNER + 2) / inner + GAP / 2
    const outerPad = (DIAL_CORNER + 2) / outer + GAP / 2
    const [a, b, c, d] = [from + innerPad, from + span - innerPad, from + span - outerPad, from + outerPad]
    const large = (start: number, end: number): number => (end - start > Math.PI ? 1 : 0)
    const middle = from + span / 2
    const radius = (INNER + OUTER + pushed) / 2
    from += span
    return {
      path: `M${point(inner, a)}A${inner} ${inner} 0 ${large(a, b)} 1 ${point(inner, b)}`
        + `L${point(outer, c)}A${round(outer)} ${round(outer)} 0 ${large(d, c)} 0 ${point(outer, d)}Z`,
      x: round(Math.cos(middle) * radius),
      y: round(Math.sin(middle) * radius),
    }
  })
}

/** Les soixante traits du tour, un sur cinq plus long, comme sur un cadran. */
export const DIAL_TICKS: readonly { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }[] =
  Array.from({ length: 60 }, (_, index) => {
    const angle = index / 60 * Math.PI * 2
    const end = index % 5 === 0 ? 145 : 141
    return { x1: round(Math.cos(angle) * 136), y1: round(Math.sin(angle) * 136), x2: round(Math.cos(angle) * end), y2: round(Math.sin(angle) * end) }
  })

/** L'élan d'un mouvement : il dépasse un peu son but, puis s'y pose. */
function eased(progress: number): number {
  const back = 1.2
  const rest = progress - 1
  return 1 + (back + 1) * rest ** 3 + back * rest ** 2
}

/** Les poids à un moment du mouvement, de `from` à `to`, `progress` allant de 0 à 1. */
export function dialBetween(from: readonly number[], to: readonly number[], progress: number): readonly number[] {
  if (progress >= 1) return to
  const share = eased(Math.max(0, progress))
  return to.map((weight, index) => {
    const start = from[index] ?? weight
    return start + (weight - start) * share
  })
}
