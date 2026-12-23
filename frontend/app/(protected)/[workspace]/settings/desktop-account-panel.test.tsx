import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

/**
 * Settings, Account dans l'app desktop : le titre de la carte de l'offre, que « See your plan » vise depuis le bandeau
 * de la licence, prend le focus. Son anneau n'entoure que le titre : sur toute la ligne, il ressemblait à un champ vide.
 */
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ user: null, logout: vi.fn() }) }))
// L'offre se lit sans fin : la carte reste sur ses lignes fantômes, seul son titre compte ici.
vi.mock("@/lib/api/license-service", () => ({ getLicenseStatus: vi.fn(() => new Promise(() => {})) }))

/** Build desktop : le drapeau est figé au chargement, la page est rechargée avec lui. */
async function desktopPanels() {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP", "true")
  vi.resetModules()
  return (await import("./page")).SettingsPanels
}

describe("Settings, Account in the desktop app", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("lets the title of the plan take the focus, its ring around the title only", async () => {
    const SettingsPanels = await desktopPanels()

    render(<SettingsPanels active="account" />)

    const title = screen.getByRole("heading", { name: "Plan" })
    expect(title).toHaveAttribute("tabindex", "-1")
    expect(title).toHaveClass("w-fit", "rounded-sm", "focus-visible:ring-[3px]")
  })
})
