import { domainToASCII, domainToUnicode } from "node:url"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { asciiHostOf, browserAddress, decodePunycode, encodePunycode, hostWritten, hostWrittenAt, lettersOf, mixesAlphabets, mixesScripts,
  readableAddress, readInHost, readsBack, unicodeHost } from "./site-name"

/**
 * Le nom d'un site tel qu'une personne le lit, et la forme ASCII que l'espace garde (R161 de #570, second tour). Les lettres
 * hors ASCII sont écrites par leur code : ce fichier ne trompe personne.
 */

const CYRILLIC_A = "\u0430"
const CYRILLIC_I = "\u0456"

describe("decodePunycode", () => {
  it("decodes the labels of RFC 3492 and of the sources people give", () => {
    expect(decodePunycode("bcher-kva")).toBe("b\u00fccher")
    expect(decodePunycode("r8jz45g")).toBe("\u4f8b\u3048")
    expect(decodePunycode("exmple-4nf")).toBe(`ex${CYRILLIC_A}mple`)
    expect(decodePunycode("egbpdaj6bu4bxfgehfvwxn")).toBe(domainToUnicode("xn--egbpdaj6bu4bxfgehfvwxn"))
    expect(decodePunycode("e1afmkfd")).toBe("\u043f\u0440\u0438\u043c\u0435\u0440")
  })

  it("decodes as the URL standard does, on the names it gives", () => {
    for (const host of ["xn--80ak6aa92e.com", "xn--gthub-n2e.com", "xn--e1afmkfd.xn--p1ai", "xn--mnchen-3ya.de", "xn--n3h.com"]) {
      expect(unicodeHost(host)).toBe(domainToUnicode(host))
    }
  })

  it("gives up on a label that is not Punycode", () => {
    expect(decodePunycode("b\u00fc-kva")).toBeNull()
    expect(decodePunycode("abc!")).toBeNull()
    expect(decodePunycode("99999999999")).toBeNull()
    expect(decodePunycode("-")).toBeNull()
  })
})

describe("unicodeHost", () => {
  it("decodes each xn-- label and leaves the others, and one that does not decode, as they are", () => {
    expect(unicodeHost("docs.xn--exmple-4nf.com")).toBe(`docs.ex${CYRILLIC_A}mple.com`)
    expect(unicodeHost("docs.example.com")).toBe("docs.example.com")
    expect(unicodeHost("xn--abc!.com")).toBe("xn--abc!.com")
    expect(unicodeHost("xn--.com")).toBe("xn--.com")
  })

  it("leaves an xn-- label the web doesn't read as it is: xn--a decodes to a control character (R159 of #595)", () => {
    expect(unicodeHost("xn--a.com")).toBe("xn--a.com")
    expect(unicodeHost("docs.xn--abc-.com")).toBe("docs.xn--abc-.com")
  })

  it.each(["\u3002", "\uff0e", "\uff61"])("cuts a name on %s as browsers do (UTS #46), and keeps the dot as written (R159 of #598, second round, N1)", (dot) => {
    expect(unicodeHost(`docs${dot}xn--exmple-4nf${dot}com`)).toBe(`docs${dot}ex${CYRILLIC_A}mple${dot}com`)
    expect(unicodeHost(`xn--e1afmkfd${dot}xn--p1ai`)).toBe(`\u043f\u0440\u0438\u043c\u0435\u0440${dot}\u0440\u0444`)
  })
})

describe("encodePunycode", () => {
  it("encodes as the URL standard does, each label of the names people give", () => {
    for (const host of ["xn--80ak6aa92e.com", "xn--gthub-n2e.com", "xn--e1afmkfd.xn--p1ai", "xn--mnchen-3ya.de", "xn--n3h.com",
      "xn--r8jz45g.jp", "xn--hxajbheg2az3al.xn--jxalpdlp", "xn--egbpdaj6bu4bxfgehfvwxn"]) {
      for (const label of host.split(".").filter((l) => l.startsWith("xn--"))) {
        expect(encodePunycode(domainToUnicode(label))).toBe(label.slice(4))
      }
    }
    expect(encodePunycode("b\u00fccher")).toBe("bcher-kva")
    expect(domainToASCII("b\u00fccher.de")).toBe(`xn--${encodePunycode("b\u00fccher")}.de`)
  })
})

