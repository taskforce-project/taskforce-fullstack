import { describe, expect, it } from "vitest"

import { pointsText } from "./story-points"

describe("pointsText", () => {
  it.each([[0, "0 pts"], [1, "1 pt"], [2, "2 pts"], [13, "13 pts"]])("%i se dit « %s »", (points, text) => {
    expect(pointsText(points)).toBe(text)
  })
})
