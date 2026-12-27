import { describe, expect, it } from "vitest"

import { CONSTANTS_EN } from "@/lib/constants_en"
import { portOf, sourceProblem, unsafeCharacter } from "./source-problem"

/**
 * Ce que l'app dit d'une adresse avant tout envoi, dans les mots du serveur (MissionSources) : le caractère qu'une adresse
 * ne tient pas, et où (R161 de #570, second tour, N2). Les caractères hors ASCII sont écrits par leur code.
 */

const w = CONSTANTS_EN.rules.sources

describe("sourceProblem", () => {
  it("says what is missing without https://", () => {
    expect(sourceProblem("docs.example.com/a b", w)).toBe(w.noScheme)
  })

  it("refuses an xn-- label that doesn't decode to a name the web can use, as the server does (R159 of #595)", () => {
    expect(sourceProblem("https://xn--a.com/", w)).toBe("This site's name has “xn--a”, which doesn't decode to a name the web can "
      + "use: check how it is written.")
    expect(sourceProblem("https://ada@docs.XN--AB.com:8443/", w)).toContain("“XN--AB”, which doesn't decode")
    expect(sourceProblem("https://docs.xn--abc-.com/", w)).toContain("“xn--abc-”, which doesn't decode")
    expect(sourceProblem("https://xn--bcher-kva.de/katalog/", w)).toBeNull()
    expect(sourceProblem("https://b\u00fccher.de/", w)).toBeNull()
  })

  it("cuts the name on the dots a browser reads as a dot, to name the label it refuses (R159 of #598, second round)", () => {
    for (const dot of ["\u3002", "\uff0e", "\uff61"]) {
      expect(sourceProblem(`https://xn--a${dot}com/`, w)).toContain("“xn--a”, which doesn't decode")
      expect(sourceProblem(`https://docs${dot}xn--a.com/`, w)).toContain("“xn--a”, which doesn't decode")
      expect(sourceProblem(`https://docs${dot}xn--bcher-kva.de/`, w)).toBeNull()
    }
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

  it("refuses a port above 65535, as the URL standard does, in the server's words (R161 of #570, second round, N6)", () => {
    expect(sourceProblem("https://docs.example.com:99999/", w)).toBe("A port is a number up to 65535, and this address has 99999: "
      + "check it, or copy the address from your browser's address bar.")
    expect(sourceProblem("https://[2606:4700::1111]:70000/", w)).toContain("has 70000:")
    expect(sourceProblem(`https://docs.example.com:${"9".repeat(30)}/`, w)).toContain(`has ${"9".repeat(20)}…:`)
    expect(sourceProblem("https://docs.example.com:65535/", w)).toBeNull()
    expect(sourceProblem("https://docs.example.com:000008443/", w)).toBeNull()
    expect(sourceProblem("https://ada:99999@docs.example.com/", w)).toBeNull()
  })

  it("leaves the rest to the server", () => {
    expect(sourceProblem("https://docs.example.com/guide?v=2#x", w)).toBeNull()
    expect(sourceProblem("https://b\u00fccher.de/katalog/", w)).toBeNull()
  })
})

describe("portOf", () => {
  it("reads the port after the site's name, not in a user name or an IPv6 address", () => {
    expect(portOf("https://docs.example.com:8443/guide")).toBe("8443")
    expect(portOf("https://[2606:4700::1111]/")).toBeNull()
    expect(portOf("https://ada:1@docs.example.com/")).toBeNull()
    expect(portOf("https://docs.example.com:/")).toBeNull()
  })
})

describe("unsafeCharacter", () => {
  it("reads what comes before it by its end", () => {
    expect(unsafeCharacter(`https://docs.example.com/${"a".repeat(80)} b`)).toEqual({ char: " ", before: `…${"a".repeat(60)}` })
    expect(unsafeCharacter("https://docs.example.com/")).toBeNull()
  })
})