describe("readsBack", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("refuses xn--a even where the browser's URL reads it, as the Chromium of the app does (R161 of #595, second round, F1)", () => {
    const Real = URL
    // Chromium lit `https://xn--a/` sans erreur, là où Node le refuse.
    vi.stubGlobal("URL", class extends Real {
      constructor(url: string | URL, base?: string | URL) {
        const lenient = /^https:\/\/xn--a\//i.test(String(url))
        super(lenient ? "https://chromium.invalid/" : url, base)
        if (lenient) Object.defineProperty(this, "hostname", { value: "xn--a" })
      }
    })
    expect(new URL("https://xn--a/").hostname).toBe("xn--a")

    expect(readsBack("xn--a")).toBe(false)
    expect(unicodeHost("xn--a.example.com")).toBe("xn--a.example.com")
    expect(readsBack("xn--bcher-kva")).toBe(true)
    // Ni un nom qui ne se réencode pas à l'identique, ni un nom hors NFC, ni un caractère qu'aucun nom ne tient.
    expect(readsBack(`xn--${encodePunycode("a\u0301\u00e9")}`)).toBe(false)
    expect(readsBack(`xn--${encodePunycode("ab\u200bc\u00e9")}`)).toBe(false)
    expect(readsBack(`xn--${encodePunycode("ab\ue000c")}`)).toBe(false)
  })

  it("reads back an xn-- label the web reads, and no other (R159 of #595)", () => {
    expect(readsBack("xn--bcher-kva")).toBe(true)
    expect(readsBack("XN--BCHER-KVA")).toBe(true)
    expect(readsBack("xn--80ak6aa92e")).toBe(true)
    expect(readsBack("xn--a")).toBe(false)
    expect(readsBack("xn--abc-")).toBe(false)
    expect(readsBack("xn--")).toBe(false)
    expect(readsBack("xn--abc!")).toBe(false)
  })
})

