import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { CONSTANTS_EN } from "@/lib/constants_en"
import { useSourcesStore } from "@/lib/store/sources-store"
import { SourcesSection } from "./sources-section"

const { toast } = vi.hoisted(() => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }))
vi.mock("sonner", () => ({ toast }))

const t = CONSTANTS_EN.rules
const fetchSources = vi.fn()
const addSource = vi.fn()
const removeSource = vi.fn()
/** De vrais noms de sites en russe, en bulgare et en grec : chacun a un sosie latin, et une lettre qui n'en a pas. */
const REAL_NAMES = [
  "\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444", "\u043c\u043e\u0441\u043a\u0432\u0430.\u0440\u0444",
  "\u044f\u043d\u0434\u0435\u043a\u0441.\u0440\u0444", "\u0433\u043e\u0441\u0443\u0441\u043b\u0443\u0433\u0438.\u0440\u0444",
  "\u0431\u044a\u043b\u0433\u0430\u0440\u0438\u044f.\u0431\u0433", "\u03b5\u03bb\u03bb\u03ac\u03b4\u03b1.gr",
  "\u03c0\u03b1\u03c1\u03ac\u03b4\u03b5\u03b9\u03b3\u03bc\u03b1.\u03b4\u03bf\u03ba\u03b9\u03bc\u03ae",
  "\u043f\u0440\u0438\u043c\u0435\u0440.\u0438\u0441\u043f\u044b\u0442\u0430\u043d\u0438\u0435",
]
const SOURCE = { id: 1, url: "https://docs.spring.io/spring-boot/", note: "The framework we use", addedBy: "Marie Martin",
  addedAt: "2026-12-06T09:00:00" }

beforeEach(() => {
  vi.clearAllMocks()
  fetchSources.mockResolvedValue(null)
  useSourcesStore.setState({ sources: { sources: [SOURCE], canEdit: true, max: 100 }, slug: "acme", loadFailed: false, saving: false,
    error: null, refusal: null, fetchSources, addSource, removeSource })
})

