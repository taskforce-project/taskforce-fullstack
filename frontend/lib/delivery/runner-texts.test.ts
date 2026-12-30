import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

import { BRANCH_DRIFTED, BRANCH_MOVED } from "./verification"

/**
 * Les textes du runner que la page et la carte reconnaissent à la lettre (`taskforce-runner/src/index.ts`) : un écart d'un seul
 * mot leur ferait perdre leur phrase. Le même essai vit des deux côtés, pour qu'un changement de l'un ou de l'autre le fasse tourner.
 */

const runner = readFileSync(resolve(process.cwd(), "../taskforce-runner/src/index.ts"), "utf8")

const said = (name: string): string | undefined => new RegExp(`const ${name} = "([^"]*)"`).exec(runner)?.[1]

describe("les textes du runner que la page reconnaît sont les siens, à la lettre", () => {
  it.each([["BRANCH_MOVED", BRANCH_MOVED], ["BRANCH_DRIFTED", BRANCH_DRIFTED]])("%s : le même texte dans le runner et sur la page", (name, page) => {
    expect(said(name)).toBe(page)
  })
})
