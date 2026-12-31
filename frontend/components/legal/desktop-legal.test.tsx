import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import { DesktopLegal } from "./desktop-legal"

describe("DesktopLegal", () => {
  it("mentions légales : l'éditeur et la licence", () => {
    render(<DesktopLegal kind="legal" />)
    expect(screen.getByRole("heading", { name: "Legal notices" })).toBeInTheDocument()
    expect(screen.getByText(/TaskForce Desktop is published by Pierre Michel/)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "AGPL-3.0 license" })).toHaveAttribute(
      "href", "https://github.com/taskforce-project/taskforce-fullstack/blob/main/LICENSE")
    expect(screen.getByText(/keeps your projects on it/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/account/i)
  })

  it("confidentialité : les projets restent sur l'ordinateur, aucune donnée d'usage n'est envoyée", () => {
    render(<DesktopLegal kind="privacy" />)
    expect(screen.getByRole("heading", { name: "Privacy" })).toBeInTheDocument()
    expect(screen.getByText(/are stored on this computer/)).toBeInTheDocument()
    expect(screen.getByText(/use Ollama on this computer/)).toBeInTheDocument()
    expect(screen.getByText(/sends no usage data/)).toBeInTheDocument()
    expect(screen.queryByText(/cookies/i)).not.toBeInTheDocument()
  })

  it("confidentialité : le modèle de voix vient de Hugging Face après le premier démarrage, et la date du changement est dite", () => {
    render(<DesktopLegal kind="privacy" />)
    expect(screen.getByText(/After its\s+first start, the app downloads the speech model once from Hugging Face/)).toBeInTheDocument()
    expect(screen.getByText("Last updated: 28 December 2026.")).toBeInTheDocument()
  })

  it("confidentialité, comptes éteints : aucun compte, ceux d'avant fermés sans copie, et où écrire", () => {
    render(<DesktopLegal kind="privacy" />)
    expect(screen.getByText(/^TaskForce needs no account\. The online accounts of earlier versions are closed, and we have no copy of\s+them\. A question about your data\? Write to us at/)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "contact@taskforce-project.fr" })).toHaveAttribute("href", "mailto:contact@taskforce-project.fr")
    expect(screen.getByText(/You can export your data in Settings,\s+Privacy & Data\.$/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/sign in|delete your account|web app/i)
  })

  it("met chaque page dans un main, le titre et le retour compris", () => {
    for (const kind of ["legal", "privacy"] as const) {
      const { unmount } = render(<DesktopLegal kind={kind} />)
      const main = screen.getByRole("main")
      expect(main).toContainElement(screen.getByRole("heading", { level: 1 }))
      expect(main).toContainElement(screen.getByRole("link", { name: "Back to TaskForce" }))
      unmount()
    }
  })
})

describe("DesktopLegal, comptes allumés", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    delete (window as Window & { taskforceDesktop?: unknown }).taskforceDesktop
  })

  /** Les deux interrupteurs : celui de l'interface, figé au chargement, et celui de la coque. */
  async function load() {
    vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
    vi.stubEnv("NEXT_PUBLIC_ACCOUNTS", "true")
    ;(window as Window & { taskforceDesktop?: unknown }).taskforceDesktop = { accounts: true }
    vi.resetModules()
    return (await import("./desktop-legal")).DesktopLegal
  }

  it("dit que le compte est facultatif et en ligne, et comment le supprimer", async () => {
    const Legal = await load()
    render(<Legal kind="privacy" />)
    expect(screen.getByText(/A TaskForce account is optional/)).toBeInTheDocument()
    expect(screen.getByText(/delete your account from your online account page/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/needs no account|web app/)
  })

  it("dit que le compte en ligne suit les conditions du service web", async () => {
    const Legal = await load()
    render(<Legal kind="legal" />)
    expect(screen.getByText(/Your TaskForce account is online: the terms of the TaskForce web service apply/)).toBeInTheDocument()
  })
})