describe("SourcesSection", () => {
  it("shows each source as text, never as a link, with why it's here and who gave it", async () => {
    render(<SourcesSection slug="acme" t={t} />)

    expect(screen.getByText("https://docs.spring.io/spring-boot/")).toBeInTheDocument()
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
    expect(screen.getByText("The framework we use")).toBeInTheDocument()
    expect(screen.getByText("Added by Marie Martin on 6 Dec 2026")).toBeInTheDocument()
    expect(screen.getByText("1 of 100 sources")).toBeInTheDocument()
    expect(screen.getByText(/a site that shows what it receives/)).toBeInTheDocument()
    await waitFor(() => expect(fetchSources).toHaveBeenCalledWith("acme"))
  })

  it("says that a task's addresses are sources only when a person wrote them (R161 of #595, F6)", () => {
    render(<SourcesSection slug="acme" t={t} />)

    expect(screen.getByText("The web addresses a person writes in a task are also sources, for that task only, exactly as "
      + "written. A task an agent wrote, or one imported from another tool, gives none.")).toBeInTheDocument()
  })

  it("says what each source covers, as the verifier judges it: an address without a final / is that page only", () => {
    useSourcesStore.setState({ sources: { sources: [
      { ...SOURCE, id: 1, url: "https://github.com", note: null },
      { ...SOURCE, id: 2, url: "https://docs.spring.io/spring-boot/?tab=1", note: null },
      { ...SOURCE, id: 3, url: "https://docs.example.com/guide", note: null },
    ], canEdit: false, max: 100 } })
    render(<SourcesSection slug="acme" t={t} />)

    const items = screen.getAllByRole("listitem")
    expect(items[0]).toHaveTextContent("https://github.comThis page only")
    expect(items[1]).toHaveTextContent("https://docs.spring.io/spring-boot/?tab=1This page and every page under it")
    expect(items[2]).toHaveTextContent("https://docs.example.com/guideThis page only")
  })

  it("shows a site's name as people read it, then in grey the ASCII form the workspace keeps (R161 of #570, second round)", () => {
    useSourcesStore.setState({ sources: { sources: [{ ...SOURCE, url: "https://xn--bcher-kva.de/katalog/", note: null }], canEdit: true, max: 100 } })
    render(<SourcesSection slug="acme" t={t} />)

    expect(screen.getByText("https://b\u00fccher.de/katalog/")).toBeInTheDocument()
    expect(screen.getByText("In ASCII: xn--bcher-kva.de")).toBeInTheDocument()
    // La croix nomme la source par la forme que l'espace garde, celle qu'un sosie ne peut pas imiter.
    expect(screen.getByRole("button", { name: "Remove https://xn--bcher-kva.de/katalog/ from the sources" })).toBeInTheDocument()
  })

  it("a real Russian name reads in the list as it is written, nothing marked (R161 of #595, second round, M1)", () => {
    useSourcesStore.setState({ sources: { sources: [{ ...SOURCE, url: "https://xn--e1afmkfd.xn--p1ai/", note: null }], canEdit: true, max: 100 } })
    render(<SourcesSection slug="acme" t={t} />)

    const item = screen.getByRole("listitem")
    expect(item).toHaveTextContent(`https://${REAL_NAMES[0]}/`)
    expect(item).toHaveTextContent("In ASCII: xn--e1afmkfd.xn--p1ai")
    expect(item).not.toHaveTextContent("U+")
    expect(item).not.toHaveTextContent("marked with their code")
  })

  it("marks the letters that pass for Latin ones, as the card of a request does", () => {
    useSourcesStore.setState({ sources: { sources: [{ ...SOURCE, url: "https://docs.xn--exmple-4nf.com/", note: null }], canEdit: true, max: 100 } })
    render(<SourcesSection slug="acme" t={t} />)

    const item = screen.getByRole("listitem")
    expect(item).toHaveTextContent("https://docs.exU+0430mple.com/")
    expect(item).toHaveTextContent("In ASCII: docs.xn--exmple-4nf.com")
    expect(item).toHaveTextContent("pass for Latin letters, are marked with their code: U+0430.")
    // La puce ne se coupe pas, même à 375 px, dans une adresse qui passe à la ligne n'importe où (R161 de #595, F5).
    expect(screen.getByText("U+0430")).toHaveClass("whitespace-nowrap")
  })

  it("a name that mixes alphabets is warned of before it is added, and added all the same", async () => {
    addSource.mockResolvedValue(true)
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    await userEvent.type(address, "https://docs.ex\u0430mple.com/")
    expect(screen.getByText(t.sources.lookalike)).toBeInTheDocument()
    expect(address).toHaveAccessibleDescription(`${t.sources.lookalike} ${t.sources.scope} ${t.sources.limit}`)
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

    await waitFor(() => expect(addSource).toHaveBeenCalledWith("acme", "https://docs.ex\u0430mple.com/", null))
    expect(toast.warning).toHaveBeenCalledWith(t.sources.addedLookalike)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it("a look-alike in one alphabet is warned of too, as soon as a letter passes for a Latin one, even pasted in ASCII (R161 of #595, F4)", async () => {
    addSource.mockResolvedValue(true)
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    // xn--80ak6aa92e.com : un nom tout en cyrillique dont chaque lettre passe pour latine, que la liste marque ensuite une à une.
    await userEvent.type(address, "https://xn--80ak6aa92e.com/store/")
    expect(screen.getByText("This site's name mixes alphabets, or has characters that pass for Latin letters or don't show, as a "
      + "look-alike of another site does: check it is the site you mean.")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("Source added. Its name mixes alphabets, or has characters "
      + "that pass for Latin letters or don't show: check it is the site you mean."))
    expect(toast.success).not.toHaveBeenCalled()
  })

  it("a whole look-alike that takes a sign is warned of, and marked in the list with its sign, however the sign is written "
    + "(R159 of #603)", async () => {
    // xn--mqa75epa7ba27f.com : un nom cyrillique qui se lit comme un nom latin, suivi de l'apostrophe de modification ;
    // xn--jqa73caha.com : un nom grec qui se lit comme un nom latin, suivi du prime, que l'URL lit aussi pour le signe numéral.
    useSourcesStore.setState({ sources: { sources: [{ ...SOURCE, url: "https://xn--mqa75epa7ba27f.com/", note: null },
      { ...SOURCE, id: 2, url: "https://xn--jqa73caha.com/", note: null }], canEdit: true, max: 100 } })
    render(<SourcesSection slug="acme" t={t} />)
    const [apple, greek] = screen.getAllByRole("listitem")
    expect(apple).toHaveTextContent("https://U+0430U+0440U+0440U+04CFU+0435U+02BC.com/")
    expect(greek).toHaveTextContent("https://U+03BFU+03C1U+03C1U+03BFU+02B9.com/")

    const address = screen.getByLabelText("Address")
    for (const typed of ["https://\u0430\u0440\u0440\u04cf\u0435\u02bc.com/", "https://\u03bf\u03c1\u03c1\u03bf\u0374.com/",
      "https://pa\u02c7ypal.com/"]) {
      await userEvent.clear(address)
      await userEvent.type(address, typed)
      expect(screen.getByText(t.sources.lookalike)).toBeInTheDocument()
    }
  })

  it("a whole name in Cyrillic is marked in the list with the wide list of Chromium, not under its country's domain (R159 of #598, M1)", () => {
    // xn--80aj0afd9k.com : « openai » tout en cyrillique, avec le n U+043F de la liste large ; xn--80aa2azak.ru : « karta » (carte,
    // en russe) en cyrillique, sous .ru.
    useSourcesStore.setState({ sources: { sources: [{ ...SOURCE, url: "https://xn--80aj0afd9k.com/", note: null },
      { ...SOURCE, id: 2, url: "https://xn--80aa2azak.ru/", note: null }], canEdit: true, max: 100 } })
    render(<SourcesSection slug="acme" t={t} />)

    const [spoof, real] = screen.getAllByRole("listitem")
    expect(spoof).toHaveTextContent("https://U+043EU+0440U+0435U+043FU+0430U+0456.com/")
    expect(spoof).toHaveTextContent("marked with their code: U+043E, U+0440, U+0435, U+043F, U+0430, U+0456.")
    expect(real).toHaveTextContent("https://\u043a\u0430\u0440\u0442\u0430.ru/")
    expect(real).not.toHaveTextContent("U+")
  })

  it("a whole name in Cyrillic is warned of before it is added, with either list, but not under its country's domain (R159 of #598, M1)", async () => {
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    // Le v U+0475 de la liste stricte, le n U+043F de la liste large, sous .com.
    for (const typed of ["https://\u0475\u0456\u0455\u0430.com/", "https://\u043e\u0440\u0435\u043f\u0430\u0456.com/",
      "https://\u043a\u0430\u0440\u0442\u0430.com/"]) {
      await userEvent.clear(address)
      await userEvent.type(address, typed)
      expect(screen.getByText(t.sources.lookalike)).toBeInTheDocument()
    }
    await userEvent.clear(address)
    await userEvent.type(address, "https://\u043a\u0430\u0440\u0442\u0430.ru/")
    expect(screen.queryByText(t.sources.lookalike)).not.toBeInTheDocument()
  })

  it("a name that mixes Cyrillic and Greek without a Latin letter is warned of for the mix alone (R159 of #598, M1)", async () => {
    render(<SourcesSection slug="acme" t={t} />)

    // « privet » avec un epsilon grec : U+0438, U+0432 et U+03B5 ne sont dans aucune liste, la liste ne marque rien ; seul le
    // mélange avertit.
    await userEvent.type(screen.getByLabelText("Address"), "https://\u043f\u0440\u0438\u0432\u03b5\u0442.com/")
    expect(screen.getByText(t.sources.lookalike)).toBeInTheDocument()
  })

  it("a whole name in Cyrillic whose every letter passes for a Latin one is warned of, typed as it reads", async () => {
    render(<SourcesSection slug="acme" t={t} />)

    await userEvent.type(screen.getByLabelText("Address"), "https://\u0441\u043e\u0441\u0430.com/")
    expect(screen.getByText(t.sources.lookalike)).toBeInTheDocument()
  })

  it("a Latin name, or one whose letters don't pass for Latin ones, is not warned of: a real Russian, Bulgarian or Greek name neither (R161 of #595, second round, M1)", async () => {
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    for (const typed of ["https://b\u00fccher.de/", "https://\u10d1\u10d0\u10dc\u10d9\u10d8.ge/", "https://\u4f8b\u3048.jp/",
      ...REAL_NAMES.map((name) => `https://${name}/`)]) {
      await userEvent.clear(address)
      await userEvent.type(address, typed)
      expect(screen.queryByText(t.sources.lookalike)).not.toBeInTheDocument()
    }
  })

  it("xn--a gets one message, the refusal, even where the browser's URL reads it (R161 of #595, second round, F1)", async () => {
    const Real = URL
    // Chromium lit `https://xn--a/` sans erreur, là où Node le refuse.
    vi.stubGlobal("URL", class extends Real {
      constructor(url: string | URL, base?: string | URL) {
        const lenient = /^https:\/\/xn--a\//i.test(String(url))
        super(lenient ? "https://chromium.invalid/" : url, base)
        if (lenient) Object.defineProperty(this, "hostname", { value: "xn--a" })
      }
    })
    try {
      render(<SourcesSection slug="acme" t={t} />)
      await userEvent.type(screen.getByLabelText("Address"), "https://xn--a.example.com/")
      await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

      expect(await screen.findByRole("alert")).toHaveTextContent("xn--a")
      expect(screen.queryByText(t.sources.lookalike)).not.toBeInTheDocument()
      expect(addSource).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("says which sites to trust before the address is written, and the field reads it out (R161 of #570, M1)", () => {
    render(<SourcesSection slug="acme" t={t} />)

    const limit = screen.getByText(/Give only sites you trust/)
    const address = screen.getByLabelText("Address")
    expect(limit.compareDocumentPosition(address) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Ouvrir l'ajout montre tout ce qu'il faut lire d'abord, sans un autre clic : la limite, puis ce que l'adresse couvre.
    const add = screen.getByText(t.sources.addTitle).closest("details") as HTMLDetailsElement
    add.open = true
    expect(limit).toBeVisible()
    const scope = screen.getByText("An address that ends with / also covers every page under it. Any other address covers that page only.")
    expect(scope).toBeVisible()
    expect(scope.compareDocumentPosition(screen.getByRole("button", { name: "Add the source" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(address).toHaveAccessibleDescription(`${t.sources.scope} ${t.sources.limit}`)
  })

  it("an admin adds a source with its note", async () => {
    addSource.mockResolvedValue(true)
    render(<SourcesSection slug="acme" t={t} />)

    await userEvent.type(screen.getByLabelText("Address"), " https://docs.example.com/ ")
    await userEvent.type(screen.getByLabelText("Why it's here (optional)"), "Our docs")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

    await waitFor(() => expect(addSource).toHaveBeenCalledWith("acme", "https://docs.example.com/", "Our docs"))
    expect(toast.success).toHaveBeenCalledWith("Source added.")
    expect(screen.getByLabelText("Address")).toHaveValue("")
  })

  it("an address without https:// is refused by TaskForce, saying what is missing, before anything is sent (R161 of #570, F3)", async () => {
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    await userEvent.type(address, "docs.example.com/blog")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

    expect(screen.getByRole("alert")).toHaveTextContent("Start the address with https://, as in https://docs.example.com/.")
    expect(address).toHaveAttribute("aria-invalid", "true")
    expect(address).toHaveAccessibleDescription(/^Start the address with https:\/\//)
    expect(address).toHaveValue("docs.example.com/blog")
    expect(addSource).not.toHaveBeenCalled()
    // Corrigée, l'adresse part, et le refus s'efface dès qu'on écrit.
    addSource.mockResolvedValue(true)
    await userEvent.clear(address)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    await userEvent.type(address, "https://docs.example.com/blog")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))
    await waitFor(() => expect(addSource).toHaveBeenCalledWith("acme", "https://docs.example.com/blog", null))
  })

  it("in a low window, the refusal and the warning come into view as they appear, from the keyboard too (R161 of #595, F3)", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView")
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    await userEvent.type(address, "https://docs.ex\u0430mple.com/")
    expect(scrolled.mock.contexts).toContain(screen.getByText(t.sources.lookalike))
    // Une fois, quand il paraît : la frappe qui suit ne fait pas défiler la fenêtre.
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" })

    await userEvent.clear(address)
    await userEvent.type(address, "docs.example.com/blog")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))
    expect(scrolled.mock.contexts).toContain(screen.getByRole("alert"))
    expect(scrolled).toHaveBeenLastCalledWith({ block: "nearest" })
    scrolled.mockRestore()
  })

  it("an address in https:// with a space gets its true reason, the character named, before anything is sent (R161 of #570, second round, N2)", async () => {
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    await userEvent.type(address, "https://docs.example.com/release notes/")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

    expect(screen.getByRole("alert")).toHaveTextContent("This address has a space after “https://docs.example.com/release”, which a "
      + "web address can't hold as it is: write %20 in its place, or copy the address from your browser's address bar.")
    expect(screen.getByRole("alert")).not.toHaveTextContent("https://, as in")
    expect(address).toHaveAttribute("aria-invalid", "true")
    expect(addSource).not.toHaveBeenCalled()
  })

  it("a source the server refuses keeps what was typed, and its reason stays under the field, not in a toast (R161 of #595, M2)", async () => {
    const reason = "This address isn't on the public web (it is on a local or private network): it can't be a source."
    addSource.mockImplementation(async () => {
      useSourcesStore.setState({ error: reason, refusal: { reason, readOtherwise: false } })
      return false
    })
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    await userEvent.type(address, "http://localhost:3000/")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(reason)
    expect(screen.getByRole("alert")).not.toHaveTextContent(/as browsers read it/)
    expect(address).toHaveAttribute("aria-invalid", "true")
    expect(address).toHaveAccessibleDescription(expect.stringContaining(reason))
    expect(address).toHaveValue("http://localhost:3000/")
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("a name the server reads otherwise gets, under its refusal, the address as browsers read it, in ASCII (R161 of #595, M2)", async () => {
    const reason = "This site's name has “\u00df”: some programs read it as “ss”, others keep it, and each reading is a different "
      + "site. For the site with “ss”, write “ss”; for the site with “\u00df”, write its name in ASCII, as browsers read it (the form with xn--)."
    addSource.mockImplementation(async () => {
      useSourcesStore.setState({ error: reason, refusal: { reason, readOtherwise: true } })
      return false
    })
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    await userEvent.type(address, "https://stra\u00dfe.de/guide/")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent(reason)
    expect(alert).toHaveTextContent("The address in ASCII, as browsers read it: https://xn--strae-oqa.de/guide/")
    expect(toast.error).not.toHaveBeenCalled()
    // Il reste jusqu'à ce qu'on écrive.
    await userEvent.type(address, "x")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("the address as browsers read it is one button away, at the keyboard: it goes in the field, which keeps the focus (R161 of #595, second round, F2)", async () => {
    const reason = "This site's name has \u201c\u00df\u201d: write its name in ASCII, as browsers read it (the form with xn--)."
    addSource.mockImplementation(async () => {
      useSourcesStore.setState({ error: reason, refusal: { reason, readOtherwise: true } })
      return false
    })
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    await userEvent.type(address, "https://stra\u00dfe.de/guide/")
    await userEvent.keyboard("{Enter}")
    await screen.findByRole("alert")
    await waitFor(() => expect(address).toHaveFocus())
    await userEvent.tab()
    const use = screen.getByRole("button", { name: "Use this address" })
    expect(use).toHaveFocus()
    await userEvent.keyboard("{Enter}")

    expect(address).toHaveValue("https://xn--strae-oqa.de/guide/")
    expect(address).toHaveFocus()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(addSource).toHaveBeenCalledTimes(1)
  })

  it("a failure that isn't a refusal of the address is said in a toast, as before", async () => {
    addSource.mockImplementation(async () => {
      useSourcesStore.setState({ error: "Something went wrong", refusal: null })
      return false
    })
    render(<SourcesSection slug="acme" t={t} />)

    await userEvent.type(screen.getByLabelText("Address"), "https://docs.example.com/")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Something went wrong"))
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("an admin removes a source", async () => {
    removeSource.mockResolvedValue(true)
    render(<SourcesSection slug="acme" t={t} />)

    const cross = screen.getByRole("button", { name: "Remove https://docs.spring.io/spring-boot/ from the sources" })
    // Son nom s'affiche au survol, comme celui de la croix d'une règle (R161 de #570, F1).
    expect(cross).toHaveAttribute("title", "Remove https://docs.spring.io/spring-boot/ from the sources")
    await userEvent.click(cross)

    await waitFor(() => expect(removeSource).toHaveBeenCalledWith("acme", 1))
    expect(toast.success).toHaveBeenCalledWith("Source removed.")
  })

  it("at the keyboard, the focus goes back to the address after an add, and to the next cross after a removal (R161 of #570, F2)", async () => {
    const OTHER = { ...SOURCE, id: 2, url: "https://docs.example.com/", note: null }
    useSourcesStore.setState({ sources: { sources: [SOURCE, OTHER], canEdit: true, max: 100 } })
    addSource.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    removeSource.mockImplementation(async (_slug: string, id: number) => {
      const list = useSourcesStore.getState().sources
      useSourcesStore.setState({ sources: list && { ...list, sources: list.sources.filter((s) => s.id !== id) } })
      return true
    })
    render(<SourcesSection slug="acme" t={t} />)
    const address = screen.getByLabelText("Address")

    await userEvent.type(address, "https://docs.spring.io/spring-framework/")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))
    await waitFor(() => expect(address).toHaveFocus())
    // Refusée, l'adresse reste à corriger : le focus y revient aussi.
    await userEvent.type(address, "http://localhost/")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    await waitFor(() => expect(address).toHaveFocus())

    await userEvent.click(screen.getByRole("button", { name: "Remove https://docs.spring.io/spring-boot/ from the sources" }))
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove https://docs.example.com/ from the sources" })).toHaveFocus())
    await userEvent.click(screen.getByRole("button", { name: "Remove https://docs.example.com/ from the sources" }))
    await waitFor(() => expect(screen.getByText("0 of 100 sources")).toHaveFocus())
  })

  it("the add that fills the list takes the form away: the focus goes to the sentence that says why, not to the dialog (R161 of #570, second round, N5)", async () => {
    useSourcesStore.setState({ sources: { sources: [SOURCE], canEdit: true, max: 2 } })
    addSource.mockImplementation(async (_slug: string, url: string) => {
      useSourcesStore.setState({ sources: { sources: [SOURCE, { ...SOURCE, id: 2, url, note: null }], canEdit: true, max: 2 } })
      return true
    })
    render(<SourcesSection slug="acme" t={t} />)

    await userEvent.type(screen.getByLabelText("Address"), "https://docs.example.com/")
    await userEvent.click(screen.getByRole("button", { name: "Add the source" }))

    await waitFor(() => expect(screen.getByText("Your workspace has 2 sources, the most it can have: remove one to add another.")).toHaveFocus())
    expect(screen.queryByLabelText("Address")).not.toBeInTheDocument()
  })

  it("a member reads the sources, without adding or removing", () => {
    useSourcesStore.setState({ sources: { sources: [{ ...SOURCE, addedBy: null, note: null }], canEdit: false, max: 100 } })
    render(<SourcesSection slug="acme" t={t} />)

    expect(screen.getByText("Added on 6 Dec 2026")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText("Address")).not.toBeInTheDocument()
    expect(screen.getByText("Only an owner or admin of the workspace changes the sources.")).toBeInTheDocument()
  })

  it("a full list says so instead of offering to add, and an empty one says it has none", () => {
    useSourcesStore.setState({ sources: { sources: [SOURCE], canEdit: true, max: 1 } })
    const { unmount } = render(<SourcesSection slug="acme" t={t} />)
    expect(screen.getByText("Your workspace has 1 sources, the most it can have: remove one to add another.")).toBeInTheDocument()
    expect(screen.queryByLabelText("Address")).not.toBeInTheDocument()
    unmount()

    useSourcesStore.setState({ sources: { sources: [], canEdit: true, max: 100 } })
    render(<SourcesSection slug="acme" t={t} />)
    expect(screen.getByText("No source yet.")).toBeInTheDocument()
  })

  it("says when the sources couldn't be read, and tries again", async () => {
    useSourcesStore.setState({ sources: null, loadFailed: true })
    render(<SourcesSection slug="acme" t={t} />)

    await userEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(fetchSources).toHaveBeenCalledTimes(2)
  })

  it("a failed removal says why", async () => {
    removeSource.mockImplementation(async () => {
      useSourcesStore.setState({ error: "Your workspace's rules don't let you change them." })
      return false
    })
    render(<SourcesSection slug="acme" t={t} />)

    await userEvent.click(screen.getByRole("button", { name: "Remove https://docs.spring.io/spring-boot/ from the sources" }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Your workspace's rules don't let you change them."))
  })
})
