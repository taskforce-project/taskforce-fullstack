import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { ApprovalCommand, CommandText } from "./approval-command"

/** Une commande longue, sur plusieurs lignes : sa fin arrive bien après ce qui se lit replié. */
const LONG = `${"echo step; ".repeat(40)}\nnpm publish --tag next\nnpm dist-tag ls`

describe("ApprovalCommand : la commande d'une demande, entière, là où l'on décide (R133)", () => {
  it("derrière « Show the command » : l'outil, puis la commande telle quelle, sans bouton de plus", () => {
    const { container } = render(<ApprovalCommand tool="Bash" text="npm ci" />)

    expect(screen.getByText("Show the command").closest("details")).not.toHaveAttribute("open")
    expect(screen.getByText("Bash")).toBeInTheDocument()
    expect(container.querySelector("pre code")?.textContent).toBe("npm ci")
    expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull()
  })

  it("l'interrupteur « Show commands » la montre sans le premier clic", () => {
    render(<ApprovalCommand tool="Bash" text="npm ci" open />)

    expect(screen.queryByText("Show the command")).toBeNull()
    expect(screen.getByText("npm ci")).toBeVisible()
  })

  it("repliée après quelques lignes, « Show all » se joint au clavier et déplie tout", async () => {
    const user = userEvent.setup()
    const { container } = render(<ApprovalCommand tool="Bash" text={LONG} open />)
    const code = container.querySelector("pre code")
    expect(code?.textContent).toBe(`${"echo step; ".repeat(40)}`.slice(0, 240))

    await user.tab()
    const showAll = screen.getByRole("button", { name: "Show all: 3 lines, 479 characters" })
    expect(showAll).toHaveFocus()
    expect(showAll).toHaveAttribute("aria-expanded", "false")
    expect(showAll).toHaveAttribute("aria-controls", container.querySelector("pre")?.id)

    await user.keyboard("{Enter}")
    expect(code?.textContent).toBe(LONG)
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true")

    await user.keyboard(" ")
    expect(code?.textContent).toHaveLength(240)
  })

  it("une seule longue ligne compte ses caractères", () => {
    render(<ApprovalCommand tool="WebFetch" text={`https://example.com/?${"q=1&".repeat(80)}`} open />)

    expect(screen.getByRole("button", { name: "Show all: 341 characters" })).toBeInTheDocument()
  })

  it("chaque valeur s'affiche comme du texte, jamais comme du HTML", () => {
    const text = `echo "<img src=x onerror=alert(1)>" > a.html`
    const { container } = render(<ApprovalCommand tool="<b>Bash</b>" text={text} open />)

    expect(container.querySelector("img")).toBeNull()
    expect(container.querySelector("b")).toBeNull()
    expect(container.querySelector("pre code")?.textContent).toBe(text)
    expect(screen.getByText("<b>Bash</b>")).toBeInTheDocument()
  })

  it("une ligne de la commande par ligne numérotée, lue de gauche à droite, le texte intact (R159 de #567, L4 et L5)", () => {
    const text = "npm ci\nnpm publish --access public\nשלום && rm -rf x"
    const { container } = render(<ApprovalCommand tool="Bash" text={text} open />)
    const code = container.querySelector("pre code")
    const lines = Array.from(container.querySelectorAll("pre code [data-line]"))

    // Le numéro vient de data-line : une ligne d'affichage coupée n'en a pas, et la copie garde la commande telle quelle.
    expect(lines.map((line) => line.getAttribute("data-line"))).toEqual(["1", "2", "3"])
    expect(lines.map((line) => line.textContent)).toEqual(["npm ci\n", "npm publish --access public\n", "שלום && rm -rf x"])
    expect(code?.textContent).toBe(text)
    // Des lettres de droite à gauche ne réordonnent pas ce qui les entoure.
    expect(code).toHaveAttribute("dir", "ltr")
    for (const line of lines) expect(line).toHaveClass("[unicode-bidi:bidi-override]")
    // On coupe entre les mots d'abord : « --access » ne se lit plus « - » puis « -access ».
    expect(container.querySelector("pre")).toHaveClass("wrap-anywhere")
    expect(container.querySelector("pre")).not.toHaveClass("break-all")
  })

  it("la colonne des numéros a la largeur du plus grand : « 69 » ou « 120 » ne débordent pas sur le texte", () => {
    const widthOf = (count: number): string => {
      const { container, unmount } = render(<code><CommandText text={Array.from({ length: count }, (_, n) => `line ${n}`).join("\n")} /></code>)
      const width = (container.querySelector("[data-line]") as HTMLElement).style.getPropertyValue("--gutter")
      unmount()
      return width
    }
    expect([widthOf(3), widthOf(69), widthOf(120), widthOf(1024)]).toEqual(["2ch", "2ch", "3ch", "4ch"])
  })

  it("un caractère qui ne se voit pas est montré par son code, et la carte le dit", () => {
    const { container } = render(<ApprovalCommand tool="Bash" text={"ls ‮txt.sh​"} open />)

    expect(container.querySelector("pre code")?.textContent).toBe("ls U+202Etxt.shU+200B")
    expect(screen.getByText("U+202E")).toHaveClass("text-ink-yellow")
    // Une puce ne se coupe jamais sur deux lignes, même dans une adresse qui passe à la ligne n'importe où (R161 de #595, F5).
    expect(screen.getByText("U+202E")).toHaveClass("whitespace-nowrap")
    expect(screen.getByText("Characters that don't show on screen, or that pass for Latin letters, are marked with their code: U+202E, U+200B.")).toBeInTheDocument()
  })

  it("l'adresse d'une lecture du web se marque comme sur la page de vérification : un vrai nom russe, non ; une commande, si (R161 de #595, second tour, M1)", () => {
    const real = "https://\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444/"
    const { container, unmount } = render(<ApprovalCommand tool="WebFetch" text={real} open whole />)

    expect(container.querySelector("pre code")?.textContent).toBe(real)
    expect(screen.queryByText(/are marked with their code/)).toBeNull()
    unmount()

    render(<ApprovalCommand tool="Bash" text={`curl ${real}`} open />)
    expect(screen.getByText(/are marked with their code: U\+0440, U\+0435\.$/)).toBeInTheDocument()
  })

  it("une adresse toute en cyrillique se marque avec la liste large hors du domaine de son écriture ; une recherche, seulement avec "
    + "la stricte, sauf un mot qui a la forme d'un nom de site (R159 de #598, M1)", () => {
    const spoof = "https://\u0475\u0456\u0455\u0430.com/login?id=1"
    const { container, unmount } = render(<ApprovalCommand tool="WebFetch" text={spoof} open whole />)
    expect(container.querySelector("pre code")?.textContent).toBe("https://U+0475U+0456U+0455U+0430.com/login?id=1")
    expect(screen.getByText(/are marked with their code: U\+0475, U\+0456, U\+0455, U\+0430\.$/)).toBeInTheDocument()
    unmount()

    const query = "\u043a\u0430\u0440\u0442\u0430 moscow"
    const search = render(<ApprovalCommand tool="WebSearch" text={query} open whole />)
    expect(search.container.querySelector("pre code")?.textContent).toBe(query)
    expect(screen.queryByText(/are marked with their code/)).toBeNull()
    search.unmount()

    const named = "\u043a\u0430\u0440\u0442\u0430.com moscow"
    const site = render(<ApprovalCommand tool="WebSearch" text={named} open whole />)
    expect(site.container.querySelector("pre code")?.textContent).toBe("U+043AU+0430U+0440U+0442U+0430.com moscow")
    site.unmount()

    // Un point pleine chasse coupe le nom comme un point, et se marque aussi (R159 de #598, second tour, N1).
    const dotted = "https://\u043a\u0430\u0440\u0442\u0430\uff0ecom/"
    const wide = render(<ApprovalCommand tool="WebFetch" text={dotted} open whole />)
    expect(wide.container.querySelector("pre code")?.textContent).toBe("https://U+043AU+0430U+0440U+0442U+0430U+FF0Ecom/")
    expect(screen.getByText(/are marked with their code: U\+043A, U\+0430, U\+0440, U\+0442, U\+FF0E\.$/)).toBeInTheDocument()
    wide.unmount()

    const home = "https://\u043a\u0430\u0440\u0442\u0430.ru/"
    const { container: atHome } = render(<ApprovalCommand tool="WebFetch" text={home} open whole />)
    expect(atHome.querySelector("pre code")?.textContent).toBe(home)
    expect(screen.queryByText(/are marked with their code/)).toBeNull()
  })

  it("une étiquette dont les écritures ne vont pas ensemble se marque lettre par lettre, comme dans la liste des sources ; un "
    + "nom japonais, non (R159 de #602)", () => {
    const mixed = "https://\u0440\u0430\u0443\u0440\u0430\u4e28.com/login"
    const { container, unmount } = render(<ApprovalCommand tool="WebFetch" text={mixed} open whole />)
    expect(container.querySelector("pre code")?.textContent).toBe("https://U+0440U+0430U+0443U+0440U+0430U+4E28.com/login")
    expect(screen.getByText(/are marked with their code: U\+0440, U\+0430, U\+0443, U\+4E28\.$/)).toBeInTheDocument()
    unmount()

    const searched = render(<ApprovalCommand tool="WebSearch" text={"\u0440\u0430\u0443\u0440\u0430\u3163.com login"} open whole />)
    expect(searched.container.querySelector("pre code")?.textContent).toBe("U+0440U+0430U+0443U+0440U+0430U+3163.com login")
    searched.unmount()

    const japanese = "https://\u6771\u4eac\u30bf\u30ef\u30fc.jp/"
    const { container: real } = render(<ApprovalCommand tool="WebFetch" text={japanese} open whole />)
    expect(real.querySelector("pre code")?.textContent).toBe(japanese)
    expect(screen.queryByText(/are marked with their code/)).toBeNull()
  })

  it("un sosie entier suivi d'un signe se marque, le signe avec lui ; le signe numéral grec comme le prime qu'il est pour l'URL "
    + "(R159 de #603)", () => {
    const apple = render(<ApprovalCommand tool="WebFetch" text={"https://\u0430\u0440\u0440\u04cf\u0435\u02bc.com/"} open whole />)
    expect(apple.container.querySelector("pre code")?.textContent).toBe("https://U+0430U+0440U+0440U+04CFU+0435U+02BC.com/")
    apple.unmount()
    const { container } = render(<ApprovalCommand tool="WebFetch" text={"https://\u03bf\u03c1\u03c1\u03bf\u0374.com/"} open whole />)
    expect(container.querySelector("pre code")?.textContent).toBe("https://U+03BFU+03C1U+03C1U+03BFU+0374.com/")
  })
})
