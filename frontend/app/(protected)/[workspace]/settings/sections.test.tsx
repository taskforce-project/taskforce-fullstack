import { describe, expect, it } from "vitest"

import { SECTIONS } from "./page"

const section = (key: string) => SECTIONS.find((s) => s.key === key)

describe("the sections of the settings", () => {
  it("says, before anything is opened, that the sources are the exception to the rules (R161 of #570, M1)", () => {
    expect(section("rules")?.intro).toMatch(/can only make TaskForce stricter\. Sources are the exception: agents read them without asking\./)
  })

  it("has one sentence under each name, and keeps the longer help apart", () => {
    for (const { key, intro } of SECTIONS) expect(intro, key).toBeTruthy()
    expect(section("integrations")?.help?.join(" ")).toMatch(/Cortex reads them directly and asks you before any change\./)
    expect(section("evals")?.help).toContain("Cases stay in this workspace.")
  })
})
