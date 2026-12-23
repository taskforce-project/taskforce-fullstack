import { describe, expect, it } from "vitest"

import { CONSTANTS_EN } from "@/lib/constants_en"
import { sourceProblem, unsafeCharacter } from "./source-problem"

/**
 * Ce que l'app dit d'une adresse avant tout envoi, dans les mots du serveur (MissionSources) : le caractère qu'une adresse
 * ne tient pas, et où (R161 de #570, second tour, N2). Les caractères hors ASCII sont écrits par leur code.
 */

const w = CONSTANTS_EN.rules.sources

describe("sourceProblem", () => {
  it("says what is missing without https://", () => {
    expect(sourceProblem("docs.example.com/a b", w)).toBe(w.noScheme)
  })

  it("names a character an address can't hold, after what, and what is written in its place, as the server does", () => {
    expect(sourceProblem("https://docs.example.com/release notes/", w)).toBe("This address has a space after "
      + "“https://docs.example.com/release”, which a web address can't hold as it is: write %20 in its place, or copy the "
      + "address from your browser's address bar.")
    expect(sourceProblem("https://docs.example.com/a|b", w)).toMatch(/^This address has “\|” after “https:\/\/docs\.example\.com\/a”.*write %7C in its place/)
    expect(sourceProblem("https://docs.example.com/{id}", w)).toContain("has “{” after")
    expect(sourceProblem("https://docs.example.com/}", w)).toContain("write %7D")
    expect(sourceProblem("https://docs.example.com/\"q\"", w)).toContain("has a double quote after")
    expect(sourceProblem("https://docs.example.com/a\\b", w)).toContain("has a backslash after")
    expect(sourceProblem("https://docs.example.com/a\tb", w)).toContain("has an invisible character (U+0009) after")
    expect(sourceProblem("https://exa\u00a0mple.com/", w)).toContain("has a space (U+00A0) after “https://exa”, which a web address "
      + "can't hold as it is: write %C2%A0 in its place")
  })

  it("leaves the rest to the server", () => {
    expect(sourceProblem("https://docs.example.com/guide?v=2#x", w)).toBeNull()
    expect(sourceProblem("https://b\u00fccher.de/katalog/", w)).toBeNull()
  })
})

describe("unsafeCharacter", () => {
  it("reads what comes before it by its end", () => {
    expect(unsafeCharacter(`https://docs.example.com/${"a".repeat(80)} b`)).toEqual({ char: " ", before: `…${"a".repeat(60)}` })
    expect(unsafeCharacter("https://docs.example.com/")).toBeNull()
  })
})
