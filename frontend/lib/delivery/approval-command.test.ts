import { describe, expect, it } from "vitest"

import { codeOf, commandParts, FOLD_CHARS, FOLD_LINES, foldCommand, unseenCodes } from "./approval-command"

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

  it("unseenCodes : chaque code une fois, dans l'ordre où il vient", () => {
    expect(unseenCodes("a‮b​c‮")).toEqual(["U+202E", "U+200B"])
    expect(unseenCodes("npm ci\n\tnpm test")).toEqual([])
  })

  it("codeOf : quatre chiffres au moins, en capitales", () => {
    expect(codeOf("\u0007")).toBe("U+0007")
    expect(codeOf("\u{E0041}")).toBe("U+E0041")
  })
})
