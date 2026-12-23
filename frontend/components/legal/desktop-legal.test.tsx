import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import { DesktopLegal } from "./desktop-legal"

describe("DesktopLegal", () => {
  it("mentions légales : l'éditeur, la licence, et le compte en ligne sous les conditions du service web", () => {
    render(<DesktopLegal kind="legal" />)
    expect(screen.getByRole("heading", { name: "Legal notices" })).toBeInTheDocument()
    expect(screen.getByText(/TaskForce Desktop is published by Pierre Michel/)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "AGPL-3.0 license" })).toHaveAttribute(
      "href", "https://github.com/taskforce-project/taskforce-fullstack/blob/main/LICENSE")
    expect(screen.getByText(/keeps your projects on it/)).toBeInTheDocument()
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
    expect(screen.getByText("Last updated: 15 December 2026.")).toBeInTheDocument()
  })

  it("confidentialité : le compte est facultatif, et il n'y a pas de webapp où copier le travail", () => {
    render(<DesktopLegal kind="privacy" />)
    expect(screen.getByText(/A TaskForce account is optional/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/web app/)
  })
})
