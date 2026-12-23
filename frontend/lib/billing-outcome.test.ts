import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { isBillingOutcome } from "./billing-outcome"

describe("the pages Stripe sends the browser back to", () => {
  it("are three", () => {
    expect(["done", "cancelled", "back"].every(isBillingOutcome)).toBe(true)
    expect(isBillingOutcome("paid")).toBe(false)
    expect(isBillingOutcome("")).toBe(false)
  })

  it("are checked on the server with a function the server can call", () => {
    // La page est un composant serveur : une fonction prise d'un module "use client" n'y est qu'une référence, et
    // l'appeler fait échouer chaque page de retour. Les essais, qui rendent la page dans le navigateur simulé, ne le
    // voient pas : on vérifie donc d'où la page la tient.
    const page = readFileSync(path.resolve(__dirname, "../app/billing/[outcome]/page.tsx"), "utf8")
    expect(page.trimStart().startsWith('"use client"')).toBe(false)
    const from = /import \{[^}]*\bisBillingOutcome\b[^}]*\} from "@\/([^"]+)"/.exec(page)?.[1]
    expect(from).toBeDefined()
    const source = [".ts", ".tsx"]
      .map((extension) => path.resolve(__dirname, "..", `${from}${extension}`))
      .flatMap((file) => {
        try {
          return [readFileSync(file, "utf8")]
        } catch {
          return []
        }
      })[0]
    expect(source).toBeDefined()
    expect(source?.trimStart().startsWith('"use client"')).toBe(false)
  })
})