describe("readsBack, where the browser's URL reads every xn-- label (R159 of #598, F2)", () => {
  beforeEach(() => {
    const Real = URL
    // Un Chromium indulgent : il relit toute étiquette xn-- telle qu'écrite. Seule la condition de l'app la refuse.
    vi.stubGlobal("URL", class extends Real {
      constructor(url: string | URL, base?: string | URL) {
        const label = /^https:\/\/(xn--[^/]*)\/$/i.exec(String(url))?.[1]
        super(label ? "https://chromium.invalid/" : url, base)
        if (label) Object.defineProperty(this, "hostname", { value: label.toLowerCase() })
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ["out of NFC", "a\u0301\u00e9"],
    ["with a format character", "ab\u200bc\u00e9"],
    ["with a private-use character", "ab\ue000c"],
    ["with a noncharacter", "ab\ufdd0c"],
    ["with a space", "ab\u00a0c"],
    ["with a line separator", "ab\u2028c"],
    ["with a paragraph separator", "ab\u2029c"],
    ["with a control character", "ab\u0085c"],
  ])("refuses a name %s, though the browser reads it", (_, name) => {
    const label = `xn--${encodePunycode(name)}`
    expect(new URL(`https://${label}/`).hostname).toBe(label)

    expect(readsBack(label)).toBe(false)
    expect(unicodeHost(`${label}.com`)).toBe(`${label}.com`)
  })

  it("reads back a name that holds none of them, the two joiners included", () => {
    expect(readsBack(`xn--${encodePunycode("abc\u00e9")}`)).toBe(true)
    expect(readsBack(`xn--${encodePunycode("ab\u200cc\u00e9")}`)).toBe(true)
    expect(readsBack(`xn--${encodePunycode("ab\u200dc\u00e9")}`)).toBe(true)
  })
})

describe("readableAddress", () => {
  it("reads a source's name as people do, and keeps its ASCII form when the two differ", () => {
    expect(readableAddress("https://xn--bcher-kva.de/katalog/")).toEqual({ readable: "https://b\u00fccher.de/katalog/", ascii: "xn--bcher-kva.de" })
    expect(readableAddress("https://ada@xn--bcher-kva.de:8443/a?b=1")).toEqual({
      readable: "https://ada@b\u00fccher.de:8443/a?b=1", ascii: "xn--bcher-kva.de" })
  })

  it("leaves an address whose name already reads as it is", () => {
    expect(readableAddress("https://docs.spring.io/spring-boot/")).toEqual({ readable: "https://docs.spring.io/spring-boot/", ascii: null })
    // Un nom que le web ne lit pas reste tel qu'écrit, sans ligne « In ASCII » (R159 de #595).
    expect(readableAddress("https://xn--a.com/")).toEqual({ readable: "https://xn--a.com/", ascii: null })
    expect(readableAddress("not an address")).toEqual({ readable: "not an address", ascii: null })
  })
})

describe("browserAddress", () => {
  it("gives the address as browsers read it, its name in ASCII, for a name written out of ASCII (R161 of #595, M2)", () => {
    expect(browserAddress("https://stra\u00dfe.de/")).toBe("https://xn--strae-oqa.de/")
    expect(browserAddress(" https://\u0430\u0440\u0440\u04cf\u0435.com/store?id=1 ")).toBe("https://xn--80ak6aa92e.com/store?id=1")
  })

  it("says nothing of a name written in ASCII, or of an address browsers don't read", () => {
    expect(browserAddress("https://xn--strae-oqa.de/")).toBeNull()
    expect(browserAddress("https://ab\u200dcd.com/")).toBeNull()
    expect(browserAddress("stra\u00dfe.de")).toBeNull()
  })
})

describe("asciiHostOf", () => {
  it("gives the ASCII form the web reads for a name written out of ASCII", () => {
    expect(asciiHostOf(`https://g${CYRILLIC_I}thub.com/acme/app/`)).toBe("xn--gthub-n2e.com")
    expect(asciiHostOf("https://B\u00dcCHER.de./katalog/")).toBe("xn--bcher-kva.de")
  })

  it("says nothing of a name written in ASCII, or of what does not read as an address", () => {
    expect(asciiHostOf("https://github.com/acme/app/")).toBeNull()
    expect(asciiHostOf("https://xn--bcher-kva.de/")).toBeNull()
    expect(asciiHostOf("https://b\u00fccher.de:99999/")).toBeNull()
    expect(asciiHostOf("b\u00fccher.de")).toBeNull()
  })
})

describe("mixesAlphabets", () => {
  it("a label with letters of two alphabets mixes them, written out or in ASCII", () => {
    expect(mixesAlphabets(`docs.ex${CYRILLIC_A}mple.com`)).toBe(true)
    expect(mixesAlphabets("docs.xn--exmple-4nf.com")).toBe(true)
    expect(mixesAlphabets(`g${CYRILLIC_I}thub.com`)).toBe(true)
    expect(mixesAlphabets("pay\u03c1al.com")).toBe(true)
  })

  it("a name in one alphabet per label, or in the mixes Japanese, Chinese and Korean use, does not", () => {
    expect(mixesAlphabets("b\u00fccher.de")).toBe(false)
    expect(mixesAlphabets("\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444")).toBe(false)
    expect(mixesAlphabets("\u4f8b\u3048.jp")).toBe(false)
    expect(mixesAlphabets("\u30c6\u30b9\u30c8tokyo\u6771\u4eac.jp")).toBe(false)
    expect(mixesAlphabets("\ud55c\uad6d\u4e2d.kr")).toBe(false)
    expect(mixesAlphabets("docs-2.example.com")).toBe(false)
  })

  it("a letter of an alphabet it does not list still mixes with Latin", () => {
    expect(mixesAlphabets("ex\u{1E922}mple.com")).toBe(true)
  })

  it.each(["\u3002", "\uff0e", "\uff61"])("judges each label between the dots browsers read, %s included (R159 of #598, second round, N1)", (dot) => {
    expect(mixesAlphabets(`docs${dot}ex${CYRILLIC_A}mple${dot}com`)).toBe(true)
    expect(mixesAlphabets(`\u043f\u0440\u0438\u043c\u0435\u0440${dot}com`)).toBe(false)
  })

  it("a name in one alphabet that takes a single letter of another mixes them, with no ASCII letter (R159 of #602)", () => {
    for (const other of ["\u4e28", "\u4e36", "\u3163", "\u30ce", "\u05d5", "\u0627", "\u30fc", "\u03b9"]) {
      expect(mixesAlphabets(`\u0440\u0430\u0443\u0440\u0430${other}.com`)).toBe(true)
    }
  })

  it("a sign of the closed list counts for the script where it serves, in a label that has a letter of it: the long vowel "
    + "mark of kana, full or half width, the Arabic tatweel, a Bopomofo tone mark (R159 of #603)", () => {
    expect(mixesAlphabets("\u30b9\u30fc\u30d1\u30fc.jp")).toBe(false)
    expect(mixesAlphabets("\u6771\u4eac\u30bf\u30ef\u30fc.jp")).toBe(false)
    expect(mixesAlphabets("\uff97\uff70\uff92\uff9d.jp")).toBe(false)
    expect(mixesAlphabets("sony-\u30bd\u30cb\u30fc.jp")).toBe(false)
    expect(mixesAlphabets("\u0645\u0640\u062b\u0627\u0644.com")).toBe(false)
    expect(mixesAlphabets("\u6ce8\u97f3\u3113\u3128\u02cb\u3127\u3123.tw")).toBe(false)
    expect(mixesAlphabets("\uff83\uff9e\uff70\uff80.jp")).toBe(false)
    // Hors de son écriture, il compte pour une écriture de plus : avec du cyrillique, du latin, ou des seuls hanja.
    expect(mixesAlphabets("\u0430\u0440\u0440\u04cf\u0435\u30fc.com")).toBe(true)
    expect(mixesAlphabets("sony\u30fc.jp")).toBe(true)
    expect(mixesAlphabets("pa\u02c7ypal.com")).toBe(true)
    expect(mixesAlphabets("\u0440\u0430\u0443\u0440\u0430\u0640.com")).toBe(true)
    expect(mixesAlphabets("\u4ef7\u683c\u02cb.com")).toBe(true)
  })

  it("any other sign shared by a few alphabets counts for one alphabet more: the modifier apostrophe, that Chromium refuses "
    + "in a name, the low macron, the Greek numeral sign (R159 of #603)", () => {
    expect(mixesAlphabets("\u0430\u0440\u0440\u04cf\u0435\u02bc.com")).toBe(true)
    expect(mixesAlphabets("pa\u02bcypal.com")).toBe(true)
    expect(mixesAlphabets("paypal\u02cd.com")).toBe(true)
    expect(mixesAlphabets("\u03bf\u03c1\u03c1\u03bf\u0374.com")).toBe(true)
    expect(mixesAlphabets("\u03bf\u03c1\u03c1\u03bf\u02b9.com")).toBe(true)
    // Une lettre que l'URL lit comme une lettre du nom reste un signe telle qu'elle est écrite : le signe micro, lu mu.
    expect(mixesAlphabets("\u03bf\u03c1\u03bf\u00b5.com")).toBe(true)
    expect(mixesAlphabets("\u03bf\u03c1\u03bf\u03bc.com")).toBe(false)
    // Un symbole que l'URL lit comme une lettre d'une autre écriture mêle les écritures du nom qu'elle lit.
    expect(mixesAlphabets("\u0430\u0440\u0440\u04cf\u24d4.com")).toBe(true)
    // Un nom ukrainien qui tient l'apostrophe de modification est averti : Chromium le montre en xn--.
    expect(mixesAlphabets("\u043c\u02bc\u044f\u0441\u043e.\u0443\u043a\u0440")).toBe(true)
  })
})

describe("mixesScripts", () => {
  it("judges one label: Korean with hanja and Chinese with Bopomofo do not mix, a label with no letter does not either", () => {
    expect(mixesScripts("\u97d3\u570b\u8a9e\ud55c\uad6d\uc5b4")).toBe(false)
    expect(mixesScripts("\u6ce8\u97f3\u3113\u3128")).toBe(false)
    expect(mixesScripts("2026-12")).toBe(false)
    expect(mixesScripts("")).toBe(false)
    expect(mixesScripts("\ud55c\uad6d\u3072\u3089")).toBe(true)
  })
})

describe("readInHost", () => {
  it("reads a character as the URL standard reads it in a name (R159 of #603)", () => {
    expect(readInHost("\u0374")).toBe("\u02b9")
    expect(readInHost("\uff70")).toBe("\u30fc")
    expect(readInHost("\u0410")).toBe("\u0430")
    expect(readInHost("\uff21")).toBe("a")
    expect(readInHost("Q")).toBe("q")
    // Seul, le signe sonore demi-chasse ne se lit pas dans un nom : sa forme NFKC, le signe qui se combine.
    expect(readInHost("\uff9e")).toBe("\u3099")
  })
})

describe("lettersOf", () => {
  it("gives each letter its rank in the label as written, and the scripts it counts for, as written and as the URL reads it", () => {
    const kana = [{ at: 0, scripts: ["Katakana"] }, { at: 1, scripts: ["Katakana"] }]
    expect(lettersOf("\uff97\uff70-1")).toEqual({ written: kana, read: kana })
    const sign = [{ at: 1, scripts: ["Latin"] }, { at: 2, scripts: ["other"] }]
    expect(lettersOf("\u{1F600}a\u02c7")).toEqual({ written: sign, read: sign })
    expect(lettersOf("\u3113\u02c7").written).toEqual([{ at: 0, scripts: ["Bopomofo"] }, { at: 1, scripts: ["Bopomofo"] }])
    expect(lettersOf("\u3059\u30fc").written).toEqual([{ at: 0, scripts: ["Hiragana"] }, { at: 1, scripts: ["Hiragana"] }])
    // Le signe sonore demi-chasse est un signe de la liste ; l'URL le lit comme un signe qui se combine, qui n'est pas une lettre.
    expect(lettersOf("\uff83\uff9e")).toEqual({ written: kana, read: [{ at: 0, scripts: ["Katakana"] }] })
    // Un symbole que l'URL lit comme une lettre compte comme elle : un e cerclé se lit e.
    expect(lettersOf("\u0430\u24d4").read).toEqual([{ at: 0, scripts: ["Cyrillic"] }, { at: 1, scripts: ["Latin"] }])
  })
})

describe("hostWrittenAt", () => {
  it("says where the name starts in the address as written, after the scheme and a user", () => {
    expect(hostWrittenAt("  https://user@b\u00fccher.de:8443/x")).toEqual({ at: 15, host: "b\u00fccher.de" })
    expect(hostWrittenAt("b\u00fccher.de")).toBeNull()
  })
})

describe("hostWritten", () => {
  it("is the name as written, between a user name and a port", () => {
    expect(hostWritten("https://ada@docs.example.com:8443/guide")).toBe("docs.example.com")
    expect(hostWritten("https://")).toBeNull()
    expect(hostWritten("docs.example.com")).toBeNull()
  })
})
