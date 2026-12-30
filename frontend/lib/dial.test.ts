import { describe, expect, it } from "vitest"

import { DIAL_TICKS, dialBetween, dialShapes, dialWeights } from "./dial"

/** L'angle d'un point, en degrés, zéro en haut et dans le sens des aiguilles d'une montre. */
const angleOf = ({ x, y }: { x: number; y: number }) => (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360

describe("the shape of a dial", () => {
  it("centers the first segment on top, and goes on clockwise", () => {
    const angles = dialShapes(dialWeights(4, -1)).map(angleOf).map(Math.round)
    expect(angles.map((angle) => angle % 360)).toEqual([0, 90, 180, 270])
  })

  it("gives more room to the pointed segment, and pushes it out", () => {
    const [rest] = dialShapes(dialWeights(5, -1))
    const [wide, next] = dialShapes(dialWeights(5, 0))
    expect(Math.hypot(wide.x, wide.y)).toBeGreaterThan(Math.hypot(rest.x, rest.y))
    expect(angleOf(next)).toBeGreaterThan(72)
    expect(wide.path).toMatch(/^M[-\d. ]+A.+L.+A.+Z$/)
    expect(wide.path).not.toMatch(/NaN|undefined/)
  })

  it("draws a segment wider than half a turn with a large arc", () => {
    const [wide] = dialShapes([4, 1])
    expect(wide.path).toMatch(/A79 79 0 1 1 /)
  })

  it("has sixty ticks, one out of five longer", () => {
    expect(DIAL_TICKS).toHaveLength(60)
    const lengths = DIAL_TICKS.map((tick) => Math.round(Math.hypot(tick.x2, tick.y2) - Math.hypot(tick.x1, tick.y1)))
    expect(lengths.filter((length) => length === 9)).toHaveLength(12)
    expect(lengths.filter((length) => length === 5)).toHaveLength(48)
  })
})

describe("the move of a dial", () => {
  const from = dialWeights(3, 0)
  const to = dialWeights(3, 1)

  it("starts where it was and ends exactly where it goes, a little past it on the way", () => {
    expect(dialBetween(from, to, 0).map((weight) => Math.round(weight * 100) / 100)).toEqual(from)
    expect(dialBetween(from, to, 1)).toBe(to)
    const reached = Array.from({ length: 20 }, (_, index) => dialBetween(from, to, index / 20)[1])
    expect(Math.max(...reached)).toBeGreaterThan(to[1])
    expect(Math.max(...reached)).toBeLessThan(to[1] * 1.08)
  })

  it("takes a segment that just came where it goes", () => {
    expect(dialBetween([1], [1, 1.75], 0.5)[1]).toBe(1.75)
  })
})
